// removes silence at the start of a standard midi file: every event is moved earlier so the first
// note starts `keepMs` after the beginning. setup events before it (tempo, programs, controllers)
// are kept, in order, at the start. usage: node trim-lead-in.mjs in.mid out.mid [keepMs=500]
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output, keepArg] = process.argv.slice(2);
if (!input || !output) { console.error('usage: node trim-lead-in.mjs in.mid out.mid [keepMs]'); process.exit(2); }
const keepMs = Number(keepArg ?? 500);
const d = readFileSync(input);
if (d.toString('latin1', 0, 4) !== 'MThd') throw new Error('not a midi file');
const format = d.readUInt16BE(8), trackCount = d.readUInt16BE(10), division = d.readUInt16BE(12);
if (division & 0x8000) throw new Error('smpte time division is not supported');

function readTrack(start, length) {
  const events = []; let p = start, tick = 0, running = 0; const end = start + length;
  const vlq = () => { let v = 0, b; do { b = d[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
  while (p < end) {
    tick += vlq();
    const b = d[p];
    if (b === 0xff) { const type = d[p + 1]; p += 2; const len = vlq(); events.push({ tick, bytes: Buffer.concat([Buffer.from([0xff, type]), encodeVlq(len), d.subarray(p, p + len)]), meta: type, data: d.subarray(p, p + len) }); p += len; }
    else if (b === 0xf0 || b === 0xf7) { p += 1; const len = vlq(); events.push({ tick, bytes: Buffer.concat([Buffer.from([b]), encodeVlq(len), d.subarray(p, p + len)]) }); p += len; }
    else {
      let status = b; if (b & 0x80) { running = b; p++; } else status = running;
      const n = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 1 : 2;
      events.push({ tick, bytes: Buffer.from([status, ...d.subarray(p, p + n)]), status, d1: d[p], d2: n === 2 ? d[p + 1] : 0 }); p += n;
    }
  }
  return events;
}
function encodeVlq(n) { const out = [n & 0x7f]; n >>= 7; while (n) { out.unshift((n & 0x7f) | 0x80); n >>= 7; } return Buffer.from(out); }

const tracks = []; let off = 14;
for (let t = 0; t < trackCount; t++) { if (d.toString('latin1', off, off + 4) !== 'MTrk') throw new Error('bad track header'); const len = d.readUInt32BE(off + 4); tracks.push(readTrack(off + 8, len)); off += 8 + len; }

const isNoteOn = (e) => e.status !== undefined && (e.status & 0xf0) === 0x90 && e.d2 > 0;
const firstNote = Math.min(...tracks.flat().filter(isNoteOn).map((e) => e.tick));
if (!Number.isFinite(firstNote)) throw new Error('no notes in this file');
// tempo in effect at the first note (default 120 bpm), to turn keepMs into ticks
let tempo = 500000;
for (const e of tracks.flat().filter((e) => e.meta === 0x51 && e.tick <= firstNote).sort((a, b) => a.tick - b.tick)) tempo = e.data.readUIntBE(0, 3);
const keepTicks = Math.round(keepMs * 1000 / tempo * division);
const cut = Math.max(0, firstNote - keepTicks);
const before = firstNote * tempo / division / 1000;

const chunks = [Buffer.from('MThd'), Buffer.from([0, 0, 0, 6]), d.subarray(8, 14)];
for (const events of tracks) {
  const body = []; let last = 0;
  for (const e of events) { const tick = Math.max(0, e.tick - cut); body.push(encodeVlq(tick - last), e.bytes); last = tick; }
  const data = Buffer.concat(body); const head = Buffer.alloc(8); head.write('MTrk', 0, 'latin1'); head.writeUInt32BE(data.length, 4);
  chunks.push(head, data);
}
writeFileSync(output, Buffer.concat(chunks));
console.log(`format ${format}, ${trackCount} tracks, ${division} ticks per beat; first note was at about ${Math.round(before)} ms (at the tempo in effect there), removed ${cut} ticks, first note now at about ${Math.round((firstNote - cut) * tempo / division / 1000)} ms`);
