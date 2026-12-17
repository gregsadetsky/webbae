// chrome's back/forward cache: a page restored from it must still play in real time.
// playwright's own chromium never uses that cache, so this needs the installed google chrome
// and is skipped without it. usage: node test/restore.mjs   (builds are read from dist/)
import playwright from 'playwright';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './lib/server.mjs';

let failed = 0;
const expect = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

let browser;
try {
  browser = await playwright.chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'], ignoreDefaultArgs: ['--disable-back-forward-cache'] });
} catch (e) {
  console.log(`skipped: google chrome is not installed (${String(e.message).split('\n')[0]})`);
  process.exit(0);
}
// the cache refuses pages sent with no-store, so serve them the way the site does
const { server, url } = await startServer(0, join(dirname(dirname(fileURLToPath(import.meta.url))), 'dist'), 'public, max-age=300');

// how fast the audio clock runs against the wall clock: 1 is real time. a busy machine can make one
// reading low, so this takes the best of three; the fault this test is about reads 0.54 every time.
const clockSpeed = async (page, getContext) => {
  let best = 0, state = '';
  for (let i = 0; i < 3 && !(best > 0.97); i++) {
    const r = await page.evaluate(async (get) => {
      const c = (0, eval)(get); const a = c.currentTime, t = performance.now();
      await new Promise((r) => setTimeout(r, 1500));
      return { v: (c.currentTime - a) / ((performance.now() - t) / 1000), state: c.state };
    }, getContext);
    best = Math.max(best, r.v); state = r.state;
  }
  lastState = state;
  return best;
};
let lastState = '';
const realTime = (v) => v > 0.97 && v < 1.03;

async function leaveAndReturn(page, leave) {
  await page.evaluate(() => { window.beforeLeaving = true; });
  await leave();
  await page.waitForTimeout(1000);
  let restored = false;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  cdp.on('Page.frameNavigated', (e) => { if (e.type === 'BackForwardCacheRestore') restored = true; });
  await page.goBack({ waitUntil: 'commit' });
  await page.waitForTimeout(1500);
  return restored;
}

{ // player page: play a key, follow the title link, come back, play again
  const page = await (await browser.newContext()).newPage();
  await page.goto(url + '/player.html'); await page.waitForFunction(() => window.player);
  await page.keyboard.press('a'); await page.waitForTimeout(500);
  expect('player: real time before leaving', realTime(await clockSpeed(page, 'window.player.context')));
  const restored = await leaveAndReturn(page, () => page.click('h1 a'));
  expect('player: chrome restored the page from its cache (the case under test)', restored);
  await page.waitForFunction(() => window.player);
  expect('player: the restored page started fresh', await page.evaluate(() => !window.beforeLeaving));
  await page.keyboard.press('a'); await page.waitForTimeout(500);
  const v = await clockSpeed(page, 'window.player.context');
  expect('player: real time after coming back', realTime(v), `clock speed ${v.toFixed(3)}, context ${lastState}`);
  await page.context().close();
}

{ // front page: play, go to the player, come back, play again
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => { const C = AudioContext; window.AudioContext = class extends C { constructor(...a) { super(...a); window.lastContext = this; } }; });
  await page.goto(url + '/');
  await page.click('#play'); await page.waitForFunction(() => document.getElementById('play').textContent === 'Stop');
  await page.waitForTimeout(500);
  const before = await clockSpeed(page, 'window.lastContext');
  expect('front page: real time before leaving', realTime(before), `clock speed ${before.toFixed(3)}, context ${lastState}`);
  const restored = await leaveAndReturn(page, () => page.click('a[href$="player.html"]'));
  expect('front page: chrome restored the page from its cache (the case under test)', restored);
  expect('front page: the restored page started fresh', await page.evaluate(() => !window.beforeLeaving));
  await page.click('#play'); await page.waitForFunction(() => document.getElementById('play').textContent === 'Stop');
  await page.waitForTimeout(500);
  const v = await clockSpeed(page, 'window.lastContext');
  expect('front page: real time after coming back', realTime(v), `clock speed ${v.toFixed(3)}, context ${lastState}`);
  await page.context().close();
}

await browser.close(); server.close();
console.log(failed ? `${failed} restore checks FAILED` : 'all restore checks passed');
process.exit(failed ? 1 : 0);
