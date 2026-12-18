/* Replay a recording saved from the app (Settings, "Save the last 2 minutes of hand data")
 * through the engine, optionally with different settings, to tune it on real hands.
 *
 *   node tests/replay.js recording.json [--mic | --no-mic] [--sens 1.3] [--no-autocorrect]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const TK = require('../src/core.js');

const file = process.argv[2];
if (!file) { console.error('usage: node tests/replay.js recording.json [--mic|--no-mic] [--sens N] [--no-autocorrect]'); process.exit(1); }
const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
const has = f => process.argv.includes(f);
const val = (f, d) => { const i = process.argv.indexOf(f); return i > 0 ? +process.argv[i + 1] : d; };

const opts = {};
if (has('--mic')) opts.useMic = true;
if (has('--no-mic')) opts.useMic = false;
if (has('--sens')) opts.tapSens = val('--sens', 1);
if (has('--no-autocorrect')) opts.autocorrect = false;

const decoder = new TK.Decoder(fs.readFileSync(path.join(__dirname, '../src/words.txt'), 'utf8'));
const out = TK.replay(rec, decoder, opts);

const f = rec.frames;
const dur = f.length ? (f[f.length - 1][0] - f[0][0]) / 1000 : 0;
const both = f.filter(x => x[1] && x[2]).length;
console.log(`recording: ${dur.toFixed(1)} s, ${f.length} frames (${(f.length / Math.max(dur, 1e-3)).toFixed(1)} per second), both hands visible ${(100 * both / Math.max(1, f.length)).toFixed(0)}% of frames, ${rec.onsets.length} microphone clicks`);
console.log(`camera ${rec.video.width}x${rec.video.height}, tracker on ${rec.video.delegate}, calibration error ${rec.calibration ? rec.calibration.rms.toFixed(2) : '-'} keys`);
console.log(`settings: microphone ${out.engine.opts.useMic ? 'on' : 'off'}, press sensitivity ${out.engine.opts.tapSens}`);
console.log(`\ntyped in the app:  ${JSON.stringify(rec.text)}`);
console.log(`typed on replay:   ${JSON.stringify(out.text)}`);

const eps = [];
const eng2 = new TK.Engine({ ...rec.settings, ...opts });
eng2.setCalibration(rec.calibration);
eng2.on('episode', e => eps.push(e));
const toLm = a => (a ? Array.from({ length: 21 }, (_, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]) : null);
for (const [t, L, R] of f) eng2.frame(t, { L: toLm(L), R: toLm(R) });
console.log('\nstrokes per finger (size A in hand sizes, peak speed v in hand sizes per second):');
const q = (arr, k) => { const v = arr.slice().sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(k * v.length))].toFixed(2) : '-'; };
for (let c = 0; c < 10; c++) {
  const e = eps.filter(x => x.code === c);
  const taps = (rec.taps || []).filter(x => x.code === c).length;
  console.log(`  ${(c < 5 ? 'left ' : 'right ') + TK.FINGERS[c % 5]}`.padEnd(15) + `${String(e.length).padStart(4)} strokes, ${String(taps).padStart(3)} presses in the app   A median ${q(e.map(x => x.A), 0.5)} p90 ${q(e.map(x => x.A), 0.9)}   v median ${q(e.map(x => x.vpk), 0.5)} p90 ${q(e.map(x => x.vpk), 0.9)}`);
}
