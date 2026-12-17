// on screen keyboard and instrument inspector. talks to the player the main page creates.
const $ = (id) => document.getElementById(id);
const program = $('program'), keyboard = $('keyboard'), wave = $('wave'), envelope = $('envelope');

const GM = ['Acoustic Grand Piano', 'Bright Acoustic Piano', 'Electric Grand Piano', 'Honky-tonk Piano', 'Electric Piano 1', 'Electric Piano 2', 'Harpsichord', 'Clavinet', 'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba', 'Xylophone', 'Tubular Bells', 'Dulcimer', 'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ', 'Reed Organ', 'Accordion', 'Harmonica', 'Tango Accordion', 'Acoustic Guitar (nylon)', 'Acoustic Guitar (steel)', 'Electric Guitar (jazz)', 'Electric Guitar (clean)', 'Electric Guitar (muted)', 'Overdriven Guitar', 'Distortion Guitar', 'Guitar Harmonics', 'Acoustic Bass', 'Electric Bass (finger)', 'Electric Bass (pick)', 'Fretless Bass', 'Slap Bass 1', 'Slap Bass 2', 'Synth Bass 1', 'Synth Bass 2', 'Violin', 'Viola', 'Cello', 'Contrabass', 'Tremolo Strings', 'Pizzicato Strings', 'Orchestral Harp', 'Timpani', 'String Ensemble 1', 'String Ensemble 2', 'Synth Strings 1', 'Synth Strings 2', 'Choir Aahs', 'Voice Oohs', 'Synth Voice', 'Orchestra Hit', 'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass Section', 'Synth Brass 1', 'Synth Brass 2', 'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn', 'Bassoon', 'Clarinet', 'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi', 'Whistle', 'Ocarina', 'Lead 1 (square)', 'Lead 2 (sawtooth)', 'Lead 3 (calliope)', 'Lead 4 (chiff)', 'Lead 5 (charang)', 'Lead 6 (voice)', 'Lead 7 (fifths)', 'Lead 8 (bass + lead)', 'Pad 1 (new age)', 'Pad 2 (warm)', 'Pad 3 (polysynth)', 'Pad 4 (choir)', 'Pad 5 (bowed)', 'Pad 6 (metallic)', 'Pad 7 (halo)', 'Pad 8 (sweep)', 'FX 1 (rain)', 'FX 2 (soundtrack)', 'FX 3 (crystal)', 'FX 4 (atmosphere)', 'FX 5 (brightness)', 'FX 6 (goblins)', 'FX 7 (echoes)', 'FX 8 (sci-fi)', 'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bagpipe', 'Fiddle', 'Shanai', 'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom', 'Synth Drum', 'Reverse Cymbal', 'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet', 'Telephone Ring', 'Helicopter', 'Applause', 'Gunshot'];
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (n) => `${NOTE[n % 12]}${Math.floor(n / 12) - 1}`;
const PERCUSSION = 128; // value of the percussion entry in the picker
const LIVE_CHANNEL = 0;

let base = 48; // lowest key shown (C3)
let lastNote = 60;
const held = new Map(); // pointer id -> note
let inspectToken = 0;

const getPlayer = () => window.minibae.ensurePlayer();
const isPercussion = () => Number(program.value) === PERCUSSION;
const channel = () => (isPercussion() ? 9 : LIVE_CHANNEL);
const instrumentFor = (note) => (isPercussion() ? 128 + note : Number(program.value));

GM.forEach((name, i) => program.add(new Option(`${i + 1}  ${name}`, String(i))));
program.add(new Option('Percussion (one sound per key)', String(PERCUSSION)));

function buildKeyboard() {
  keyboard.textContent = '';
  const whites = [];
  for (let n = base; n < base + 36; n++) if (!NOTE[n % 12].includes('#')) whites.push(n);
  whites.forEach((n) => {
    const k = document.createElement('div');
    k.className = 'white'; k.dataset.note = String(n);
    if (n % 12 === 0) k.innerHTML = `<span>${noteName(n)}</span>`;
    keyboard.append(k);
  });
  const w = 100 / whites.length;
  whites.forEach((n, i) => {
    const sharp = n + 1;
    if (!NOTE[sharp % 12].includes('#') || sharp >= base + 36) return;
    const k = document.createElement('div');
    k.className = 'black'; k.dataset.note = String(sharp);
    k.style.left = `${(i + 1) * w - w * 0.3}%`; k.style.width = `${w * 0.6}%`;
    keyboard.append(k);
  });
}

