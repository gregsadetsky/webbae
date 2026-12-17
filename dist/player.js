// player page. plain dom, no framework: one screen of controls over bae.js.
import { BAE } from './v1/bae.js';

const $ = (id) => document.getElementById(id);
const el = {
  bankName: $('bank-name'), bankOpen: $('bank-open'), bankReset: $('bank-reset'), bankFile: $('bank-file'),
  songSelect: $('song-select'), songOpen: $('song-open'), songFile: $('song-file'),
  play: $('play'), stop: $('stop'), seek: $('seek'), time: $('time'),
  tempo: $('tempo'), tempoValue: $('tempo-value'), transpose: $('transpose'), transposeValue: $('transpose-value'),
  channels: $('channels'), status: $('status'), drop: $('drop'),
};

const DEFAULT_BANK = 'Nokia 3510';
const SONGS = [
  ['Boston Rain', 'songs/boston-rain.mid'],
  ["Pedro's Turn", 'songs/pedros-turn.mid'],
  ['Uncle James Funk', 'songs/uncle-james-funk.mid'],
];

let player = null;      // created when the page loads (see ensurePlayer)
let creating = null;
let pendingSong = null; // { name, data } chosen but not yet loaded into the engine
let loadedSong = null;  // name of the song the engine holds
let paused = false;
let seeking = false;
const muted = new Array(16).fill(false);
const soloed = new Array(16).fill(false);
const lamps = [];

// ---- last used bank, remembered in the browser. everything works without it. ----
const store = {
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('minibae', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async run(mode, fn) {
    try {
      const db = await this.open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', mode);
        const req = fn(tx.objectStore('kv'));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
      });
    } catch { return undefined; }
  },
  get(key) { return this.run('readonly', (s) => s.get(key)); },
  set(key, value) { return this.run('readwrite', (s) => s.put(value, key)); },
  remove(key) { return this.run('readwrite', (s) => s.delete(key)); },
};

// ---- helpers ----
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const say = (text = '') => { el.status.textContent = text; };
const fail = (e) => { say(e && e.message ? e.message : String(e)); };
const fetchBytes = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`Could not load ${url}`); return r.arrayBuffer(); };

function showTime(ms, length) {
  el.time.textContent = `${clock(ms)} / ${clock(length)}`;
  if (!seeking) { el.seek.max = String(Math.max(1, length)); el.seek.value = String(Math.min(ms, length)); }
  el.seek.disabled = !length;
}

function showTransport() {
  el.play.textContent = player && player.playing ? 'Pause' : (paused ? 'Resume' : 'Play');
}

// hooks for keyboard.js (keyboard and inspector)
const playerListeners = [], bankListeners = [];
window.minibae = {
  ensurePlayer: () => ensurePlayer(),
  onPlayer: (fn) => { if (player) fn(player); else playerListeners.push(fn); },
  onBankChange: (fn) => bankListeners.push(fn),
  fail: (e) => fail(e),
};

// the engine is prepared as soon as the page loads, so the first key press or play has nothing to
// wait for. browsers only let audio start after a click, tap or key press: until then the context
// sits suspended, and any such gesture wakes it.
let audioContext = null;
const wake = () => { if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {}); };
addEventListener('pointerdown', wake, true);
addEventListener('keydown', wake, true);

