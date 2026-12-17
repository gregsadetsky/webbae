// audio worklet processor that runs the beatnik engine (bae.wasm) on the audio thread.
// control is by port messages: { id, cmd, ...args } -> { id, ok, value | error }.
// use bae.js instead of talking to this file directly.
// the processor posts { event: 'position', ms, length, done, levels, voices } about 20 times a second.

const WASI_OK = 0;
const WASI_BADF = 8;

function imports(getMemory) {
  const view = () => new DataView(getMemory().buffer);
  const wasi = {
    fd_write(fd, iov, iovcnt, pnum) {
      const v = view();
      let n = 0;
      for (let i = 0; i < iovcnt; i++) n += v.getUint32(iov + i * 8 + 4, true);
      v.setUint32(pnum, n, true);
      return WASI_OK;
    },
    // the engine's clock is virtual (engine/bae_platform.c); libc may still ask.
    clock_time_get(id, precision, ptime) { view().setBigUint64(ptime, 0n, true); return WASI_OK; },
    fd_read: () => WASI_BADF,
    fd_close: () => WASI_BADF,
    fd_seek: () => WASI_BADF,
    proc_exit(code) { throw new Error('engine exited: ' + code); },
  };
  const env = {
    emscripten_notify_memory_growth() {},
    _emscripten_log_formatted() {},
  };
  return { wasi_snapshot_preview1: wasi, env };
}

class BaeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.x = null;
    this.outPtr = 0;
    this.outFrames = 0;
    this.pcm = null;
    this.playing = false;
    this.quanta = 0;
    this.reportEvery = Math.max(1, Math.round(sampleRate / 128 / 20));
    this.failed = null;
    try {
      const module = new WebAssembly.Module(o.wasm);
      const instance = new WebAssembly.Instance(module, imports(() => instance.exports.memory));
      this.x = instance.exports;
      if (this.x._initialize) this.x._initialize();
      this.check('init', this.x.bae_init(sampleRate, o.maxVoices || 60));
    } catch (e) {
      this.failed = String(e && e.message || e);
    }
    this.port.onmessage = (ev) => this.onMessage(ev.data);
    this.port.postMessage({ event: 'ready', error: this.failed, sampleRate });
  }

  check(what, code) {
    if (code === -5) throw new Error(`${what} failed: no bank is loaded`);
    if (code === 10002) throw new Error(`${what} failed: the bank has no instrument for this`); // BAE_BAD_INSTRUMENT
    if (code !== 0) throw new Error(`${what} failed (engine error ${code})`);
  }

  withBytes(buffer, fn) {
    const bytes = new Uint8Array(buffer);
    const ptr = this.x.malloc(bytes.length);
    if (!ptr) throw new Error('out of memory');
    new Uint8Array(this.x.memory.buffer).set(bytes, ptr);
    try { return fn(ptr, bytes.length); } finally { this.x.free(ptr); }
  }

  loadBank(buffer) {
    this.playing = false;
    this.withBytes(buffer, (p, n) => this.check('load bank', this.x.bae_load_bank(p, n)));
  }

  loadSong(buffer) {
    this.playing = false;
    this.withBytes(buffer, (p, n) => this.check('load song', this.x.bae_load_song(p, n)));
    return this.x.bae_get_length();
  }

  play() {
    this.check('play', this.x.bae_play());
    this.playing = true;
  }

  // reads an instrument as the engine holds it. returns null if the bank has no such instrument.
  inspect(instrument, note) {
    const x = this.x;
    if (!this.inspectPtr) this.inspectPtr = x.malloc(64 * 4);
    const rc = x.bae_inspect(instrument, note, this.inspectPtr);
    if (rc === -5) throw new Error('inspect failed: no bank is loaded');
    if (rc !== 0) return null;
    const v = new Int32Array(x.memory.buffer, this.inspectPtr, 64);
    const kinds = ['off', 'ramp', 'sustain', 'end', 'goto', 'goto-conditional', 'release'];
    const envelope = [];
    for (let i = 0; i < v[22]; i++) envelope.push({ kind: kinds[v[40 + i]] || 'off', level: v[24 + i], timeMs: v[32 + i] / 1000 });
    const lfos = [];
    for (let i = 0; i < Math.min(v[21], 4); i++) lfos.push({ periodMs: v[48 + i * 4] / 1000, level: v[49 + i * 4], shape: v[50 + i * 4], destination: v[51 + i * 4] });
    const frames = v[6], bits = v[11], channels = v[12];
    // copy the samples out: mono 16 bit, whatever the stored format
    const pcm = new Int16Array(frames);
    if (bits === 16) {
      const src = new Int16Array(x.memory.buffer, v[13], frames * channels);
      for (let i = 0; i < frames; i++) pcm[i] = src[i * channels];
    } else {
      const src = new Int8Array(x.memory.buffer, v[13], frames * channels);
      for (let i = 0; i < frames; i++) pcm[i] = src[i * channels] << 8;
    }
    return {
      instrument, usedInstrument: v[23], note,
      keySplit: v[1] ? { index: v[3], count: v[2], lowKey: v[4], highKey: v[5] } : null,
      frames, sampleRate: v[9], bits, channels, baseKey: v[10], rootKey: v[16],
      loopStart: v[7], loopEnd: v[8], loops: v[8] > v[7] && !v[15],
      pan: v[17], filter: { frequency: v[18], resonance: v[19], amount: v[20] },
      lfoCount: v[21], lfos, envelope, pcm,
    };
  }

  onMessage(m) {
    const x = this.x;
    let value;
    try {
      if (this.failed) throw new Error(this.failed);
      switch (m.cmd) {
        case 'loadBank': this.loadBank(m.data); break;
        case 'loadSong': value = this.loadSong(m.data); break;
        case 'play': this.play(); break;
        case 'pause': this.check('pause', x.bae_pause()); this.playing = false; break;
        case 'resume': this.check('resume', x.bae_resume()); this.playing = true; break;
        case 'stop': this.check('stop', x.bae_stop()); this.playing = false; break;
        case 'seek': this.check('seek', x.bae_seek(m.ms)); value = x.bae_get_position(); break;
        case 'setTempo': this.check('set tempo', x.bae_set_tempo(m.factor)); break;
        case 'setTranspose': this.check('set transpose', x.bae_set_transpose(m.semitones)); break;
        case 'muteChannel': this.check('mute channel', x.bae_mute_channel(m.channel, m.on ? 1 : 0)); break;
        case 'soloChannel': this.check('solo channel', x.bae_solo_channel(m.channel, m.on ? 1 : 0)); break;
        case 'controlChange': this.check('control change', x.bae_control_change(m.channel, m.controller, m.value)); break;
        case 'setReverb': this.check('set reverb', x.bae_set_reverb(m.type)); break;
        case 'setMaxVoices': this.check('set max voices', x.bae_set_max_voices(m.voices)); break;
        case 'setMixLevel': this.check('set mix level', x.bae_set_mix_level(m.level)); break;
        case 'noteOn': this.check('note on', x.bae_note_on(m.channel, m.note, m.velocity)); break;
        case 'noteOff': this.check('note off', x.bae_note_off(m.channel, m.note)); break;
        case 'allNotesOff': this.check('all notes off', x.bae_all_notes_off()); break;
        case 'inspect': value = this.inspect(m.instrument, m.note); break;
        case 'programChange': this.check('program change', x.bae_program_change(m.channel, m.program)); break;
        default: throw new Error('unknown command: ' + m.cmd);
      }
      this.port.postMessage({ id: m.id, ok: true, value }, value && value.pcm ? [value.pcm.buffer] : []);
    } catch (e) {
      this.port.postMessage({ id: m.id, ok: false, error: String(e && e.message || e) });
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const x = this.x;
    if (!x || this.failed || !out || !out[0]) return true;
    const left = out[0];
    const right = out[1] || out[0];
    const frames = left.length;
    if (frames > this.outFrames) { // first call, or a host with a quantum other than 128
      if (this.outPtr) x.free(this.outPtr);
      this.outPtr = x.malloc(frames * 4);
      this.outFrames = frames;
      this.pcm = null;
    }
    // the engine keeps rendering when no song plays, so live notes and release tails sound.
    x.bae_render(this.outPtr, frames);
    if (!this.pcm || this.pcm.buffer !== x.memory.buffer) {
      this.pcm = new Int16Array(x.memory.buffer, this.outPtr, this.outFrames * 2);
    }
    const pcm = this.pcm;
    for (let i = 0; i < frames; i++) {
      left[i] = pcm[i * 2] / 32768;
      right[i] = pcm[i * 2 + 1] / 32768;
    }
    if (++this.quanta >= this.reportEvery) {
      this.quanta = 0;
      if (!this.levelsPtr) this.levelsPtr = x.malloc(16);
      const voices = x.bae_get_channel_levels(this.levelsPtr);
      const done = x.bae_is_done() === 1;
      // report while a song plays, while anything sounds (live notes, tails), and once more when it all stops
      if (this.playing || voices > 0 || this.wasActive) {
        const levels = Array.from(new Uint8Array(x.memory.buffer, this.levelsPtr, 16));
        this.port.postMessage({ event: 'position', ms: x.bae_get_position(), length: x.bae_get_length(), done: this.playing && done, levels, voices });
      }
      this.wasActive = this.playing || voices > 0;
      if (this.playing && done) this.playing = false;
    }
    return true;
  }
}

registerProcessor('bae-processor', BaeProcessor);