const keyEl = (note) => keyboard.querySelector(`[data-note="${note}"]`);

async function press(id, note) {
  if (held.get(id) === note) return;
  release(id);
  held.set(id, note);
  keyEl(note)?.classList.add('down');
  lastNote = note;
  try {
    const p = await getPlayer();
    await p.noteOn(channel(), note, 100);
  } catch (e) {
    // a key with no sound (percussion outside the kit, a program the bank lacks) is not an error to show
    if (!/no instrument/.test(e.message)) window.minibae.fail(e);
  }
  inspect();
}

function release(id) {
  const note = held.get(id);
  if (note === undefined) return;
  held.delete(id);
  if (![...held.values()].includes(note)) keyEl(note)?.classList.remove('down');
  if (window.player) window.player.noteOff(channel(), note).catch(() => {});
}

const noteAt = (e) => { const t = document.elementFromPoint(e.clientX, e.clientY); return t && t.closest ? Number(t.closest('[data-note]')?.dataset.note ?? NaN) : NaN; };
keyboard.addEventListener('pointerdown', (e) => { e.preventDefault(); keyboard.setPointerCapture(e.pointerId); const n = noteAt(e); if (!Number.isNaN(n)) press(e.pointerId, n); });
keyboard.addEventListener('pointermove', (e) => { if (!held.has(e.pointerId)) return; const n = noteAt(e); if (!Number.isNaN(n)) press(e.pointerId, n); });
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) keyboard.addEventListener(type, (e) => release(e.pointerId));

// computer keyboard: the home row plays white keys from the c in the middle of the shown range,
// the row above plays the black keys. z and x move down and up an octave.
const KEYS = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16 };
const typing = (el) => el && (el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type !== 'range'));
addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
  const k = e.key.toLowerCase();
  if (k === 'z') { $('octave-down').click(); return; }
  if (k === 'x') { $('octave-up').click(); return; }
  if (!(k in KEYS)) return;
  e.preventDefault();
  press('key-' + k, base + 12 + KEYS[k]);
});
addEventListener('keyup', (e) => release('key-' + e.key.toLowerCase()));
addEventListener('blur', () => { for (const id of [...held.keys()]) release(id); });

program.addEventListener('change', async () => {
  if (window.player) {
    await window.player.allNotesOff().catch(() => {});
    if (!isPercussion()) await window.player.programChange(LIVE_CHANNEL, Number(program.value)).catch(window.minibae.fail);
  }
  inspect();
});
// the program picked before the engine existed
window.minibae.onPlayer((p) => { if (!isPercussion() && program.value !== '0') p.programChange(LIVE_CHANNEL, Number(program.value)).catch(() => {}); });

const shift = (by) => { for (const id of [...held.keys()]) release(id); base += by; buildKeyboard(); };
$('octave-down').addEventListener('click', () => { if (base >= 12) shift(-12); });
$('octave-up').addEventListener('click', () => { if (base + 36 <= 108) shift(12); });

// ---- inspector ----
function colors() {
  const css = getComputedStyle(document.documentElement);
  return { ink: css.getPropertyValue('--ink').trim(), dim: css.getPropertyValue('--dim').trim(), accent: css.getPropertyValue('--accent').trim(), line: css.getPropertyValue('--line').trim() };
}

