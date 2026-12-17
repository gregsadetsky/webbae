// node helpers: instantiate a bae wasm build (no emscripten glue) and render a song.
// mirrors engine/render_main.c so output can be compared with the native reference.
import { readFileSync } from 'node:fs';

export function wasiStubs(getMemory) {
  // the engine never needs real files or a real clock for rendering.
  const ok = () => 0;
  const badf = () => 8;
  return {
    wasi_snapshot_preview1: new Proxy({
      fd_write(fd, iov, iovcnt, pnum) {
        const mem = new DataView(getMemory().buffer);
        let n = 0;
        for (let i = 0; i < iovcnt; i++) n += mem.getUint32(iov + i * 8 + 4, true);
        mem.setUint32(pnum, n, true);
        return 0;
      },
      clock_time_get(id, precision, ptime) {
        new DataView(getMemory().buffer).setBigUint64(ptime, 0n, true);
        return 0;
      },
      proc_exit(code) { throw new Error('proc_exit ' + code); },
      environ_sizes_get(pcount, psize) {
        const mem = new DataView(getMemory().buffer);
        mem.setUint32(pcount, 0, true); mem.setUint32(psize, 0, true);
        return 0;
      },
      environ_get: ok,
    }, { get: (t, name) => t[name] ?? badf }),
    env: new Proxy({}, { get: (t, name) => () => { throw new Error('unexpected env import called: ' + String(name)); } }),
  };
}

export async function render(module, bank, songPath, rate, voices, chunk = 128, tailMs = 1500, mixLevel = 0, velocityCurve = -1) {
  let instance;
  instance = await WebAssembly.instantiate(module, wasiStubs(() => instance.exports.memory));
  const x = instance.exports;
  x._initialize?.();
  const put = (bytes) => { const p = x.malloc(bytes.length); new Uint8Array(x.memory.buffer).set(bytes, p); return p; };
  const check = (name, err) => { if (err !== 0) throw new Error(`${name} failed: ${err}`); };
  check('bae_init', x.bae_init(rate, voices));
  const song = readFileSync(songPath);
  let p = put(bank); check('bae_load_bank', x.bae_load_bank(p, bank.length)); x.free(p);
  p = put(song); check('bae_load_song', x.bae_load_song(p, song.length)); x.free(p);
  if (velocityCurve >= 0) check('bae_set_velocity_curve', x.bae_set_velocity_curve(velocityCurve));
  if (mixLevel) check('bae_set_mix_level', x.bae_set_mix_level(mixLevel));
  check('bae_play', x.bae_play());
  const buf = x.malloc(chunk * 4);
  const parts = [];
  let total = 0;
  let tail = Math.trunc(tailMs * rate / 1000);
  const maxFrames = rate * 600;
  while (total < maxFrames) {
    if (x.bae_is_done()) { if (tail <= 0) break; tail -= chunk; }
    x.bae_render(buf, chunk);
    parts.push(new Int16Array(x.memory.buffer, buf, chunk * 2).slice());
    total += chunk;
  }
  const pcm = new Int16Array(total * 2);
  parts.forEach((part, i) => pcm.set(part, i * chunk * 2));
  return { pcm, slice: x.bae_slice_frames(), mixLevel: x.bae_get_mix_level() };
}

export function wav(pcm, rate) {
  const out = Buffer.alloc(44 + pcm.length * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + pcm.length * 2, 4); out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22); out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(out, 44);
  return out;
}


export const jobs = [];
for (const song of ['piano', 'drums', 'strings', 'lead', 'combo']) {
  for (const rate of [44100, 16000]) jobs.push({ song, rate, voices: 64, name: `${song}-${rate}.wav` });
}
for (const voices of [4, 16]) jobs.push({ song: 'combo', rate: 16000, voices, name: `combo-16000-${voices}voices.wav` });
