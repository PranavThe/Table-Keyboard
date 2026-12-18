/* End-to-end check in a real browser (Chromium through Playwright):
 *  1. the page loads with no errors and the hand tracker downloads and runs on a fake camera,
 *  2. the simulated typist from sim.js is fed through the real page: calibration, then typing.
 *
 *   node tests/browser.js [path/to/fake-camera.y4m] [--shots folder]
 * A .y4m showing hands makes step 1 also check that hands are found.
 */
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = require('playwright');
const { simulate, TEXTS, wordAccuracy } = require('./sim.js');

const root = path.join(__dirname, '..');
const y4m = process.argv.slice(2).find(a => a.endsWith('.y4m'));
const shotsArg = process.argv.indexOf('--shots');
const shots = shotsArg > 0 ? process.argv[shotsArg + 1] : null;

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
  if (y4m) args.push(`--use-file-for-fake-video-capture=${y4m}`);
  const browser = await chromium.launch({ args });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  let failed = false;
  const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed = true; };

  await page.goto(url);
  await page.waitForFunction(() => window.__tk && window.TK);
  if (shots) await page.screenshot({ path: path.join(shots, '1-start.png') });
  await page.uncheck('#chkMicStart');
  await page.click('#bStart');
  const t0 = Date.now();
  try {
    await page.waitForFunction(() => window.__tk.landmarker, null, { timeout: 120000 });
    check(true, `hand tracker loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s on ${await page.evaluate(() => window.__tk.landmarker.delegate)}`);
  } catch {
    check(false, 'hand tracker did not load: ' + await page.textContent('#status'));
  }
  await page.waitForTimeout(3000);
  const seen = await page.evaluate(() => ({ L: !!window.__tk.hands.L, R: !!window.__tk.hands.R, cal: window.__tk.calibrating }));
  if (y4m) check(seen.L && seen.R, `hands found in the fake camera picture: left ${seen.L}, right ${seen.R}`);
  check(seen.cal, 'calibration starts by itself');
  if (shots) await page.screenshot({ path: path.join(shots, '2-camera.png') });

  // Feed the virtual typist through the page.
  await page.evaluate(() => { window.__tk.stop(); window.__tk.box.clear(); window.__tk.engine.resetState(); window.__tk.startCalibration(); });
  let totalAcc = 0;
  for (let i = 0; i < 2; i++) {
    const text = TEXTS[i];
    const sim = simulate(text, { seed: 7 + i * 13 });
    if (i > 0) await page.evaluate(() => { window.__tk.box.clear(); window.__tk.engine.resetState(); window.__tk.startCalibration(); });
    const frames = sim.frames.map(([t, L, R]) => [t, L, R]);
    const chunk = 120;
    let shotDone = false;
    for (let k = 0; k < frames.length; k += chunk) {
      await page.evaluate(fs => {
        for (const [t, L, R] of fs) window.__tk.processHands(t, [L, R].filter(Boolean).map(lm => ({ lm, score: 1 })));
      }, frames.slice(k, k + chunk));
      if (shots && !shotDone && i === 0 && frames[Math.min(frames.length - 1, k + chunk)][0] > sim.typingStart + 6000) {
        await page.evaluate(() => window.__tk.draw(true));
        await page.screenshot({ path: path.join(shots, '3-typing.png') });
        shotDone = true;
      }
    }
    const last = frames[frames.length - 1][0];
    const got = await page.evaluate(last => {
      for (let k = 1; k < 20; k++) window.__tk.processHands(last + k * 33, []);
      const b = window.__tk.box;
      if (b.word.length) b.commit('');
      return { text: b.text.trim(), cal: window.__tk.engine.cal && window.__tk.engine.cal.rms };
    }, last);
    const acc = wordAccuracy(text, got.text);
    totalAcc += acc;
    console.log(`     typed: "${got.text}"`);
    check(got.cal !== null && got.cal < 0.4, `calibration in the page (error ${got.cal && got.cal.toFixed(2)} keys)`);
    check(acc > 0.6, `words right ${(acc * 100).toFixed(0)}%`);
  }
  if (shots) {
    await page.click('#bSet');
    await page.check('#chkDebug');
    await page.click('#bSetClose');
    await page.evaluate(() => window.__tk.draw(true));
    await page.screenshot({ path: path.join(shots, '4-debug.png') });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(200);
    await page.evaluate(() => window.__tk.draw(true));
    await page.screenshot({ path: path.join(shots, '5-phone-landscape.png') });
  }
  check(errors.length === 0, `no errors in the page${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
