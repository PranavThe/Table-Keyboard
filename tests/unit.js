/* Quick checks of the parts that do not need a camera.   node tests/unit.js */
'use strict';
const fs = require('fs');
const path = require('path');
const TK = require('../src/core.js');
const { simulate, run, wordAccuracy, TEXTS } = require('./sim.js');

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const decoder = new TK.Decoder(fs.readFileSync(path.join(__dirname, '../src/words.txt'), 'utf8'));

// Layout: 14.5 keys wide on every full row, as on a MacBook Pro 14.
for (let y = 0; y <= 4; y++) {
  const w = TK.LAYOUT.keys.filter(k => k.y === y).reduce((a, k) => a + k.w, 0);
  check(Math.abs(w - 14.5) < 1e-9, `row ${y} is 14.5 keys wide`);
}
check(TK.LAYOUT.keys.every(k => k.owners.length > 0), 'every key belongs to a finger');

// Homography: recover a known perspective mapping.
{
  const H = [1.3, 0.2, 40, -0.1, 0.9, 80, 0.0004, 0.0007, 1];
  const src = [], dst = [];
  for (let i = 0; i < 12; i++) { const p = [100 + 70 * (i % 4), 200 + 60 * Math.floor(i / 4)]; src.push(p); dst.push(TK.applyH(H, p[0], p[1])); }
  const G = TK.fitHomography(src, dst);
  const err = Math.max(...src.map((p, i) => { const q = TK.applyH(G, p[0], p[1]); return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]); }));
  check(err < 1e-6, `homography recovered (max error ${err.toExponential(1)})`);
}

// Autocorrect on clean presses that hit the wrong keys.
{
  const eng = new TK.Engine({});
  eng.setCalibration({ H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
  const tapAt = id => { const k = TK.key(id); return eng.keyFor({ tip: [k.cx + 0.15, k.cy - 0.1], code: k.owner, t: 0 }); };
  const box = new TK.TextBox(decoder);
  const fix = (typed, want) => {
    box.clear();
    for (const ch of typed) box.tap(tapAt(ch === ' ' ? 'space' : ch));
    box.commit(' ');
    check(box.text.trim().toLowerCase() === want, `"${typed}" becomes "${want}" (got "${box.text.trim()}")`);
  };
  fix('teh', 'the');
  fix('keybaord', 'keyboard');
  fix('helloworld', 'hello world');
  fix('quikc', 'quick');
  fix('pranav', 'pranav');
  fix('2026', '2026');
  box.clear();
  for (const ch of 'i am here. ok') box.tap(tapAt(ch === ' ' ? 'space' : ch));
  box.commit(' ');
  check(box.text === 'I am here. Ok ', `capitals after a full stop and for "I" (got "${box.text}")`);
  box.backspace();
  check(box.text === 'I am here. ' && box.word.length === 2, 'Delete right after a word reopens it');
}

// Microphone: find clicks in noise.
{
  const sr = 48000, n = sr * 2, buf = new Float32Array(n);
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < n; i++) buf[i] = rnd() * 0.004;
  const clicks = [0.3, 0.55, 0.9, 1.4, 1.7];
  for (const c of clicks) { const s = Math.round(c * sr); for (let i = 0; i < 400; i++) buf[s + i] += Math.exp(-i / 60) * Math.sin(i * 0.9) * 0.15; }
  const det = new TK.OnsetDetector();
  const found = [];
  for (let s = 0; s < n; s += 1024) found.push(...det.process(buf.subarray(s, s + 1024), sr, ((s + 1024) / sr) * 1000).map(o => o.t));
  const hits = clicks.filter(c => found.some(t => Math.abs(t - c * 1000) < 15)).length;
  check(hits === clicks.length && found.length === clicks.length, `microphone found ${hits} of ${clicks.length} clicks with ${found.length - hits} false alarms`);
}

// A recording saved by the app replays to the same kind of result.
{
  const sim = simulate(TEXTS[2], { seed: 33 });
  const live = run(sim, { useMic: true }, decoder);
  const flat = lm => (lm ? lm.flatMap(p => [p[0], p[1], 0]) : null);
  const rec = {
    version: 1, video: { width: 1280, height: 720 }, settings: { useMic: true, tapSens: 1, strict: 0.5, follow: true, autocorrect: true },
    calibration: live.calibration, frames: sim.frames.filter(f => f[0] >= sim.calEnd + 100).map(([t, L, R]) => [t, flat(L), flat(R)]),
    onsets: sim.onsets, taps: [], text: live.text,
  };
  const again = TK.replay(JSON.parse(JSON.stringify(rec)), decoder);
  const acc = wordAccuracy(TEXTS[2], again.text);
  check(acc > 0.75, `replaying a recording types ${(acc * 100).toFixed(0)}% of words right`);
  fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'out', 'sample-recording.json'), JSON.stringify(rec));
}

if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
