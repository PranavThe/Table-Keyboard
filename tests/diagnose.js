/* Where do the errors come from? Matches every detected press to the keystroke the virtual typist made.
 *   node tests/diagnose.js [--mic] [--noise 2.5] [--fps 60]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const TK = require('../src/core.js');
const { simulate, run, TEXTS } = require('./sim.js');

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? +process.argv[i + 1] : def; };
const useMic = process.argv.includes('--mic');
const decoder = new TK.Decoder(fs.readFileSync(path.join(__dirname, '../src/words.txt'), 'utf8'));

const tot = { events: 0, found: 0, extra: 0, finger: 0, key: 0, extraKinds: {}, missKinds: {}, keyErr: {} };
let lagSum = 0;
for (let i = 0; i < TEXTS.length; i++) {
  const sim = simulate(TEXTS[i], { seed: 7 + i * 13, noise: arg('--noise', 1.2), fps: arg('--fps', 30) });
  const out = run(sim, { useMic }, decoder);
  const taps = out.taps.slice();
  const used = new Set();
  for (const e of sim.events) {
    tot.events++;
    let best = null;
    for (const tp of taps) {
      if (used.has(tp)) continue;
      const dt = tp.t - e.t;
      if (dt < -60 || dt > 140) continue;
      if (!best || Math.abs(dt - 30) < Math.abs(best.t - e.t - 30)) best = tp;
    }
    if (!best) { tot.missKinds[TK.FINGERS[e.c % 5]] = (tot.missKinds[TK.FINGERS[e.c % 5]] || 0) + 1; continue; }
    used.add(best);
    tot.found++;
    lagSum += best.t - e.t;
    if (best.code === e.c) tot.finger++;
    const want = e.ch === ' ' ? 'space' : e.ch;
    const got = TK.LAYOUT.keys[best.best].id;
    if (got === want) tot.key++; else if (best.code === e.c) { const k = `${want}->${got}`; tot.keyErr[k] = (tot.keyErr[k] || 0) + 1; }
  }
  for (const tp of taps) {
    if (used.has(tp)) continue;
    tot.extra++;
    // why: a finger returning home after a reach, or a neighbour moving along?
    const near = sim.events.filter(e => Math.abs(e.t - tp.t) < 400);
    const sameFinger = near.find(e => e.c === tp.code);
    const kind = sameFinger ? (tp.t > sameFinger.t ? 'same finger after its press' : 'same finger before its press') : near.some(e => Math.abs(e.t - tp.t) < 120) ? 'other finger at the same time' : 'no keystroke nearby';
    tot.extraKinds[kind] = (tot.extraKinds[kind] || 0) + 1;
  }
}
const pct = (a, b) => (100 * a / b).toFixed(1) + '%';
console.log(`mode: ${useMic ? 'camera + mic' : 'camera only'}`);
console.log(`keystrokes ${tot.events}, detected ${pct(tot.found, tot.events)}, extra presses ${tot.extra} (${pct(tot.extra, tot.events)})`);
console.log(`right finger ${pct(tot.finger, tot.found)}, right key ${pct(tot.key, tot.found)}, average delay ${(lagSum / tot.found).toFixed(0)} ms`);
console.log('missed by finger:', tot.missKinds);
console.log('extra presses:', tot.extraKinds);
console.log('wrong key with right finger:', Object.entries(tot.keyErr).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${k}:${v}`).join(' '));