function drawWave(info) {
  const c = wave.getContext('2d'), W = wave.width, H = wave.height, col = colors();
  c.clearRect(0, 0, W, H);
  if (!info) return;
  const { pcm, frames, loopStart, loopEnd, loops } = info;
  if (loops) { c.fillStyle = col.accent; c.globalAlpha = 0.18; c.fillRect(loopStart / frames * W, 0, Math.max(1, (loopEnd - loopStart) / frames * W), H); c.globalAlpha = 1; }
  c.strokeStyle = col.line; c.beginPath(); c.moveTo(0, H / 2); c.lineTo(W, H / 2); c.stroke();
  const yOf = (v) => H / 2 - v / 32768 * (H / 2 - 4);
  if (frames <= W) {
    c.strokeStyle = col.ink; c.lineWidth = 1.2; c.beginPath();
    for (let i = 0; i < frames; i++) { const x = i / Math.max(1, frames - 1) * W; if (i) c.lineTo(x, yOf(pcm[i])); else c.moveTo(x, yOf(pcm[i])); }
    c.stroke();
  } else {
    // more samples than pixels: fill the band between the highest and lowest sample of each column
    const hi = new Array(W), lo = new Array(W);
    for (let x = 0; x < W; x++) {
      const a = Math.floor(x / W * frames), b = Math.max(a + 1, Math.floor((x + 1) / W * frames));
      let mn = 32767, mx = -32768; for (let i = a; i < b; i++) { if (pcm[i] < mn) mn = pcm[i]; if (pcm[i] > mx) mx = pcm[i]; }
      hi[x] = yOf(mx) - 0.6; lo[x] = yOf(mn) + 0.6;
    }
    c.fillStyle = col.ink; c.beginPath(); c.moveTo(0, hi[0]);
    for (let x = 1; x < W; x++) c.lineTo(x, hi[x]);
    for (let x = W - 1; x >= 0; x--) c.lineTo(x, lo[x]);
    c.closePath(); c.fill();
  }
  if (loops) { c.strokeStyle = col.accent; c.lineWidth = 1.5; for (const f of [loopStart, loopEnd]) { c.beginPath(); c.moveTo(f / frames * W, 0); c.lineTo(f / frames * W, H); c.stroke(); } }
}

// a picture of the stages in order. time on the x axis is compressed so short and long stages both show;
// a sustain stage has no length of its own and is drawn as a fixed width hold.
function drawEnvelope(info) {
  const c = envelope.getContext('2d'), W = envelope.width, H = envelope.height, col = colors();
  c.clearRect(0, 0, W, H);
  if (!info || !info.envelope.length) return;
  const top = Math.max(8192, ...info.envelope.map((s) => (s.kind === 'sustain' && s.level < 0 ? 0 : s.level)));
  const widthOf = (s) => (s.kind === 'sustain' ? 90 : 18 + 26 * Math.log10(1 + s.timeMs));
  const total = info.envelope.reduce((sum, s) => sum + widthOf(s), 0);
  const scale = (W - 16) / total, y = (level) => H - 18 - Math.max(0, level) / top * (H - 30);
  let x = 8, level = 0;
  c.font = '11px system-ui, sans-serif'; c.textAlign = 'center';
  c.strokeStyle = col.ink; c.lineWidth = 1.6; c.beginPath(); c.moveTo(x, y(0));
  const labels = [];
  for (const s of info.envelope) {
    const w = widthOf(s) * scale;
    if (s.kind === 'sustain') {
      const end = s.level < 0 ? level * 0.6 : s.level; // a negative level is a decay rate: draw a slow fall
      if (s.level >= 0) { c.lineTo(x, y(s.level)); }
      c.lineTo(x + w, y(end));
      labels.push([x + w / 2, s.level < 0 ? 'held, decaying' : 'held']);
      level = end;
    } else {
      c.lineTo(x + w, y(s.level));
      labels.push([x + w / 2, s.timeMs >= 1000 ? `${(s.timeMs / 1000).toFixed(1)} s` : `${Math.round(s.timeMs)} ms`]);
      level = s.level;
    }
    x += w;
  }
  c.stroke();
  c.fillStyle = col.dim; labels.forEach(([lx, text]) => c.fillText(text, lx, H - 4));
}

async function inspect() {
  const token = ++inspectToken;
  if (!window.player) return;
  const note = lastNote;
  let info = null;
  try { info = await window.player.inspectInstrument(instrumentFor(note), note); } catch { /* no bank */ }
  if (token !== inspectToken) return;
  window.lastInspect = info; // for the tests
  drawWave(info); drawEnvelope(info); // both clear the canvas when there is nothing to show
}

window.minibae.onPlayer(() => inspect());
window.minibae.onBankChange(() => inspect());
buildKeyboard();
