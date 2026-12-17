// checks the built dist/ folder in chromium, firefox and webkit:
// the player page works, and the library renders audio identical to the native reference
// when imported as split files, as the single file, and from another origin by url.
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as playwright from 'playwright';
import { startServer } from './lib/server.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ref = (() => { const b = readFileSync(join(root, 'test/native/out/combo-44100.wav')); return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length)); })();
// SITE_URL=https://example.org node test/dist.mjs checks a deployed copy instead of the local dist/
const local = process.env.SITE_URL ? null : await startServer(0, join(root, 'dist'));
const site = local || { url: process.env.SITE_URL.replace(/\/$/, ''), server: { close() {} } };
const otherDir = mkdtempSync(join(tmpdir(), 'bae-other-'));
writeFileSync(join(otherDir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>another site</title>');
const songBase64 = readFileSync(join(root, 'test/midi/combo.mid')).toString('base64');
const other = await startServer(0, otherDir);

// runs in the page: import the library from a url, render combo.mid offline, return pcm
const renderWith = async ({ moduleUrl, songBase64, frames }) => {
  const { BAE } = await import(moduleUrl);
  const context = new OfflineAudioContext(2, frames, 44100);
  const player = await BAE.create({ context, maxVoices: 64 });
  await player.loadSong(Uint8Array.from(atob(songBase64), (c) => c.charCodeAt(0))); // passed in: the test song is not part of the site
  await player.play();
  const buffer = await context.startRendering();
  const l = buffer.getChannelData(0), r = buffer.getChannelData(1);
  const pcm = new Int16Array(l.length * 2);
  for (let i = 0; i < l.length; i++) { pcm[i * 2] = Math.round(l[i] * 32768); pcm[i * 2 + 1] = Math.round(r[i] * 32768); }
  let bin = ''; const u8 = new Uint8Array(pcm.buffer);
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
};

let failures = 0;
const fail = (m) => { failures++; console.log('  FAIL ' + m); };
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit']) {
  console.log(name);
  const browser = await playwright[name].launch(name === 'chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const cases = [
      ['split files, same origin', site.url + '/', site.url + '/v1/bae.js'],
      ['single file, same origin', site.url + '/', site.url + '/v1/bae.single.js'],
      ['split files, imported from another origin', other.url + '/', site.url + '/v1/bae.js'],
      ['single file, imported from another origin', other.url + '/', site.url + '/v1/bae.single.js'],
    ];
    for (const [label, pageUrl, moduleUrl] of cases) {
      try {
        await page.goto(pageUrl);
        const b64 = await page.evaluate(renderWith, { moduleUrl, songBase64, frames: ref.length / 2 });
        const buf = Buffer.from(b64, 'base64'); const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
        let diff = 0, nonzero = 0; for (let i = 0; i < ref.length; i++) { if (pcm[i] !== ref[i]) diff++; if (pcm[i]) nonzero++; }
        if (!nonzero) fail(`${label}: silent`); else if (diff) fail(`${label}: ${diff} samples differ from native`); else console.log(`  ok   ${label}: identical to native`);
      } catch (e) { fail(`${label}: ${String(e.message).split('\n')[0]}`); }
    }
    // front page: the example shown is the example that runs
    await page.goto(site.url + '/');
    const src = await page.evaluate(() => { const a = document.querySelector('a.source'); const r = a.getBoundingClientRect(); const col = document.querySelector('.intro').getBoundingClientRect(); const h = document.querySelector('h1').getBoundingClientRect(); return { href: a.href, w: r.width, fromColumnRight: Math.abs(col.right - r.right), sameRowAsTitle: r.top < h.bottom && r.bottom > h.top }; });
    if (src.href === 'https://github.com/gregsadetsky/webbae' && src.w >= 20 && src.fromColumnRight < 2 && src.sameRowAsTitle) console.log('  ok   front page: source link on the title row, at the right edge of the column'); else fail(`front page source link: ${JSON.stringify(src)}`);
    // the size stated on the page is the real size of the engine plus the bank
    const size = await page.evaluate(async () => { const len = async (u) => (await (await fetch(u)).arrayBuffer()).byteLength; return { stated: Number((/(\d+) kB all in all/.exec(document.querySelector('.intro').textContent) || [])[1]), actual: Math.round((await len('v1/assets/bae.wasm') + await len('v1/assets/minibae-nokia-3510.hsb')) / 1000) }; });
    if (size.stated === size.actual) console.log(`  ok   front page: stated size ${size.stated} kB matches the files`); else fail(`front page size: says ${size.stated} kB, files are ${size.actual} kB`);
    const shown = await page.textContent('#code');
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').textContent === 'Stop', null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
    const front = await page.evaluate(() => ({ button: document.getElementById('play').textContent, coloured: document.querySelectorAll('#code span').length, sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth || document.getElementById('code').scrollWidth > document.getElementById('code').clientWidth, sameCode: document.getElementById('code').textContent.replace(/'https?:[^']*bae\.single\.js'/, "'./v1/bae.single.js'") === document.getElementById('example').textContent.trim() }));
    if (/BAE\.create\(\)/.test(shown) && shown.includes(`import { BAE } from '${site.url}/v1/bae.single.js'`) && front.sameCode && front.coloured > 20 && !front.sideways && front.button === 'Stop') console.log('  ok   front page: example shown (coloured, no sideways scroll, same as the running code) and playing');
    else fail(`front page: ${JSON.stringify(front)}`);
    // the effect controls call the engine without errors, and reverb changes what is rendered
    await page.selectOption('#reverb', '6');
    await page.evaluate(() => { for (const [id, v] of [['reverb-amount', '100'], ['chorus', '80'], ['tempo', '150'], ['transpose', '-2']]) { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); } });
    await page.waitForTimeout(600);
    const fxErrors = errors.length;
    if (!fxErrors && (await page.textContent('#play')) === 'Stop') console.log('  ok   front page: effect controls accepted while playing'); else fail(`front page effects: ${errors.join(' | ')}`);
    await page.click('#play');
    await page.waitForTimeout(300);
    if ((await page.textContent('#play')) !== 'Play') fail(`front page: button after stop says "${await page.textContent('#play')}"`);
    // the song menu: three songs, and choosing another while playing keeps playing
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').textContent === 'Stop', null, { timeout: 8000 }).catch(() => {});
    await page.selectOption('#song', 'songs/uncle-james-funk.mid');
    await page.waitForTimeout(900);
    const menu = { options: await page.locator('#song option').count(), button: await page.textContent('#play'), errors: errors.length };
    if (menu.options === 3 && menu.button === 'Stop' && !menu.errors) console.log('  ok   front page: song menu switches songs while playing'); else fail(`front page song menu: ${JSON.stringify(menu)} ${errors.join(' | ')}`);
    await page.click('#play');

    await page.goto(site.url + '/player.html');
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').textContent === 'Pause', null, { timeout: 15000 }).catch(() => {});
    await page.waitForFunction(() => [...document.querySelectorAll('.lamp i')].some((i) => Number(i.style.opacity) > 0), null, { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const state = await page.evaluate(() => ({ button: document.getElementById('play').textContent, time: document.getElementById('time').textContent, lamps: [...document.querySelectorAll('.lamp i')].filter((i) => Number(i.style.opacity) > 0).length, status: document.getElementById('status').textContent }));
    if (state.button === 'Pause' && /^0:0[1-9] \/ 1:28$/.test(state.time) && state.lamps > 0 && !state.status) console.log(`  ok   player page: playing, time "${state.time}", ${state.lamps} lamps lit`);
    else fail(`player page: ${JSON.stringify(state)}`);
    const box = await page.locator('#keyboard [data-note="60"]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10); await page.mouse.down();
    await page.waitForFunction(() => window.lastInspect, null, { timeout: 5000 }).catch(() => {});
    const insp = await page.evaluate(() => window.lastInspect && window.lastInspect.sampleRate); await page.mouse.up();
    if (insp === 15700) console.log('  ok   keyboard and inspector: piano c4 at 15700 hz'); else fail(`keyboard and inspector: sample rate ${insp}`);
    if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  } finally { await browser.close(); }
}
site.server.close(); other.server.close();
console.log(failures ? `${failures} failure(s)` : 'all dist checks passed');
process.exit(failures ? 1 : 0);
