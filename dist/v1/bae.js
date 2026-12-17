// webbae: small promise based api over the beatnik audio engine (minibae) running in an
// audio worklet. no dependencies. types are in bae.d.ts. https://github.com/gregsadetsky/webbae
//
//   const player = await BAE.create();          // call from a click or key handler
//   await player.loadSong(midiOrRmfArrayBuffer); // the nokia 3510 bank is loaded by default
//   await player.play();

// default files sit next to this module, wherever the page is.
const here = (path) => new URL(path, import.meta.url).href;
const DEFAULTS = { sampleRate: 44100, maxVoices: 60, wasmUrl: here('assets/bae.wasm'), workletUrl: here('bae-worklet.js'), bankUrl: here('assets/minibae-nokia-3510.hsb') };

export class BaePlayer {
  /** @internal use BAE.create */
  constructor(context, node, ownsContext) {
    this.context = context;
    this.node = node;
    this._ownsContext = ownsContext;
    this._nextId = 1;
    this._pending = new Map();
    this._listeners = { position: new Set(), levels: new Set(), ended: new Set(), error: new Set() };
    this.position = 0;
    this.length = 0;
    this.playing = false;
    node.port.onmessage = (ev) => this._onMessage(ev.data);
  }

  static async create(options = {}) {
    const o = { ...DEFAULTS, ...options };
    const ownsContext = !o.context;
    const context = o.context || new AudioContext({ sampleRate: o.sampleRate });
    try {
      const get = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(`${url}: http ${r.status}`); return r.arrayBuffer(); });
      const [wasm, bank] = await Promise.all([
        get(o.wasmUrl),
        o.bankUrl ? get(o.bankUrl) : null, // the bundled nokia 3510 bank unless bankUrl is null
        context.audioWorklet.addModule(o.workletUrl),
      ]);
      const node = new AudioWorkletNode(context, 'bae-processor', {
        numberOfInputs: 0, outputChannelCount: [2], processorOptions: { wasm, maxVoices: o.maxVoices },
      });
      const player = new BaePlayer(context, node, ownsContext);
      // chrome runs an audio worklet at about half speed after it restores a page from its back/forward
      // cache, so audio is shut down when the page is left. a page restored that way needs a new player
      // (or a reload: see pageshow and its persisted flag). a context passed in is the caller's to close.
      if (ownsContext) globalThis.addEventListener?.('pagehide', () => { player.close().catch(() => {}); }, { once: true });
      await new Promise((resolve, reject) => {
        player._ready = (m) => (m.error ? reject(new Error(m.error)) : resolve());
        node.onprocessorerror = () => reject(new Error('the audio worklet processor failed to start'));
      });
      node.connect(o.destination || context.destination);
      if (bank) await player.loadBank(bank);
      return player;
    } catch (e) {
      if (ownsContext) context.close();
      throw e;
    }
  }

  _onMessage(m) {
    if (m.event === 'ready') { if (this._ready) this._ready(m); return; }
    if (m.event === 'position') {
      this.position = m.ms;
      this.length = m.length;
      this._emit('position', m.ms, m.length);
      this._emit('levels', m.levels, m.voices);
      if (m.done) { this.playing = false; this._emit('ended'); }
      return;
    }
    const p = this._pending.get(m.id);
    if (!p) return;
    this._pending.delete(m.id);
    if (m.ok) p.resolve(m.value);
    else { const err = new Error(m.error); this._emit('error', err); p.reject(err); }
  }

  _emit(name, ...args) {
    for (const fn of this._listeners[name]) fn(...args);
  }

  _send(cmd, args = {}, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = this._nextId++;
      this._pending.set(id, { resolve, reject });
      this.node.port.postMessage({ id, cmd, ...args }, transfer);
    });
  }

  on(name, fn) {
    if (!this._listeners[name]) throw new Error(`unknown event: ${name}`);
    this._listeners[name].add(fn);
    return () => this._listeners[name].delete(fn);
  }

  // the buffers are copied, so the caller keeps its ArrayBuffer.
  async loadBank(data) {
    await this._send('loadBank', { data: toBuffer(data) });
    this.playing = false; this.position = 0; this.length = 0; // the engine drops the song with the old bank
  }

  async loadSong(data) {
    this.length = await this._send('loadSong', { data: toBuffer(data) });
    this.playing = false; this.position = 0;
    return this.length;
  }

  async play() {
    // an offline context is 'suspended' until startRendering and cannot be resumed
    const offline = typeof OfflineAudioContext !== 'undefined' && this.context instanceof OfflineAudioContext;
    if (!offline && this.context.state === 'suspended') await this.context.resume();
    await this._send('play');
    this.playing = true;
  }

  async pause() { await this._send('pause'); this.playing = false; }
  async resume() { await this._send('resume'); this.playing = true; }
  async stop() { await this._send('stop'); this.playing = false; this.position = 0; }
  async seek(ms) { this.position = await this._send('seek', { ms: Math.max(0, Math.round(ms)) }); }

  setTempo(factor) { return this._send('setTempo', { factor }); }
  setTranspose(semitones) { return this._send('setTranspose', { semitones }); }
  muteChannel(channel, on = true) { return this._send('muteChannel', { channel, on }); }
  soloChannel(channel, on = true) { return this._send('soloChannel', { channel, on }); }
  controlChange(channel, controller, value) { return this._send('controlChange', { channel, controller, value }); }
  setMaxVoices(voices) { return this._send('setMaxVoices', { voices }); }
  setMixLevel(level) { return this._send('setMixLevel', { level }); }
  setReverb(type) { return this._send('setReverb', { type }); }

  noteOn(channel, note, velocity = 100) {
    // a context created before any click is suspended; a note from a click or key press may start it
    const offline = typeof OfflineAudioContext !== 'undefined' && this.context instanceof OfflineAudioContext;
    if (!offline && this.context.state === 'suspended') this.context.resume().catch(() => {});
    return this._send('noteOn', { channel, note, velocity });
  }
  noteOff(channel, note) { return this._send('noteOff', { channel, note }); }
  programChange(channel, program) { return this._send('programChange', { channel, program }); }
  allNotesOff() { return this._send('allNotesOff'); }

  // read only look at an instrument of the loaded bank. null if the bank has no such instrument.
  inspectInstrument(instrument, note = 60) { return this._send('inspect', { instrument, note }); }

  async close() {
    this.node.port.onmessage = null;
    this.node.disconnect();
    for (const p of this._pending.values()) p.reject(new Error('player closed'));
    this._pending.clear();
    if (this._ownsContext) await this.context.close();
  }
}

function toBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  throw new TypeError('expected an ArrayBuffer or a typed array');
}

export const BAE = { create: (options) => BaePlayer.create(options) };
export default BAE;
