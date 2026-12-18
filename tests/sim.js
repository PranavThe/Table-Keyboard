/* Synthetic typist: a virtual camera propped in front of two virtual hands that type a text.
 * Feeds fake hand landmarks (and optional microphone clicks) through the real engine and
 * reports how much of the text comes out right.
 *
 *   node tests/sim.js            run the standard scenarios
 *   node tests/sim.js --verbose  also print the typed text
 */
'use strict';
const fs = require('fs');
const path = require('path');
const TK = require('../src/core.js');

const WORDS = fs.readFileSync(path.join(__dirname, '../src/words.txt'), 'utf8');

/* ---------- tiny vector helpers (world: x = typist's right, y = toward typist, z = up, mm) */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => mul(a, 1 / Math.hypot(...a));
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));

function rng(seed) { // mulberry32
  let s = seed >>> 0;
  const r = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.gauss = () => { const u = Math.max(1e-9, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return r;
}

function makeCamera({ pos = [135, -170, 150], target = [135, 75, 0], W = 1280, H = 720, hfov = 68 } = {}) {
  const f = norm(sub(target, pos));
  const down = [0, 0, -1];
  const d = norm(sub(down, mul(f, dot(down, f))));
  let r = norm(cross(d, f));
  if (r[0] > 0) r = mul(r, -1); // facing the typist: their left hand shows on the right of the picture
  const fpx = (W / 2) / Math.tan((hfov / 2) * Math.PI / 180);
  return P => { const v = sub(P, pos); const zc = dot(v, f); return [W / 2 + fpx * dot(v, r) / zc, H / 2 + fpx * dot(v, d) / zc]; };
}

const U = TK.U_MM;
const keyMM = id => { const k = TK.key(id); return [k.cx * U, k.cy * U]; };

/* ---------- finger trajectories */
const REST_Z = 6, LIFT_Z = 19, THUMB_Z = 13;
const FINGER_FOR = {};
for (const k of TK.LAYOUT.keys) if (k.out) FINGER_FOR[k.out] = k.owners;

function restPos(c, thumbs) {
  if (TK.fingerOf(c) === 0) return [...thumbs[TK.handOf(c)], THUMB_Z];
  return [...keyMM(TK.HOME[c]), REST_Z];
}

class Finger {
  constructor(c, rest) { this.c = c; this.kf = [[-1e9, ...rest], [1e9, ...rest]]; this.rest = rest; }
  at(t) {
    const kf = this.kf;
    let i = 1;
    while (i < kf.length - 1 && kf[i][0] < t) i++;
    const a = kf[i - 1], b = kf[i];
    const u = b[0] === a[0] ? 1 : Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    const e = u * u * (3 - 2 * u); // smoothstep
    return [a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e, a[3] + (b[3] - a[3]) * e];
  }
  stroke(tc, target, R) {
    const start = this.at(tc - 170);
    this.kf = this.kf.filter(k => k[0] < tc - 170);
    const lift = this.c % 5 === 0 ? LIFT_Z - 3 : LIFT_Z + R.gauss() * 2;
    const back = this.rest;
    this.kf.push([tc - 170, ...start], [tc - 65, target[0], target[1] + 4, lift], [tc, target[0], target[1], REST_Z],
      [tc + 45, target[0], target[1], REST_Z], [tc + 120, target[0], target[1] + 2, (REST_Z + lift) / 2],
      [tc + 300, ...back], [1e9, ...back]);
  }
}

function handLandmarks(h, tips, base) {
  // tips: 5 world points (thumb..pinky); base: [x, y] of the hand
  const side = h === 0 ? 1 : -1; // direction toward the middle of the keyboard
  const wrist = [base[0], base[1] + 80, 24];
  const mcpX = [0, 30, 10, -10, -30].map(dx => base[0] + side * dx);
  const lm = new Array(21);
  lm[0] = wrist;
  const cmc = [base[0] + side * 28, base[1] + 55, 22];
  lm[1] = cmc;
  lm[2] = add(lerp(cmc, tips[0], 0.4), [0, 0, 10]);
  lm[3] = add(lerp(cmc, tips[0], 0.72), [0, 0, 6]);
  lm[4] = tips[0];
  for (let f = 1; f < 5; f++) {
    const mcp = [mcpX[f], base[1] + (f === 4 ? 4 : 0), 32];
    const tip = tips[f];
    lm[f * 4 + 1] = mcp;
    lm[f * 4 + 2] = add(lerp(mcp, tip, 0.45), [0, 0, 16]);
    lm[f * 4 + 3] = add(lerp(mcp, tip, 0.76), [0, 0, 9]);
    lm[f * 4 + 4] = tip;
  }
  return lm;
}

/* ---------- a session: calibrate, then type */
function simulate(text, opts = {}) {
  const R = rng(opts.seed || 1);
  const cam = makeCamera(opts.camera);
  const fps = opts.fps || 30;
  const noisePx = opts.noise ?? 1.2;
  const thumbs = [[keyMM('c')[0] + 10, keyMM('space')[1]], [keyMM('m')[0] - 8, keyMM('space')[1]]];
  const fingers = Array.from({ length: 10 }, (_, c) => new Finger(c, restPos(c, thumbs)));
  const homeBase = [0, 1].map(h => {
    const ids = [1, 2, 3, 4].map(f => TK.HOME[TK.code(h, f)]);
    return [ids.reduce((a, id) => a + keyMM(id)[0], 0) / 4, keyMM('f')[1] + 62];
  });
  const shifts = [[], []]; // hand shifts while reaching: [t0, t1, dx, dy]
  const bias = Array.from({ length: 10 }, () => [R.gauss() * 0.12 * U, R.gauss() * 0.12 * U]); // each finger's habit
  const aim = opts.aim ?? 0.17;
  const drift = opts.drift || [0, 0]; // mm per second the hands slowly wander
  const events = [];

  // 1. calibration poses
  let t = 0;
  const cal = [];
  for (const step of TK.CAL_STEPS) {
    t += 600;
    for (const [c, id] of Object.entries(step.keys)) {
      const p = keyMM(id);
      const tgt = [p[0] + R.gauss() * 0.12 * U, p[1] + R.gauss() * 0.12 * U];
      const f = fingers[+c];
      const start = f.at(t - 400);
      f.kf = f.kf.filter(k => k[0] < t - 400);
      f.kf.push([t - 400, ...start], [t, tgt[0], tgt[1], REST_Z], [t + 1400, tgt[0], tgt[1], REST_Z], [t + 1800, ...f.rest], [1e9, ...f.rest]);
      const h = TK.handOf(+c);
      const home = keyMM(TK.HOME[+c]);
      if (+c % 5 === 1) shifts[h].push([t - 400, t + 1800, 0.4 * (tgt[0] - home[0]), 0.4 * (tgt[1] - home[1])]);
    }
    t += 1800;
    cal.push(t);
  }
  const typingStart = t + 500;

  // 2. keystrokes
  t = typingStart;
  let lastThumb = 1;
  for (const ch of text) {
    t += Math.max(110, Math.min(420, (opts.iki || 210) + R.gauss() * 55));
    let owners = FINGER_FOR[ch];
    if (!owners) continue;
    let c = owners[0];
    if (ch === ' ') { lastThumb = R() < 0.8 ? 1 : 0; c = TK.code(lastThumb, 0); }
    const k = TK.key(ch === ' ' ? 'space' : ch === '\n' ? 'return' : ch);
    let tgt;
    if (ch === ' ') tgt = [thumbs[TK.handOf(c)][0] + R.gauss() * 4, k.cy * U + R.gauss() * 3];
    else tgt = [k.cx * U + bias[c][0] + R.gauss() * aim * U, k.cy * U + bias[c][1] + R.gauss() * aim * U];
    fingers[c].stroke(t, tgt, R);
    if (TK.fingerOf(c) !== 0) {
      const home = keyMM(TK.HOME[c]);
      shifts[TK.handOf(c)].push([t - 170, t + 300, 0.3 * (tgt[0] - home[0]), 0.3 * (tgt[1] - home[1])]);
    }
    events.push({ t, ch, c });
  }
  const end = t + 800;

  // 3. render frames
  const frames = [];
  const onsets = [];
  const smooth = [null, null];
  for (let ft = 0; ft < end; ft += 1000 / fps + (R() - 0.5) * 3) {
    const out = [null, null];
    for (let h = 0; h < 2; h++) {
      let base = homeBase[h].slice();
      for (const [a, b, dx, dy] of shifts[h]) {
        if (ft < a || ft > b) continue;
        const u = Math.sin(Math.PI * (ft - a) / (b - a));
        base[0] += dx * u; base[1] += dy * u;
      }
      if (ft > typingStart) { base[0] += drift[0] * (ft - typingStart) / 1000; base[1] += drift[1] * (ft - typingStart) / 1000; }
      const tips = [];
      for (let f = 0; f < 5; f++) {
        const p = fingers[TK.code(h, f)].at(ft);
        if (ft > typingStart) { p[0] += drift[0] * (ft - typingStart) / 1000; p[1] += drift[1] * (ft - typingStart) / 1000; }
        tips.push(p);
      }
      // Fingers next to a pressing finger move along a little (sympathetic motion).
      const z0 = tips.map(p => p[2]);
      for (let f = 1; f < 5; f++) {
        for (const nb of [f - 1, f + 1]) {
          if (nb < 1 || nb > 4) continue;
          const dz = z0[nb] - REST_Z;
          if (dz > 2) tips[f][2] += (opts.sympathy ?? 0.3) * dz;
        }
      }
      const world = handLandmarks(h, tips, base);
      const img = world.map(P => { const q = cam(P); return [q[0] + R.gauss() * noisePx, q[1] + R.gauss() * noisePx, 0]; });
      if (smooth[h]) for (let i = 0; i < 21; i++) for (let j = 0; j < 2; j++) img[i][j] = smooth[h][i][j] + 0.8 * (img[i][j] - smooth[h][i][j]);
      smooth[h] = img;
      out[h] = img;
    }
    frames.push([ft, out[0], out[1]]);
  }
  for (const e of events) {
    if (R() < (opts.micMiss ?? 0.06)) continue;
    onsets.push(e.t + 6 + R.gauss() * 3);
  }
  for (let k = 0; k < end / 2500; k++) onsets.push(typingStart + R() * (end - typingStart)); // background noise
  onsets.sort((a, b) => a - b);
  return { frames, onsets, events, typingStart, calEnd: cal[cal.length - 1], fps };
}

/* ---------- run a session through the engine */
function run(sim, { useMic = false, autocorrect = true, tapSens = 1, log = false } = {}, decoder) {
  const calib = new TK.Calibrator();
  let calibration = null;
  const eng = new TK.Engine({ useMic, tapSens });
  const box = new TK.TextBox(decoder);
  box.autocorrect = autocorrect;
  const taps = [], episodes = [];
  eng.on('tap', tp => { taps.push(tp); box.tap(tp); });
  eng.on('episode', ep => episodes.push(ep));
  box.onAlign = pairs => eng.adapt(pairs);
  const state = {};
  let oi = 0;
  for (const [t, L, R] of sim.frames) {
    const hands = TK.assignHands([{ lm: L, score: 1 }, { lm: R, score: 1 }].sort(() => 0.5 - (t % 7) / 7), state, true, t);
    const H = { L: hands.L && hands.L.lm, R: hands.R && hands.R.lm };
    if (!calibration) {
      calib.update(t, H);
      if (calib.done) {
        calibration = calib.result(1280, 720);
        if (!calibration) throw new Error('calibration failed');
        eng.setCalibration(calibration);
        state.midX = calibration.midX;
      }
      continue;
    }
    while (oi < sim.onsets.length && sim.onsets[oi] <= t) { if (useMic) eng.onset(sim.onsets[oi]); oi++; }
    eng.frame(t, H);
  }
  const last = sim.frames[sim.frames.length - 1][0];
  for (let k = 1; k < 20; k++) eng.frame(last + k * 33, { L: null, R: null });
  if (box.word.length) box.commit('');
  return { text: box.text, calibration, taps, episodes, engine: eng };
}

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
function wordAccuracy(truth, got) {
  const tw = truth.toLowerCase().split(/\s+/).filter(Boolean);
  const gw = got.toLowerCase().split(/\s+/).filter(Boolean);
  // align words with edit distance on word level
  const n = tw.length, m = gw.length;
  const d = Array.from({ length: n + 1 }, (_, i) => [i]);
  for (let j = 1; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (tw[i - 1] === gw[j - 1] ? 0 : 1));
  return 1 - d[n][m] / n;
}

const TEXTS = [
  'the quick brown fox jumps over the lazy dog and then it goes back home to sleep for the night',
  'i think we should meet tomorrow after class to work on the project and finish the slides before friday',
  'please send me the notes from today because i could not make it to the lecture this morning',
  'my favorite thing about this keyboard is that it works on any table without any special hardware at all',
];

function main() {
  const verbose = process.argv.includes('--verbose');
  const decoder = new TK.Decoder(WORDS);
  const scenarios = [
    { name: 'camera only', run: { useMic: false } },
    { name: 'camera + microphone', run: { useMic: true } },
    { name: 'camera only, no autocorrect', run: { useMic: false, autocorrect: false } },
    { name: 'camera + mic, no autocorrect', run: { useMic: true, autocorrect: false } },
    { name: 'camera only, noisy tracking', sim: { noise: 2.5 }, run: { useMic: false } },
    { name: 'camera + mic, noisy tracking', sim: { noise: 2.5 }, run: { useMic: true } },
    { name: 'camera + mic, hands drifting', sim: { drift: [1.2, 0.8] }, run: { useMic: true } },
    { name: 'camera + mic, 60 fps', sim: { fps: 60 }, run: { useMic: true } },
  ];
  const results = [];
  for (const sc of scenarios) {
    let wa = 0, cer = 0, rms = 0;
    for (let i = 0; i < TEXTS.length; i++) {
      const sim = simulate(TEXTS[i], { seed: 7 + i * 13, ...(sc.sim || {}) });
      const out = run(sim, sc.run, decoder);
      const got = out.text.trim();
      wa += wordAccuracy(TEXTS[i], got);
      cer += levenshtein(TEXTS[i].toLowerCase(), got.toLowerCase()) / TEXTS[i].length;
      rms += out.calibration.rms;
      if (verbose) console.log(`  [${sc.name}] ${got}`);
    }
    const r = { scenario: sc.name, words: (100 * wa / TEXTS.length).toFixed(1) + '%', charErrors: (100 * cer / TEXTS.length).toFixed(1) + '%', calRms: (rms / TEXTS.length).toFixed(2) + 'u' };
    results.push(r);
    console.log(`${r.scenario.padEnd(32)} words right ${r.words.padStart(6)}   character errors ${r.charErrors.padStart(6)}   calibration error ${r.calRms}`);
  }
  return results;
}

module.exports = { simulate, run, wordAccuracy, levenshtein, TEXTS };
if (require.main === module) main();