// chrome runs an audio worklet at about half speed after it restores a page from its back/forward
// cache (seen with a ten line worklet too), which sounds broken. a restored page starts fresh instead.
addEventListener('pagehide', () => { if (audioContext) audioContext.close().catch(() => {}); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

async function ensurePlayer() {
  if (player) return player;
  if (!creating) {
    creating = (async () => {
      audioContext = new AudioContext({ sampleRate: 44100 });
      const p = await BAE.create({ context: audioContext });
      p.on('position', (ms, length) => showTime(ms, length));
      p.on('levels', (levels) => levels.forEach((v, ch) => { lamps[ch].style.opacity = v ? '1' : '0'; }));
      p.on('ended', () => { paused = false; showTransport(); showTime(0, p.length); });
      const saved = await store.get('bank');
      if (saved && saved.data) {
        try { await p.loadBank(saved.data); setBankName(saved.name, true); } catch { await store.remove('bank'); }
      }
      player = p;
      window.player = p; // for the console and the tests
      playerListeners.forEach((fn) => fn(p));
      return p;
    })();
    creating.catch(() => { creating = null; }); // let the next gesture try again
  }
  return creating;
}

function setBankName(name, custom) {
  el.bankName.textContent = name;
  el.bankReset.hidden = !custom;
}

// settings the engine keeps per song are re-applied after each load
async function applySongSettings() {
  await player.setTranspose(Number(el.transpose.value));
  for (let ch = 0; ch < 16; ch++) {
    if (muted[ch]) await player.muteChannel(ch, true);
    if (soloed[ch]) await player.soloChannel(ch, true);
  }
}

async function loadPending() {
  const p = await ensurePlayer();
  if (!pendingSong) return;
  const song = pendingSong;
  pendingSong = null;
  const length = await p.loadSong(song.data);
  loadedSong = song.name;
  paused = false;
  await applySongSettings();
  showTime(0, length);
}

async function chooseSong(name, getData, autoplay) {
  say();
  try {
    pendingSong = { name, data: await getData() };
    if (player || autoplay) {
      await loadPending();
      if (autoplay) await player.play();
    }
  } catch (e) { fail(e); }
  showTransport();
}

async function useBank(name, data, remember) {
  say();
  try {
    const p = await ensurePlayer();
    const wasPlaying = p.playing;
    const songBytes = currentSongData;
    await p.loadBank(data);
    setBankName(name, name !== DEFAULT_BANK);
    bankListeners.forEach((fn) => fn());
    if (remember) await store.set('bank', { name, data }); else await store.remove('bank');
    // the engine drops the song with the old bank: load it again
    if (songBytes) { pendingSong = { name: loadedSong, data: songBytes }; await loadPending(); if (wasPlaying) await p.play(); }
  } catch (e) { fail(e); }
  showTransport();
}

// keep the bytes of the current song so a bank change can reload it
let currentSongData = null;
const withKeep = (getData) => async () => { currentSongData = await getData(); return currentSongData; };

function isBank(file) { return /\.(hsb|gm)$/i.test(file.name); }

async function openFile(file) {
  const data = await file.arrayBuffer();
  if (isBank(file)) return useBank(file.name, data, true);
  const head = new TextDecoder('latin1').decode(new Uint8Array(data, 0, Math.min(4, data.byteLength)));
  if (head !== 'MThd' && head !== 'IREZ' && head !== 'RIFF') { say(`${file.name} is not a MIDI, RMF or bank file`); return; }
  addSongOption(file.name);
  return chooseSong(file.name, withKeep(async () => data), true);
}

function addSongOption(name) {
  let opt = [...el.songSelect.options].find((o) => o.value === 'file');
  if (!opt) { opt = new Option(name, 'file'); el.songSelect.add(opt); }
  opt.textContent = name;
  el.songSelect.value = 'file';
}

// ---- build the page ----
SONGS.forEach(([name, url]) => el.songSelect.add(new Option(name, url)));

for (let ch = 0; ch < 16; ch++) {
  const box = document.createElement('div');
  box.className = 'ch';
  box.innerHTML = `<span class="num">${ch + 1}</span><span class="lamp"><i></i></span>`
    + `<button class="m" aria-pressed="false" aria-label="Mute channel ${ch + 1}">M</button>`
    + `<button class="s" aria-pressed="false" aria-label="Solo channel ${ch + 1}">S</button>`;
  lamps.push(box.querySelector('i'));
  const [m, s] = box.querySelectorAll('button');
  m.addEventListener('click', async () => {
    muted[ch] = !muted[ch]; m.setAttribute('aria-pressed', String(muted[ch]));
    if (player && loadedSong) await player.muteChannel(ch, muted[ch]).catch(fail);
  });
  s.addEventListener('click', async () => {
    soloed[ch] = !soloed[ch]; s.setAttribute('aria-pressed', String(soloed[ch]));
    if (player && loadedSong) await player.soloChannel(ch, soloed[ch]).catch(fail);
  });
  el.channels.append(box);
}

// ---- events ----
el.songSelect.addEventListener('change', () => {
  const opt = el.songSelect.selectedOptions[0];
  if (opt.value === 'file') return;
  chooseSong(opt.textContent, withKeep(() => fetchBytes(opt.value)), Boolean(player && player.playing));
});

el.play.addEventListener('click', async () => {
  say();
  try {
    const p = await ensurePlayer();
    if (p.playing) { await p.pause(); paused = true; }
    else if (paused) { await p.resume(); paused = false; }
    else {
      if (!pendingSong && !loadedSong) { const opt = el.songSelect.selectedOptions[0]; pendingSong = { name: opt.textContent, data: await withKeep(() => fetchBytes(opt.value))() }; }
      await loadPending();
      await p.play();
    }
  } catch (e) { fail(e); }
  showTransport();
});

el.stop.addEventListener('click', async () => {
  if (!player) return;
  try { await player.stop(); paused = false; showTime(0, player.length); } catch (e) { fail(e); }
  showTransport();
});

el.seek.addEventListener('input', () => { seeking = true; el.time.textContent = `${clock(Number(el.seek.value))} / ${clock(Number(el.seek.max))}`; });
el.seek.addEventListener('change', async () => {
  try { if (player && loadedSong) await player.seek(Number(el.seek.value)); } catch (e) { fail(e); }
  seeking = false;
});

el.tempo.addEventListener('input', () => {
  el.tempoValue.textContent = `${el.tempo.value}%`;
  if (player) player.setTempo(Number(el.tempo.value) / 100).catch(fail);
});
el.tempo.addEventListener('dblclick', () => { el.tempo.value = '100'; el.tempo.dispatchEvent(new Event('input')); });
el.transpose.addEventListener('input', () => {
  const n = Number(el.transpose.value);
  el.transposeValue.textContent = n > 0 ? `+${n}` : String(n);
  if (player && loadedSong) player.setTranspose(n).catch(fail);
});
el.transpose.addEventListener('dblclick', () => { el.transpose.value = '0'; el.transpose.dispatchEvent(new Event('input')); });

el.songOpen.addEventListener('click', () => el.songFile.click());
el.bankOpen.addEventListener('click', () => el.bankFile.click());
el.songFile.addEventListener('change', () => { if (el.songFile.files[0]) openFile(el.songFile.files[0]); el.songFile.value = ''; });
el.bankFile.addEventListener('change', () => { if (el.bankFile.files[0]) openFile(el.bankFile.files[0]); el.bankFile.value = ''; });
el.bankReset.addEventListener('click', async () => useBank(DEFAULT_BANK, await fetchBytes('v1/assets/minibae-nokia-3510.hsb'), false));

let dragDepth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; el.drop.hidden = false; e.preventDefault(); } });
addEventListener('dragover', (e) => { if (!el.drop.hidden) e.preventDefault(); });
addEventListener('dragleave', () => { if (dragDepth > 0 && --dragDepth === 0) el.drop.hidden = true; });
addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; el.drop.hidden = true;
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
  // a bank first, so a song dropped with it plays through it
  for (const f of files.filter(isBank)) await openFile(f);
  const song = files.find((f) => !isBank(f));
  if (song) await openFile(song);
});

// the tempo setting applies as soon as the engine exists
const firstTempo = () => { if (player && el.tempo.value !== '100') player.setTempo(Number(el.tempo.value) / 100).catch(fail); };
el.play.addEventListener('click', () => setTimeout(firstTempo, 0), { once: true });

// show a remembered bank name before the engine starts
store.get('bank').then((saved) => { if (saved && saved.name) setBankName(saved.name, true); });

// prepare the engine now; errors here are not shown, the first gesture retries and reports
ensurePlayer().catch(() => {});
