// browser tests for the worklet, in chromium, firefox and webkit (playwright).
// 1. offline: render through the worklet in an OfflineAudioContext and compare every
//    sample with the native reference wav (test/native/out).
// 2. live: every api method on a real audio context, then the player page driven like a person would.
// usage: node test/browser.mjs [chromium firefox webkit]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as playwright from 'playwright';
import { startServer } from './lib/server.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const browsers = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const offlineJobs = [
  { song: 'combo', rate: 44100, voices: 64, ref: 'combo-44100.wav' },
  { song: 'drums', rate: 16000, voices: 64, ref: 'drums-16000.wav' },
  { song: 'combo', rate: 16000, voices: 4, ref: 'combo-16000-4voices.wav' },
];

function refPcm(name) {
  const b = readFileSync(join(root, 'test/native/out', name));
  return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length));
}

const { server, url } = await startServer(0);
let failures = 0;
const fail = (msg) => { failures++; console.log('  FAIL ' + msg); };

for (const name of browsers) {
  console.log(name);
  let browser;
  try {
    browser = await playwright[name].launch(name === 'chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
  } catch (e) {
    fail(`could not launch: ${String(e.message).split('\n')[0]}`);
    continue;
  }
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(url + '/test/pages/offline.html');
    await page.waitForFunction(() => window.pageReady === true);
    for (const job of offlineJobs) {
      const ref = refPcm(job.ref);
      const frames = ref.length / 2;
      const t0 = Date.now();
      const got = await page.evaluate((j) => window.renderOffline(j), { song: job.song, rate: job.rate, voices: job.voices, frames });
      const buf = Buffer.from(got.pcmBase64, 'base64');
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
      let diff = 0, first = -1, nonzero = 0;
      for (let i = 0; i < ref.length; i++) { if (pcm[i] !== ref[i]) { diff++; if (first < 0) first = i; } if (pcm[i] !== 0) nonzero++; }
      const label = `offline ${job.ref} (${frames} frames, ${Date.now() - t0} ms)`;
      if (got.frames !== frames) fail(`${label}: got ${got.frames} frames`);
      else if (nonzero === 0) fail(`${label}: output is silent`);
      else if (diff) fail(`${label}: ${diff} samples differ, first at ${first}; ${got.inexact} non-integer samples`);
      else console.log(`  ok   ${label}: identical to native`);
    }

    // without any bank the same call must not produce the reference audio
    {
      const got = await page.evaluate((j) => window.renderOffline(j), { song: 'combo', rate: 44100, voices: 64, frames: 44100 * 4, noBank: true });
      const buf = Buffer.from(got.pcmBase64, 'base64');
      const nonzero = buf.some((b) => b !== 0);
      if (nonzero) fail('offline without a bank: produced sound');
      else console.log(`  ok   offline without a bank: silent${got.loadError ? ` (load refused: ${got.loadError})` : ''}`);
    }

    await page.goto(url + '/test/pages/simple.html');
    await page.click('#play');
    const read = async () => {
      const m = /^([\d.]+) s of ([\d.]+) s$/.exec(await page.textContent('#status'));
      return m ? { pos: Number(m[1]), len: Number(m[2]), at: Date.now() } : null;
    };
    await page.waitForFunction(() => /^[\d.]+ s of/.test(document.getElementById('status').textContent), null, { timeout: 15000 }).catch(() => {});
    const a = await read();
    await page.waitForTimeout(3000);
    const b = await read();
    if (!a || !b) fail(`live: no position shown (status: "${await page.textContent('#status')}")`);
    else {
      const wall = (b.at - a.at) / 1000, song = b.pos - a.pos;
      if (Math.abs(song - wall) > 0.4) fail(`live: position moved ${song.toFixed(2)} s in ${wall.toFixed(2)} s of wall time`);
      else console.log(`  ok   live: position moved ${song.toFixed(2)} s in ${wall.toFixed(2)} s, song length ${b.len} s`);
    }
    // every api method on the live player created by the page (window.player)
    const api = await page.evaluate(async () => {
      const p = window.player; const out = []; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const step = async (name, fn) => { try { out.push([name, await fn()]); } catch (e) { out.push([name, 'THREW ' + e.message]); } };
      let ended = 0, errorsSeen = 0, positions = 0;
      p.on('ended', () => ended++); p.on('error', () => errorsSeen++); const off = p.on('position', () => positions++);
      await step('pause holds position', async () => { await p.pause(); await wait(300); const a = p.position; await wait(600); return p.position === a && !p.playing; });
      await step('resume advances', async () => { const a = p.position; await p.resume(); await wait(800); return p.position > a + 400 && p.playing; });
      await step('seek', async () => { await p.seek(6000); await wait(400); return p.position >= 6000 && p.position < 7500; });
      // what tempo does to the audio is checked at the shim level (test/shim.mjs)
      await step('setTempo', async () => { await p.setTempo(2); await p.setTempo(1); try { await p.setTempo(0); return false; } catch { return true; } });
      await step('setTranspose', async () => { await p.setTranspose(3); await p.setTranspose(0); return true; });
      await step('muteChannel', async () => { await p.muteChannel(9, true); await p.muteChannel(9, false); return true; });
      await step('soloChannel', async () => { await p.soloChannel(1, true); await p.soloChannel(1, false); return true; });
      await step('controlChange', async () => { await p.controlChange(1, 7, 90); return true; });
      await step('levels event', async () => { // right after a seek few notes sound (held notes are not re-triggered), so watch for up to 3 s
        let got = null, good = null; const offL = p.on('levels', (l, v) => { got = [l, v]; if (Array.isArray(l) && l.length === 16 && v > 0 && l.some((x) => x > 0)) good = got; }); for (let i = 0; i < 30 && !good; i++) await wait(100); offL(); return Boolean(good) || `last saw ${JSON.stringify(got)} at ${p.position} ms, playing ${p.playing}`; });
      await step('setMaxVoices', async () => { await p.setMaxVoices(4); await p.setMaxVoices(60); return true; });
      await step('setMixLevel', async () => { await p.setMixLevel(8); await p.setMixLevel(0); return true; });
      await step('setReverb', async () => { await p.setReverb(6); await p.setReverb(1); return true; });
      await step('live notes', async () => { await p.programChange(0, 80); await p.noteOn(0, 72, 100); await wait(150); await p.noteOff(0, 72); return true; });
      await step('bad argument rejects and emits error', async () => { const before = errorsSeen; try { await p.muteChannel(99, true); return false; } catch { return errorsSeen === before + 1; } });
      await step('ended event', async () => { await p.seek(p.length - 700); for (let i = 0; i < 60 && !ended; i++) await wait(100); return ended === 1 && !p.playing; });
      await step('listener removal', async () => { off(); const n = positions; await p.play(); await wait(500); return positions === n && n > 5; });
      await step('stop', async () => { await p.stop(); return !p.playing && p.position === 0; });
      await step('loadSong returns the length', async () => { const b = await (await fetch('/test/midi/lead.mid')).arrayBuffer(); const len = await p.loadSong(b); return len > 9000 && len < 11000 && b.byteLength > 0; });
      await step('close', async () => { await p.close(); return p.context.state === 'closed'; });
      return out;
    });
    for (const [name, result] of api) { if (result === true) console.log(`  ok   api: ${name}`); else fail(`api: ${name}: ${result}`); }
    // the player page, driven like a person would
    {
      await page.goto(url + '/dist/player.html');
      const ui = [];
      const expect = (name, ok, detail = '') => ui.push([name, ok, detail]);
      const text = (sel) => page.textContent(sel);
      const secs = async () => { const m = /^(\d+):(\d+) \/ (\d+):(\d+)$/.exec(await text('#time')); return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : [-1, -1]; };
      // the engine gets ready with no click at all, so the first key press does not wait for loading
      await page.waitForFunction(() => window.player && window.lastInspect !== undefined, null, { timeout: 8000 }).catch(() => {});
      const pre = await page.evaluate(() => ({ ready: Boolean(window.player), state: window.player && window.player.context.state }));
      expect('engine is ready before any click', pre.ready, JSON.stringify(pre));
      {
        const key = await page.locator('#keyboard [data-note="64"]').boundingBox();
        await page.evaluate(() => { window.firstNote = null; const p = window.player; p.on('levels', (l, v) => { if (v > 0 && !window.firstNote) window.firstNote = performance.now(); }); });
        const t0 = await page.evaluate(() => performance.now());
        await page.mouse.move(key.x + key.width / 2, key.y + key.height - 10); await page.mouse.down();
        await page.waitForFunction(() => window.firstNote, null, { timeout: 5000 }).catch(() => {});
        const t1 = await page.evaluate(() => window.firstNote); await page.mouse.up();
        // levels are reported about 20 times a second, so this is an upper bound on the delay
        expect('first key press sounds without a loading wait', t1 && t1 - t0 < 400, `voices seen ${t1 ? Math.round(t1 - t0) : 'never'} ms after the press, context ${await page.evaluate(() => window.player.context.state)}`);
        await page.waitForTimeout(300);
      }
      expect('page shows the default bank and three song', (await text('#bank-name')) === 'Nokia 3510' && (await page.locator('#song-select option').count()) === 3);
      await page.click('#play');
      await page.waitForFunction(() => document.getElementById('play').textContent === 'Pause', null, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(2500);
      let [pos, len] = await secs();
      expect('play: time advances, button says Pause', (await text('#play')) === 'Pause' && pos >= 1 && pos <= 4 && len > 20, `time "${await text('#time')}"`);
      await page.waitForFunction(() => [...document.querySelectorAll('.lamp i')].some((i) => Number(i.style.opacity) > 0), null, { timeout: 4000 }).catch(() => {});
      const lit = await page.evaluate(() => [...document.querySelectorAll('.lamp i')].filter((i) => Number(i.style.opacity) > 0).length);
      expect('channel lamps light up', lit >= 1, `${lit} lit`);
      await page.click('.ch:nth-child(10) button.m');
      await page.click('.ch:nth-child(2) button.s');
      expect('mute and solo buttons toggle', (await page.getAttribute('.ch:nth-child(10) button.m', 'aria-pressed')) === 'true' && (await page.getAttribute('.ch:nth-child(2) button.s', 'aria-pressed')) === 'true');
      await page.click('.ch:nth-child(2) button.s');
      await page.click('#play');
      await page.waitForTimeout(300); const [p1] = await secs(); await page.waitForTimeout(1500); const [p2] = await secs();
      expect('pause holds the time, button says Resume', (await text('#play')) === 'Resume' && p1 === p2, `${p1} -> ${p2}`);
      await page.click('#play');
      await page.waitForTimeout(400);
      await page.evaluate(() => { const s = document.getElementById('seek'); s.value = String(Math.round(Number(s.max) / 2)); s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(800); [pos, len] = await secs();
      expect('seek bar jumps to the middle', Math.abs(pos - len / 2) <= 3, `time "${await text('#time')}"`);
      await page.evaluate(() => { const t = document.getElementById('tempo'); t.value = '200'; t.dispatchEvent(new Event('input')); });
      const [t1] = await secs(); await page.waitForTimeout(2000); const [t2] = await secs();
      expect('tempo 200% runs the song clock twice as fast', (await text('#tempo-value')) === '200%' && t2 - t1 >= 3 && t2 - t1 <= 5, `${t2 - t1} s of song in 2 s`);
      await page.evaluate(() => { const t = document.getElementById('tempo'); t.value = '100'; t.dispatchEvent(new Event('input')); const x = document.getElementById('transpose'); x.value = '-3'; x.dispatchEvent(new Event('input')); });
      expect('transpose readout', (await text('#transpose-value')) === '-3');
      await page.setInputFiles('#song-file', join(root, 'test/midi/lead.mid'));
      await page.waitForFunction(() => /\/ 0:10$/.test(document.getElementById('time').textContent), null, { timeout: 8000 }).catch(() => {});
      expect('opening a midi file loads and plays it', (await page.locator('#song-select option:checked').textContent()) === 'lead.mid' && /\/ 0:10$/.test(await text('#time')) && (await text('#play')) === 'Pause', `time "${await text('#time')}", selected "${await page.locator('#song-select option:checked').textContent()}"`);
      await page.setInputFiles('#bank-file', join(root, 'vendor/miniBAE/minibae/banks/patches/patches.hsb'));
      // the song is reloaded after the bank: wait for the settled state, not the moment in between
      await page.waitForFunction(() => document.getElementById('bank-name').textContent === 'patches.hsb' && /\/ 0:10$/.test(document.getElementById('time').textContent), null, { timeout: 8000 }).catch(() => {});
      expect('opening a bank switches to it and keeps the song', (await text('#bank-name')) === 'patches.hsb' && !(await page.isHidden('#bank-reset')) && /\/ 0:10$/.test(await text('#time')), `bank "${await text('#bank-name')}", status "${await text('#status')}"`);
      await page.setInputFiles('#song-file', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello, not music') });
      await page.waitForTimeout(300);
      expect('a file that is not music is refused with a message', /not a MIDI/.test(await text('#status')), `status "${await text('#status')}"`);
      await page.reload();
      await page.waitForFunction(() => document.getElementById('bank-name').textContent === 'patches.hsb', null, { timeout: 5000 }).catch(() => {});
      expect('the bank is remembered after a reload', (await text('#bank-name')) === 'patches.hsb', `bank "${await text('#bank-name')}"`);
      await page.click('#play');
      await page.waitForFunction(() => document.getElementById('play').textContent === 'Pause', null, { timeout: 15000 }).catch(() => {});
      await page.click('#bank-reset');
      await page.waitForFunction(() => document.getElementById('bank-name').textContent === 'Nokia 3510', null, { timeout: 8000 }).catch(() => {});
      expect('reset returns to the Nokia bank', (await text('#bank-name')) === 'Nokia 3510' && (await page.isHidden('#bank-reset')), `bank "${await text('#bank-name')}", status "${await text('#status')}"`);
      // computer keyboard: a plays the c in the middle of the shown range, w the black key above it
      await page.evaluate(() => document.activeElement && document.activeElement.blur()); // focus off the controls
      await page.keyboard.down('a'); await page.waitForTimeout(250);
      const aDown = await page.evaluate(() => [...document.querySelectorAll('#keyboard .down')].map((k) => k.dataset.note));
      await page.keyboard.up('a'); await page.keyboard.down('w'); await page.waitForTimeout(200);
      const wDown = await page.evaluate(() => [...document.querySelectorAll('#keyboard .down')].map((k) => k.dataset.note));
      await page.keyboard.up('w'); await page.waitForTimeout(150);
      const noneDown = await page.evaluate(() => document.querySelectorAll('#keyboard .down').length);
      expect('computer keys play the piano', aDown.join() === '60' && wDown.join() === '61' && noneDown === 0, `a -> ${aDown}, w -> ${wDown}, still down after release ${noneDown}`);
      await page.keyboard.press('x'); const up = await page.locator('#keyboard .white').first().getAttribute('data-note'); await page.keyboard.press('z');
      expect('z and x change the octave', up === '60' && (await page.locator('#keyboard .white').first().getAttribute('data-note')) === '48', `after x the first key is ${up}`);
      // keyboard and inspector
      await page.selectOption('#program', '80');
      const box = await page.locator('#keyboard [data-note="69"]').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10); await page.mouse.down();
      await page.waitForFunction(() => window.lastInspect && window.lastInspect.instrument === 80, null, { timeout: 5000 }).catch(() => {});
      const pressed = await page.evaluate(() => ({ down: document.querySelector('#keyboard [data-note="69"]').classList.contains('down'), info: window.lastInspect && { sr: window.lastInspect.sampleRate, frames: window.lastInspect.frames, loop: window.lastInspect.loopEnd - window.lastInspect.loopStart, pcm: window.lastInspect.pcm.length, stages: window.lastInspect.envelope.length }, wavePixels: (() => { const c = document.getElementById('wave'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })() }));
      await page.mouse.up();
      expect('keyboard: key shows pressed and the lead instrument is inspected', pressed.down && pressed.info && pressed.info.sr === 15860 && pressed.info.loop === 54 && pressed.info.pcm === pressed.info.frames && pressed.info.stages >= 2 && pressed.wavePixels > 500, JSON.stringify(pressed));
      await page.waitForTimeout(200);
      expect('keyboard: key releases', !(await page.evaluate(() => document.querySelector('#keyboard [data-note="69"]').classList.contains('down'))));
      await page.selectOption('#program', '128');
      const kb = await page.locator('#keyboard [data-note="48"]').boundingBox();
      await page.mouse.move(kb.x + kb.width / 2, kb.y + kb.height - 10); await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
      const perc = await page.evaluate(() => window.lastInspect && { inst: window.lastInspect.instrument, sr: window.lastInspect.sampleRate });
      // a percussion key with no sound in this bank: no error shown, the inspector line says so
      await page.click('#octave-down'); await page.click('#octave-down');
      const dead = await page.locator('#keyboard [data-note="24"]').boundingBox();
      await page.mouse.move(dead.x + dead.width / 2, dead.y + dead.height - 10); await page.mouse.down(); await page.waitForTimeout(500); await page.mouse.up();
      expect('a percussion key with no sound shows no error and an empty inspector', (await text('#status')) === '' && (await page.evaluate(() => window.lastInspect === null)), `status "${await text('#status')}"`);
      await page.click('#octave-up'); await page.click('#octave-up');
      expect('percussion picker inspects the sound on the pressed key', perc && perc.inst === 128 + 48 && perc.sr > 0, JSON.stringify(perc));
      await page.click('#stop');
      await page.waitForTimeout(300);
      expect('stop returns to the star', (await text('#play')) === 'Play' && /^0:00 /.test(await text('#time')), `time "${await text('#time')}"`);
      if (process.env.SHOT) { await page.click('#play'); await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); await page.setViewportSize({ width: 390, height: 800 }); await page.screenshot({ path: `${process.env.SHOT}-${name}-narrow.png` }); }
      for (const [n, ok, detail] of ui) { if (ok) console.log(`  ok   ui: ${n}`); else fail(`ui: ${n}${detail ? ` (${detail})` : ''}`); }
    }
    if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  } catch (e) {
    fail(String(e.message).split('\n')[0]);
  } finally {
    await browser.close();
  }
}
server.close();
console.log(failures ? `${failures} failure(s)` : 'all browser checks passed');
process.exit(failures ? 1 : 0);
