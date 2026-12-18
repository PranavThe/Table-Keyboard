/* Table Keyboard core: everything that does not touch the camera, microphone or screen.
 *
 * Coordinates
 *  - Image: pixels of the camera frame, x to the right, y down (as the camera sees it, not mirrored).
 *  - Keyboard: key units ("u"). 1u is the pitch of a letter key on a MacBook Pro 14 (about 18.6 mm).
 *    x grows to the typist's right, y grows toward the typist. The function row starts at y = 0.
 *
 * Fingers are numbered hand * 5 + finger, with hand 0 = left, 1 = right and
 * finger 0 thumb, 1 index, 2 middle, 3 ring, 4 pinky.
 */
(function (root) {
  'use strict';
  const TK = {};

  /* ------------------------------------------------------------------ layout */

  TK.U_MM = 18.6;
  TK.FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  TK.TIP = [4, 8, 12, 16, 20];
  TK.HAND_EDGES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
  const code = (hand, finger) => hand * 5 + finger;
  TK.code = code;
  TK.handOf = c => (c / 5) | 0;
  TK.fingerOf = c => c % 5;

  function buildLayout() {
    const keys = [];
    const sp = (id, label, w, out = null) => ({ id, label, w, out });
    const row = (y, specs) => {
      let x = 0;
      for (const s of specs) {
        const k = typeof s === 'string' ? { id: s, label: /[a-z]/.test(s) ? s.toUpperCase() : s, w: 1, out: s } : s;
        keys.push({ id: k.id, label: k.label, x, y, w: k.w, h: 1, out: k.out });
        x += k.w;
      }
    };
    row(0, [sp('esc', 'esc', 1.5), ...Array.from({ length: 12 }, (_, i) => sp('f' + (i + 1), 'F' + (i + 1), 1)), sp('touchid', '', 1)]);
    row(1, [...'`1234567890-='.split(''), sp('delete', 'delete', 1.5, '\b')]);
    row(2, [sp('tab', 'tab', 1.5), ...'qwertyuiop[]\\'.split('')]);
    row(3, [sp('caps', 'caps lock', 1.75), ...'asdfghjkl;\''.split(''), sp('return', 'return', 1.75, '\n')]);
    row(4, [sp('shiftL', 'shift', 2.25), ...'zxcvbnm,./'.split(''), sp('shiftR', 'shift', 2.25)]);
    row(5, [sp('fn', 'fn', 1), sp('ctrl', 'control', 1), sp('optL', 'option', 1), sp('cmdL', 'command', 1.25),
      sp('space', '', 5, ' '), sp('cmdR', 'command', 1.25), sp('optR', 'option', 1)]);
    const half = (id, label, x, y) => keys.push({ id, label, x, y, w: 1, h: 0.5, out: null });
    half('left', '\u25C0', 11.5, 5.5); half('up', '\u25B2', 12.5, 5); half('down', '\u25BC', 12.5, 5.5); half('right', '\u25B6', 13.5, 5.5);

    // Which finger normally presses each key when touch typing.
    const OWN = {
      4: 'esc f1 ` 1 tab q caps a shiftL z fn ctrl',
      3: 'f2 2 w s x optL',
      2: 'f3 3 e d c',
      1: 'f4 f5 4 5 r t f g v b',
      0: 'space cmdL',
      5: 'space cmdR',
      6: 'f6 f7 6 7 y u h j n m',
      7: 'f8 8 i k ,',
      8: 'f9 9 o l . optR',
      9: "f10 f11 f12 touchid 0 - = delete p [ ] \\ ; ' return / shiftR left up down right",
    };
    const index = new Map(keys.map((k, i) => [k.id, i]));
    keys.forEach(k => { k.owners = []; k.cx = k.x + k.w / 2; k.cy = k.y + k.h / 2; });
    for (const [c, list] of Object.entries(OWN)) {
      for (const id of list.split(' ')) {
        const k = keys[index.get(id)];
        if (!k) throw new Error('layout: unknown key ' + id);
        k.owners.push(+c);
      }
    }
    keys.forEach(k => { k.owner = k.owners[0]; });
    return { keys, index, width: 14.5, height: 6 };
  }
  TK.LAYOUT = buildLayout();
  TK.key = id => TK.LAYOUT.keys[TK.LAYOUT.index.get(id)];

  TK.CAL_STEPS = [
    { name: 'home', title: 'Home row', hint: 'Rest your fingers on the home row, like on a real keyboard.',
      keys: { 4: 'a', 3: 's', 2: 'd', 1: 'f', 6: 'j', 7: 'k', 8: 'l', 9: ';' } },
    { name: 'top', title: 'Top row', hint: 'Reach up and rest each finger on the key above it.',
      keys: { 4: 'q', 3: 'w', 2: 'e', 1: 'r', 6: 'u', 7: 'i', 8: 'o', 9: 'p' } },
    { name: 'bottom', title: 'Bottom row', hint: 'Now curl down and rest each finger on the key below home.',
      keys: { 4: 'z', 3: 'x', 2: 'c', 1: 'v', 6: 'm', 7: ',', 8: '.', 9: '/' } },
  ];
  TK.HOME = TK.CAL_STEPS[0].keys;

  /* ---------------------------------------------------------------- geometry */

  function solve(A, b) {
    const n = b.length;
    const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const k = M[r][c] / M[c][c];
        if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  const mul3 = (A, B) => {
    const C = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return C;
  };
  function inv3(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
      C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }
  function applyH(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }
  function normT(pts) {
    let mx = 0, my = 0;
    for (const [x, y] of pts) { mx += x; my += y; }
    mx /= pts.length; my /= pts.length;
    let d = 0;
    for (const [x, y] of pts) d += Math.hypot(x - mx, y - my);
    d /= pts.length;
    const s = d > 0 ? Math.SQRT2 / d : 1;
    return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  }
  /** Least-squares homography mapping src points to dst points (each [x, y]). */
  function fitHomography(src, dst) {
    if (src.length < 4) return null;
    const Ts = normT(src), Td = normT(dst);
    const ATA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const ATb = new Array(8).fill(0);
    for (let n = 0; n < src.length; n++) {
      const [x, y] = applyH(Ts, src[n][0], src[n][1]);
      const [u, v] = applyH(Td, dst[n][0], dst[n][1]);
      const rows = [[[x, y, 1, 0, 0, 0, -x * u, -y * u], u], [[0, 0, 0, x, y, 1, -x * v, -y * v], v]];
      for (const [r, rhs] of rows) {
        for (let i = 0; i < 8; i++) {
          ATb[i] += r[i] * rhs;
          for (let j = 0; j < 8; j++) ATA[i][j] += r[i] * r[j];
        }
      }
    }
    const h = solve(ATA, ATb);
    if (!h) return null;
    const TdI = inv3(Td);
    if (!TdI) return null;
    const H = mul3(TdI, mul3([...h, 1], Ts));
    return H.map(v => v / H[8]);
  }
  /** Homography that drops the worst points (mis-tracked fingers) until the fit is tight. */
  function fitRobust(src, dst, tol = 0.6) {
    let idx = src.map((_, i) => i);
    let H = null, res = [];
    for (let iter = 0; iter < 8; iter++) {
      H = fitHomography(idx.map(i => src[i]), idx.map(i => dst[i]));
      if (!H) return null;
      res = idx.map(i => { const p = applyH(H, src[i][0], src[i][1]); return Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1]); });
      let worst = 0;
      for (let k = 1; k < res.length; k++) if (res[k] > res[worst]) worst = k;
      if (res[worst] <= tol || idx.length <= 8) break;
      idx.splice(worst, 1);
    }
    const rms = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / res.length);
    return { H, rms, used: idx.length, total: src.length };
  }
  Object.assign(TK, { solve, mul3, inv3, applyH, fitHomography, fitRobust });

  /* -------------------------------------------------------------- hand logic */

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /** Size of the hand in pixels (knuckle span), and each fingertip's height below the knuckles. */
  function handFeatures(lm) {
    const scale = Math.max(8, dist(lm[5], lm[17]), 0.55 * dist(lm[0], lm[9]));
    const baseY = (lm[5][1] + lm[9][1] + lm[13][1] + lm[17][1]) / 4;
    const s = TK.TIP.map(i => (lm[i][1] - baseY) / scale);
    const cx = (lm[0][0] + lm[5][0] + lm[9][0] + lm[13][0] + lm[17][0]) / 5;
    const cy = (lm[0][1] + lm[5][1] + lm[9][1] + lm[13][1] + lm[17][1]) / 5;
    // > 0 when fingertips are lower in the picture than the wrist: the camera faces the typist.
    const facing = ((lm[8][1] + lm[12][1] + lm[16][1] + lm[20][1]) / 4 - lm[0][1]) / scale;
    return { scale, baseY, s, cx, cy, facing };
  }
  TK.handFeatures = handFeatures;

  /**
   * Decide which detected hand is the typist's left and which is the right.
   * dets: [{lm, score}] in image pixels. state keeps memory between frames.
   * leftOnImageRight: true when the camera faces the typist (the usual setup here).
   */
  function assignHands(dets, state, leftOnImageRight, t) {
    let ds = dets.filter(d => d && d.lm && d.lm.length >= 21).map(d => ({ ...d, f: handFeatures(d.lm) }));
    if (ds.length > 2) ds = ds.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 2);
    if (ds.length === 2 && dist([ds[0].f.cx, ds[0].f.cy], [ds[1].f.cx, ds[1].f.cy]) < 0.45 * Math.max(ds[0].f.scale, ds[1].f.scale)) {
      ds = [ds[0]]; // the same hand found twice
    }
    const out = { L: null, R: null };
    const leftIsBigX = leftOnImageRight;
    if (ds.length === 2) {
      ds.sort((a, b) => a.f.cx - b.f.cx);
      const [small, big] = ds;
      if (leftIsBigX) { out.L = big; out.R = small; } else { out.L = small; out.R = big; }
    } else if (ds.length === 1) {
      const d = ds[0];
      const recent = h => state[h] && t - state[h].t < 600;
      if (recent('L') || recent('R')) {
        const dl = recent('L') ? dist([d.f.cx, d.f.cy], state.L.c) : Infinity;
        const dr = recent('R') ? dist([d.f.cx, d.f.cy], state.R.c) : Infinity;
        if (dl <= dr) out.L = d; else out.R = d;
      } else {
        const mid = state.midX != null ? state.midX : d.f.cx;
        const isLeft = leftIsBigX ? d.f.cx >= mid : d.f.cx < mid;
        if (isLeft) out.L = d; else out.R = d;
      }
    }
    for (const h of ['L', 'R']) if (out[h]) state[h] = { t, c: [out[h].f.cx, out[h].f.cy] };
    return out;
  }
  TK.assignHands = assignHands;

  /* ------------------------------------------------------------ calibration */

  class Calibrator {
    constructor(opts = {}) {
      this.hold = opts.hold || 900;   // ms the fingers must stay still
      this.tol = opts.tol || 0.07;    // allowed wobble, as a fraction of hand size
      this.step = 0;
      this.samples = [];              // [{code, img:[x,y], key:[u,v]}]
      this.thumbs = [];
      this.facing = [];
      this.scales = [];
      this.resetHold();
      this.needMove = false;
      this.lastCapture = null;
    }
    resetHold() { this.stillSince = null; this.anchor = null; this.acc = []; }
    get current() { return TK.CAL_STEPS[this.step]; }
    get done() { return this.step >= TK.CAL_STEPS.length; }
    /** hands: {L: lm|null, R: lm|null}. Returns {progress, missing, captured}. */
    update(t, hands) {
      if (this.done) return { progress: 1, missing: [], captured: false };
      const step = this.current;
      const pts = {};
      const missing = [];
      const feats = {};
      for (const [h, lm] of [[0, hands.L], [1, hands.R]]) {
        if (!lm) { for (const c of Object.keys(step.keys)) if (TK.handOf(+c) === h) missing.push(+c); continue; }
        feats[h] = handFeatures(lm);
        for (const c of Object.keys(step.keys)) if (TK.handOf(+c) === h) pts[c] = [lm[TK.TIP[TK.fingerOf(+c)]][0], lm[TK.TIP[TK.fingerOf(+c)]][1]];
        pts['t' + h] = [lm[4][0], lm[4][1]];
      }
      if (missing.length) { this.resetHold(); return { progress: 0, missing, captured: false }; }
      const scale = Math.min(feats[0].scale, feats[1].scale);
      if (this.needMove) {
        const moved = Object.keys(step.keys).some(c => dist(pts[c], this.lastCapture[c]) > 0.25 * scale);
        if (!moved) return { progress: 0, missing: [], captured: false, waitingForMove: true };
        this.needMove = false;
      }
      const still = this.anchor && Object.keys(step.keys).every(c => dist(pts[c], this.anchor[c]) < this.tol * scale);
      if (!still) { this.stillSince = t; this.anchor = pts; this.acc = [pts]; return { progress: 0, missing: [], captured: false }; }
      this.acc.push(pts);
      const progress = Math.min(1, (t - this.stillSince) / this.hold);
      if (progress < 1) return { progress, missing: [], captured: false };
      // Capture the average position of every fingertip.
      const mean = {};
      for (const c of Object.keys(pts)) {
        let x = 0, y = 0;
        for (const p of this.acc) { x += p[c][0]; y += p[c][1]; }
        mean[c] = [x / this.acc.length, y / this.acc.length];
      }
      for (const c of Object.keys(step.keys)) {
        const k = TK.key(step.keys[c]);
        this.samples.push({ code: +c, step: step.name, img: mean[c], key: [k.cx, k.cy] });
      }
      if (step.name === 'home') this.thumbs = [mean.t0, mean.t1];
      this.facing.push((feats[0].facing + feats[1].facing) / 2);
      this.scales.push(scale);
      this.lastCapture = mean;
      this.needMove = true;
      this.step++;
      this.resetHold();
      return { progress: 1, missing: [], captured: true };
    }
    /** Fit the camera-to-keyboard mapping from the captured rows. */
    result(width, height) {
      const fit = fitRobust(this.samples.map(s => s.img), this.samples.map(s => s.key));
      if (!fit) return null;
      const Hinv = inv3(fit.H);
      if (!Hinv) return null;
      const homeL = this.samples.filter(s => s.step === 'home' && TK.handOf(s.code) === 0);
      const homeR = this.samples.filter(s => s.step === 'home' && TK.handOf(s.code) === 1);
      const avgX = arr => arr.reduce((a, s) => a + s.img[0], 0) / arr.length;
      return {
        H: fit.H, rms: fit.rms, used: fit.used, total: fit.total, width, height,
        midX: (avgX(homeL) + avgX(homeR)) / 2,
        thumbs: this.thumbs.map(p => p && applyH(fit.H, p[0], p[1])),
        scale: this.scales.reduce((a, b) => a + b, 0) / this.scales.length,
        samples: this.samples,
        created: Date.now(),
      };
    }
  }
  TK.Calibrator = Calibrator;

  /* ---------------------------------------------------------- tap detection */

  /**
   * Follows one fingertip and reports each quick downward stroke ("episode").
   * s is the fingertip's height below the knuckles in hand sizes, so it grows when the finger presses down.
   */
  class FingerTrack {
    constructor(c) { this.code = c; this.reset(); }
    reset() { this.hist = []; this.sm = null; this.state = 0; this.ep = null; this.lastT = null; this.v = 0; this.coolUntil = 0; }
    push(t, s, tip, P) {
      if (this.lastT !== null && t - this.lastT > 250) this.reset();
      this.lastT = t;
      this.sm = this.sm === null ? s : this.sm + P.alpha * (s - this.sm);
      const sm = this.sm;
      this.hist.push({ t, s: sm, tip });
      while (this.hist.length > 3 && t - this.hist[0].t > 800) this.hist.shift();
      const n = this.hist.length;
      if (n < 3) return null;
      const ref = this.hist[n - 3];
      const v = (sm - ref.s) / Math.max(1e-3, (t - ref.t) / 1000);
      this.v = v;
      let out = null;
      // A second sharp push soon after a press also counts, even if the finger never visibly lifted
      // (from the front, lifting while reaching toward the camera can look like no movement at all).
      const again = this.state === 2 && t - this.coolT >= 50 && v > Math.max(1.6 * P.vOn, 0.6 * this.vpk);
      if ((this.state === 0 && v > P.vOn && t >= this.coolUntil) || again) {
        let s0 = sm, t0 = t;
        const since = again ? this.coolT - 1 : -Infinity;
        for (const h of this.hist) if (t - h.t <= 200 && h.t > since && h.s < s0) { s0 = h.s; t0 = h.t; }
        this.ep = { t0, s0, smax: sm, tmax: t, tip, vpk: v };
        this.state = 1;
      } else if (this.state === 1) {
        const ep = this.ep;
        if (sm >= ep.smax) { ep.smax = sm; ep.tmax = t; ep.tip = tip; }
        if (v > ep.vpk) ep.vpk = v;
        const A = ep.smax - ep.s0;
        // A press ends when the fingertip suddenly slows down: it has hit the table.
        if (v < Math.max(P.vOn * 0.35, 0.45 * ep.vpk) || sm < ep.smax - 0.2 * A || t - ep.t0 > 450) {
          if (A < P.aTiny) { this.state = 0; return null; }
          const dur = Math.max(20, ep.tmax - ep.t0);
          out = { t: ep.tmax, t0: ep.t0, A, vpk: ep.vpk, speed: A / (dur / 1000), tip: ep.tip, code: this.code };
          this.state = 2; this.peak = ep.smax; this.A = A; this.coolT = t; this.vpk = ep.vpk;
        }
      } else if (this.state === 2 && (sm < this.peak - 0.3 * this.A || t - this.coolT > 250)) {
        this.state = 0; this.coolUntil = t + 20;
      }
      return out;
    }
  }
  TK.FingerTrack = FingerTrack;

  /* ---------------------------------------------------- microphone tap onsets */

  /** Finds sharp clicks (finger taps on a table) in microphone samples. */
  class OnsetDetector {
    constructor() { this.prev = 0; this.floor = 1e-7; this.prevE = 0; this.last = -1e9; this.level = 0; this.sens = 1; this.frames = 0; }
    /** buf: Float32Array of samples, sr: sample rate, tEnd: time in ms of the buffer's last sample. */
    process(buf, sr, tEnd) {
      const F = 128, out = [], n = buf.length;
      for (let s = 0; s + F <= n; s += F) {
        let e = 0;
        for (let i = 0; i < F; i++) { const x = buf[s + i]; const d = x - this.prev; this.prev = x; e += d * d; }
        e /= F;
        const t = tEnd - ((n - s - F) / sr) * 1000;
        const K = 9 / this.sens;
        // First ~50 ms: just learn how loud the room is.
        if (this.frames++ < 20) { this.floor = this.frames === 1 ? Math.max(e, 1e-9) : 0.8 * this.floor + 0.2 * e; this.prevE = e; continue; }
        if (e > K * this.floor && e > 2.2 * this.prevE && e > 4e-7 / this.sens && t - this.last > 60) {
          out.push({ t, strength: e / this.floor });
          this.last = t;
        }
        this.floor = e < this.floor ? this.floor * 0.85 + e * 0.15 : this.floor * 0.997 + e * 0.003;
        this.floor = Math.max(this.floor, 1e-9);
        this.prevE = e;
        this.level = Math.max(e, this.level * 0.97);
      }
      return out;
    }
  }
  TK.OnsetDetector = OnsetDetector;

  /* ------------------------------------------------------------- the engine */

  TK.DEFAULTS = {
    tapSens: 1,          // higher = presses register more easily
    useMic: false,
    strict: 0.5,         // 1 = trust touch-typing finger rules completely
    follow: true,        // let the keyboard drift with your hands
    sigmaX: 0.5, sigmaY: 0.6,
  };

  class Engine {
    constructor(opts = {}) {
      this.opts = { ...TK.DEFAULTS, ...opts };
      this.listeners = {};
      this.cal = null;
      this.resetState();
      this.buildPriors();
    }
    on(name, fn) { (this.listeners[name] ||= []).push(fn); }
    emit(name, ...a) { for (const fn of this.listeners[name] || []) fn(...a); }
    set(opts) {
      const strictChanged = opts.strict !== undefined && opts.strict !== this.opts.strict;
      Object.assign(this.opts, opts);
      if (strictChanged) this.buildPriors();
    }
    resetState() {
      this.tracks = Array.from({ length: 10 }, (_, c) => new FingerTrack(c));
      this.offsets = Array.from({ length: 10 }, () => [0, 0]);
      this.aref = [0.12, 0.16, 0.16, 0.15, 0.14, 0.12, 0.16, 0.16, 0.15, 0.14];
      this.vref = new Array(10).fill(2.2);
      this.pending = [];
      this.outQ = [];       // accepted presses waiting to be released in time order
      this.episodes = [];
      this.onsets = [];
      this.accepted = [];
      this.lag = 70;        // how much later the camera sees a press than the microphone hears it (ms)
      this.lagN = 0;        // how many presses that estimate is based on
      this.heard = [];      // recent clicks that have been handled
      this.lastTap = new Array(10).fill(null);
      this.feat = [null, null];
      this.rest = [{ since: null, done: false }, { since: null, done: false }];
      this.lastTapT = [-1e9, -1e9];
      this.now = 0;
    }
    setCalibration(cal) {
      this.cal = cal;
      this.H = cal ? cal.H : null;
      this.Hinv = cal ? inv3(cal.H) : null;
      this.offsets = Array.from({ length: 10 }, () => [0, 0]);
    }
    params() {
      const k = this.opts.tapSens;
      return {
        alpha: 0.75,
        vOn: 0.55 / k,        // hand sizes per second to start watching a stroke
        aTiny: 0.02,
        aCam: 0.09 / k, vCam: 1.4 / k, speedCam: 0.85 / k, // camera only: how big and fast a press must be
        aMic: 0.035 / k, vMic: 0.6 / k, micMinScore: 0.25, // with the microphone: smaller strokes are fine
        strongScore: 0.75 / k, speedStrong: 1.0 / k, // with the microphone: silent but obvious presses
        nmsWait: 170, micWin: 160,
      };
    }
    buildPriors() {
      const keys = TK.LAYOUT.keys;
      const st = Math.min(1, Math.max(0, this.opts.strict));
      this.logPrior = [];
      for (let c = 0; c < 10; c++) {
        const hand = TK.handOf(c), thumb = TK.fingerOf(c) === 0;
        this.logPrior.push(keys.map(k => {
          if (k.out === null) return -Infinity;           // modifier keys type nothing
          if (k.owners.includes(c)) return 0;
          if (k.id === 'space') return Math.log(0.03);
          if (thumb) return Math.log(0.004);
          const sameHand = k.owners.some(o => TK.handOf(o) === hand);
          return Math.log(sameHand ? 0.25 * (1 - st) + 0.02 : 0.04 * (1 - st) + 0.003);
        }));
      }
    }
    project(x, y) { return this.H ? applyH(this.H, x, y) : null; }
    unproject(u, v) { return this.Hinv ? applyH(this.Hinv, u, v) : null; }

    /** One camera frame. hands = {L: landmarks|null, R: landmarks|null}, landmarks in image pixels. */
    frame(t, hands) {
      this.now = t;
      const P = this.params();
      [hands.L, hands.R].forEach((lm, h) => {
        if (!lm) { this.feat[h] = null; return; }
        const f = handFeatures(lm);
        this.feat[h] = f;
        for (let fi = 0; fi < 5; fi++) {
          const c = code(h, fi);
          const tip = lm[TK.TIP[fi]];
          const ep = this.tracks[c].push(t, f.s[fi], [tip[0], tip[1]], P);
          if (ep) this.onEpisode(ep, P);
        }
      });
      this.resolve(t, P);
      if (this.opts.follow) this.restAnchor(t, hands);
    }
    onset(t, strength = 1) { this.onsets.push({ t, strength }); }

    /** How much a stroke looks like this finger's usual press: big and fast. */
    score(ep) { return (ep.A / this.aref[ep.code]) * Math.min(2, ep.vpk / this.vref[ep.code]); }
    onEpisode(ep, P) {
      ep.cam = ep.A >= P.aCam && ep.vpk >= P.vCam && ep.speed >= P.speedCam;
      // Compared with this finger's usual press, so small thumb taps count too.
      ep.strong = ep.A >= P.aCam && ep.speed >= P.speedStrong && this.score(ep) >= P.strongScore;
      this.episodes.push(ep);
      while (this.episodes.length && this.now - this.episodes[0].t > 2500) this.episodes.shift();
      if (!this.opts.useMic && ep.cam) this.pending.push(ep);
      this.emit('episode', ep);
    }
    resolve(t, P) {
      if (!this.opts.useMic) {
        this.pending.sort((a, b) => a.t - b.t);
        const keep = [];
        for (const ep of this.pending) {
          if (t - ep.t < P.nmsWait) { keep.push(ep); continue; }
          const sc = this.score(ep);
          const rivals = [...this.pending, ...this.accepted].filter(o => o !== ep && !o.dropped);
          const beaten = rivals.some(o => {
            const same = TK.handOf(o.code) === TK.handOf(ep.code);
            const dt = Math.abs(o.t - ep.t);
            return same ? dt < 100 && this.score(o) > sc : dt < 45 && this.score(o) > 2 * sc;
          });
          if (beaten) ep.dropped = true; else this.accept(ep);
        }
        this.pending = keep;
      } else {
        this.onsets.sort((a, b) => a.t - b.t);
        // Until the delay between sound and picture is known, look in a wide window; then a narrow one.
        const settled = this.lagN >= 6;
        const win = settled ? 100 : P.micWin, sigma = settled ? 45 : 110;
        while (this.onsets.length && t >= this.onsets[0].t + this.lag + win + 60) {
          const o = this.onsets.shift();
          this.heard.push(o.t);
          const c = o.t + this.lag;
          let best = null, bestScore = 0;
          for (const ep of this.episodes) {
            if (ep.used || ep.A < P.aMic || ep.vpk < P.vMic) continue;
            const dt = ep.t - c;
            if (Math.abs(dt) > win) continue;
            const s = this.score(ep) * Math.exp(-0.5 * (dt / sigma) ** 2);
            if (s > bestScore) { bestScore = s; best = ep; }
          }
          if (best && bestScore >= P.micMinScore) {
            best.used = true;
            this.lagN++;
            this.lag = Math.min(250, Math.max(-60, this.lag + (settled ? 0.1 : 0.3) * (best.t - o.t - this.lag)));
            this.accept(best, o);
          } else {
            this.emit('silent-onset', o);
          }
        }
        while (this.heard.length && t - this.heard[0] > 3000) this.heard.shift();
        // Obvious presses that made no sound (a soft table): accept them once no click is anywhere near.
        for (const ep of this.episodes) {
          if (!ep.strong || ep.used || t - ep.t < 2 * win + 100) continue; // by then every nearby click has been handled
          const near = o => Math.abs(o + this.lag - ep.t) < win + 40;
          if (!this.heard.some(near) && !this.onsets.some(o => near(o.t))) { ep.used = true; this.accept(ep, null); } else ep.used = true;
        }
      }
      while (this.accepted.length && t - this.accepted[0].t > 1500) this.accepted.shift();
      // Release presses oldest first, once no earlier press can still turn up.
      const hold = this.opts.useMic ? 2 * (this.lagN >= 6 ? 100 : P.micWin) + 120 : 0;
      this.outQ.sort((a, b) => a.ep.t - b.ep.t);
      while (this.outQ.length && t - this.outQ[0].ep.t >= hold) { const q = this.outQ.shift(); this.release(q.ep, q.onset); }
    }
    accept(ep, onset) { this.accepted.push(ep); this.outQ.push({ ep, onset }); }
    release(ep, onset) {
      this.aref[ep.code] = Math.min(0.5, Math.max(0.05, 0.85 * this.aref[ep.code] + 0.15 * ep.A));
      this.vref[ep.code] = Math.min(8, Math.max(0.8, 0.85 * this.vref[ep.code] + 0.15 * ep.vpk));
      this.lastTapT[TK.handOf(ep.code)] = ep.t;
      this.rest[TK.handOf(ep.code)].done = false;
      const r = this.keyFor(ep);
      if (!r) return;
      r.onset = onset || null;
      const prev = this.lastTap[ep.code];
      const homeId = TK.HOME[ep.code];
      r.returnLikely = !!(prev && homeId && TK.LAYOUT.keys[r.best].id === homeId &&
        TK.LAYOUT.keys[prev.best].id !== homeId && ep.t - prev.t < 450);
      this.lastTap[ep.code] = r;
      this.emit('tap', r);
    }
    /** Which key a press most likely hit. Returns the probability of every key. */
    keyFor(ep) {
      if (!this.H) return null;
      const [ux, uy] = applyH(this.H, ep.tip[0], ep.tip[1]);
      const off = this.offsets[ep.code];
      const px = ux - off[0], py = uy - off[1];
      const keys = TK.LAYOUT.keys, prior = this.logPrior[ep.code];
      const { sigmaX, sigmaY } = this.opts;
      const logit = new Float64Array(keys.length);
      let mx = -Infinity;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (prior[i] === -Infinity) { logit[i] = -Infinity; continue; }
        const dx = Math.max(Math.abs(px - k.cx) - (k.w - 1) / 2, 0);
        const dy = Math.max(Math.abs(py - k.cy) - (k.h - 1) / 2, 0);
        logit[i] = -0.5 * ((dx / sigmaX) ** 2 + (dy / sigmaY) ** 2) + prior[i];
        if (logit[i] > mx) mx = logit[i];
      }
      let sum = 0;
      const post = new Float64Array(keys.length);
      for (let i = 0; i < keys.length; i++) { post[i] = logit[i] === -Infinity ? 0 : Math.exp(logit[i] - mx); sum += post[i]; }
      let best = 0;
      for (let i = 0; i < keys.length; i++) { post[i] /= sum; if (post[i] > post[best]) best = i; }
      return { t: ep.t, code: ep.code, pos: [px, py], raw: [ux, uy], post, best, ep };
    }
    /** Learn from a finished word: shift each finger's keyboard a little toward where it really tapped. */
    adapt(pairs) {
      if (!this.opts.follow) return;
      const byHand = [[], []];
      for (const { tap, key } of pairs) {
        const k = TK.key(key);
        if (!k || k.w > 1.01) continue;
        const r = [tap.pos[0] - k.cx, tap.pos[1] - k.cy];
        if (Math.hypot(r[0], r[1]) > 1.6) continue;
        const o = this.offsets[tap.code];
        o[0] += 0.25 * r[0]; o[1] += 0.25 * r[1];
        byHand[TK.handOf(tap.code)].push(r);
      }
      byHand.forEach((rs, h) => {
        if (!rs.length) return;
        const m = [rs.reduce((a, r) => a + r[0], 0) / rs.length, rs.reduce((a, r) => a + r[1], 0) / rs.length];
        for (let f = 0; f < 5; f++) { const o = this.offsets[code(h, f)]; o[0] += 0.08 * m[0]; o[1] += 0.08 * m[1]; }
      });
      this.clampOffsets();
    }
    clampOffsets() {
      for (const o of this.offsets) { o[0] = Math.max(-3, Math.min(3, o[0])); o[1] = Math.max(-2, Math.min(2, o[1])); }
    }
    /** When a hand rests still for a moment, assume it rests on the home row and re-center that half. */
    restAnchor(t, hands) {
      if (!this.H) return;
      [hands.L, hands.R].forEach((lm, h) => {
        const st = this.rest[h];
        if (!lm) { st.since = null; return; }
        const moving = [1, 2, 3, 4].some(f => Math.abs(this.tracks[code(h, f)].v) > 0.35);
        if (moving || t - this.lastTapT[h] < 1200) { st.since = null; return; }
        if (st.since === null) { st.since = t; return; }
        if (st.done || t - st.since < 900) return;
        st.done = true;
        const rs = [1, 2, 3, 4].map(f => {
          const c = code(h, f);
          const tip = lm[TK.TIP[f]];
          const p = applyH(this.H, tip[0], tip[1]);
          const k = TK.key(TK.HOME[c]);
          return [p[0] - k.cx, p[1] - k.cy];
        });
        const m = [0, 1].map(i => rs.reduce((a, r) => a + r[i], 0) / rs.length);
        const spread = Math.sqrt(rs.reduce((a, r) => a + (r[0] - m[0]) ** 2 + (r[1] - m[1]) ** 2, 0) / rs.length);
        if (spread > 0.7 || Math.hypot(m[0], m[1]) > 2.5) return;
        for (let f = 1; f < 5; f++) {
          const c = code(h, f), o = this.offsets[c];
          o[0] += 0.6 * (m[0] - o[0]);
          o[1] += 0.3 * (m[1] - o[1]);
        }
        this.clampOffsets();
        this.emit('rest', h, m);
      });
    }
  }
  TK.Engine = Engine;

  /* ------------------------------------------------------------- word guesser */

  const ALPHA = "abcdefghijklmnopqrstuvwxyz'";
  TK.ALPHA = ALPHA;
  const LETTER_KEY = Array.from(ALPHA, ch => TK.LAYOUT.index.get(ch));
  const PMISS = -5, PEXTRA = -5, PEXTRA_RETURN = -1.2, PSWAP = -2, LP_FLOOR = -10, SPLIT = -5;
  // How likely it is that you meant to type a string that is not in the dictionary: less, the longer it is.
  const logOOV = n => -8 - 1.6 * n;

  class Decoder {
    constructor(text) {
      const words = text.trim().split(/\s+/).filter(w => /^[a-z']+$/.test(w));
      this.words = words;
      let H = 0;
      for (let r = 0; r < words.length; r++) H += 1 / (r + 2.7);
      this.logp = Float32Array.from(words, (_, r) => -Math.log(r + 2.7) - Math.log(H));
      this.codes = words.map(w => Uint8Array.from(w, ch => ALPHA.indexOf(ch)));
      this.byLen = [];
      words.forEach((w, i) => (this.byLen[w.length] ||= []).push(i));
      this.rank = new Map(words.map((w, i) => [w, i]));
    }
    static letterLogs(post) {
      const lp = new Float64Array(ALPHA.length);
      for (let c = 0; c < ALPHA.length; c++) lp[c] = Math.max(LP_FLOOR, Math.log(post[LETTER_KEY[c]] + 1e-12));
      return lp;
    }
    /** Best dictionary words for a list of letter taps. Returns [{word, score}] best first. */
    candidates(taps, K = 6) {
      const n = taps.length;
      if (!n) return [];
      const lp = taps.map(tp => tp.lp || (tp.lp = Decoder.letterLogs(tp.post)));
      const extra = taps.map(tp => (tp.returnLikely ? PEXTRA_RETURN : PEXTRA));
      const lo = Math.max(1, n - 2), hi = n + 2;
      let prev2 = new Float64Array(hi + 1), prev = new Float64Array(hi + 1), cur = new Float64Array(hi + 1);
      const top = [];
      let floor = -Infinity;
      for (let m = lo; m <= hi; m++) {
        const list = this.byLen[m];
        if (!list) continue;
        for (const wi of list) {
          const prior = this.logp[wi];
          // Words are stored most common first, so once even a perfect match can't win, stop.
          if (prior + (m > n ? PMISS * (m - n) : PEXTRA_RETURN * (n - m)) < floor) break;
          const w = this.codes[wi];
          prev[0] = 0;
          for (let j = 1; j <= m; j++) prev[j] = prev[j - 1] + PMISS;
          for (let i = 1; i <= n; i++) {
            const row = lp[i - 1], ex = extra[i - 1], rowB = i > 1 ? lp[i - 2] : null;
            cur[0] = prev[0] + ex;
            for (let j = 1; j <= m; j++) {
              let v = prev[j - 1] + row[w[j - 1]];
              const b = prev[j] + ex; if (b > v) v = b;
              const c = cur[j - 1] + PMISS; if (c > v) v = c;
              if (rowB && j > 1) { const d = prev2[j - 2] + rowB[w[j - 1]] + row[w[j - 2]] + PSWAP; if (d > v) v = d; } // two letters swapped
              cur[j] = v;
            }
            const tmp = prev2; prev2 = prev; prev = cur; cur = tmp;
          }
          const s = prev[m] + prior;
          if (s > floor || top.length < K) {
            top.push({ word: this.words[wi], score: s, wi });
            top.sort((a, b) => b.score - a.score);
            if (top.length > K) top.pop();
            if (top.length === K) floor = top[K - 1].score;
          }
        }
      }
      return top;
    }
    /** Which tap typed which letter of word (for learning where the fingers really land). */
    align(taps, word) {
      const n = taps.length, m = word.length;
      const lp = taps.map(tp => tp.lp || (tp.lp = Decoder.letterLogs(tp.post)));
      const w = Array.from(word, ch => ALPHA.indexOf(ch));
      const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(-Infinity));
      const B = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
      D[0][0] = 0;
      for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= m; j++) {
          if (i === 0 && j === 0) continue;
          let best = -Infinity, bp = 0;
          if (i > 0 && j > 0 && w[j - 1] >= 0) { const v = D[i - 1][j - 1] + lp[i - 1][w[j - 1]]; if (v > best) { best = v; bp = 1; } }
          if (i > 1 && j > 1 && w[j - 1] >= 0 && w[j - 2] >= 0) { const v = D[i - 2][j - 2] + lp[i - 2][w[j - 1]] + lp[i - 1][w[j - 2]] + PSWAP; if (v > best) { best = v; bp = 4; } }
          if (i > 0) { const v = D[i - 1][j] + (taps[i - 1].returnLikely ? PEXTRA_RETURN : PEXTRA); if (v > best) { best = v; bp = 2; } }
          if (j > 0) { const v = D[i][j - 1] + PMISS; if (v > best) { best = v; bp = 3; } }
          D[i][j] = best; B[i][j] = bp;
        }
      }
      const pairs = [];
      let i = n, j = m;
      while (i > 0 || j > 0) {
        const bp = B[i][j];
        if (bp === 1) { pairs.push({ tap: taps[i - 1], key: word[j - 1] }); i--; j--; }
        else if (bp === 4) { pairs.push({ tap: taps[i - 1], key: word[j - 2] }, { tap: taps[i - 2], key: word[j - 1] }); i -= 2; j -= 2; }
        else if (bp === 2) i--; else j--;
      }
      return pairs.reverse();
    }
  }
  TK.Decoder = Decoder;
  TK.logOOV = logOOV;

  /* ---------------------------------------------------------------- the text */

  const PUNCT = new Set(['.', ',', ';', '/', '-', '=', '[', ']', '\\', '`']);
  const CAP_I = { i: 'I', "i'm": "I'm", "i'll": "I'll", "i'd": "I'd", "i've": "I've" };

  class TextBox {
    constructor(decoder) {
      this.decoder = decoder;
      this.autocorrect = true;
      this.text = '';
      this.word = [];
      this.last = null;
      this.onChange = () => {};
      this.onAlign = () => {};
    }
    keyOut(tp) { return TK.LAYOUT.keys[tp.best].out; }
    /** A press arrives from the engine. */
    tap(tp) {
      const out = this.keyOut(tp);
      if (out === ' ') this.commit(' ');
      else if (out === '\n') this.commit('\n');
      else if (out === '\b') this.backspace();
      else if (out) { this.word.push(tp); this.changed(); }
    }
    literal(taps) { return taps.map(tp => this.keyOut(tp)).join(''); }
    /** Guess the word typed so far: [{word, score, literal}] best first. */
    guess(taps = this.word, split = false) {
      if (!taps.length) return [];
      let core = taps.slice(), tail = '', head = '';
      while (core.length && PUNCT.has(this.keyOut(core[core.length - 1])) && core[core.length - 1].post[core[core.length - 1].best] > 0.5) {
        tail = this.keyOut(core.pop()) + tail;
      }
      while (core.length && PUNCT.has(this.keyOut(core[0])) && core[0].post[core[0].best] > 0.5) head += this.keyOut(core.shift());
      const lit = this.literal(core);
      const litScore = core.reduce((a, tp) => a + Math.log(tp.post[tp.best] + 1e-12), 0) + logOOV(core.length);
      const res = [];
      // A number, not a word, when most presses landed on number keys.
      const numeric = core.filter(tp => /[0-9]/.test(this.keyOut(tp))).length * 2 >= core.length;
      if (this.autocorrect && core.length && !numeric) {
        for (const c of this.decoder.candidates(core)) res.push({ word: head + c.word + tail, base: c.word, score: c.score, literal: false });
      }
      res.push({ word: head + lit + tail, base: lit, score: this.autocorrect && !numeric ? litScore : 1e9, literal: true });
      const confident = res.length && !res[0].literal && res[0].score > -12;
      if (split && this.autocorrect && !numeric && core.length >= 4 && !confident) {
        // A missed space glues two words together: try every place it could have been.
        let best = null;
        for (let k = 1; k < core.length; k++) {
          const a = this.decoder.candidates(core.slice(0, k), 1)[0], b = this.decoder.candidates(core.slice(k), 1)[0];
          if (!a || !b) continue;
          const sc = a.score + b.score + SPLIT;
          if (!best || sc > best.score) best = { word: head + a.word + ' ' + b.word + tail, base: a.word + ' ' + b.word, score: sc, literal: false, split: k };
        }
        if (best) res.push(best);
      }
      res.sort((a, b) => b.score - a.score);
      const seen = new Set();
      return res.filter(r => !seen.has(r.word) && seen.add(r.word));
    }
    capitalize(w) {
      const lower = w.toLowerCase();
      const m = /^([^a-z]*)([a-z']+)(.*)$/.exec(lower);
      if (m && CAP_I[m[2]]) w = m[1] + CAP_I[m[2]] + m[3];
      const before = this.text.replace(/[ \t]+$/, '');
      if (before === '' || /[.!?]$/.test(before) || /\n$/.test(this.text)) w = w.replace(/[a-z]/, ch => ch.toUpperCase());
      return w;
    }
    commit(sep) {
      if (!this.word.length) {
        if (sep === '\n' || !/ $/.test(this.text)) this.text += sep;
        this.last = null;
        this.changed();
        return;
      }
      const taps = this.word;
      const cands = this.guess(taps, true);
      const pick = cands[0];
      const start = this.text.length;
      const shown = this.capitalize(pick.word);
      this.text += shown + sep;
      this.last = { start, taps, cands, sep, shown, chosen: 0 };
      this.word = [];
      if (!pick.literal) {
        const letters = taps.filter(tp => !PUNCT.has(this.keyOut(tp)));
        if (pick.split) {
          const [a, b] = pick.base.split(' ');
          this.onAlign([...this.decoder.align(letters.slice(0, pick.split), a), ...this.decoder.align(letters.slice(pick.split), b)]);
        } else this.onAlign(this.decoder.align(letters, pick.base));
      }
      this.changed();
    }
    /** Replace the last word with suggestion i. */
    choose(i) {
      const L = this.last;
      if (!L || !L.cands[i] || this.text.length !== L.start + L.shown.length + L.sep.length) return;
      this.text = this.text.slice(0, L.start);
      const shown = this.capitalize(L.cands[i].word);
      this.text += shown + L.sep;
      L.shown = shown; L.chosen = i;
      this.changed();
    }
    backspace() {
      if (this.word.length) { this.word.pop(); this.changed(); return; }
      const L = this.last;
      if (L && this.text.length === L.start + L.shown.length + L.sep.length) {
        // Deleting right after a word re-opens it, like a phone keyboard.
        this.text = this.text.slice(0, L.start);
        this.word = L.taps;
        this.last = null;
      } else {
        this.text = this.text.slice(0, -1);
        this.last = null;
      }
      this.changed();
    }
    clear() { this.text = ''; this.word = []; this.last = null; this.changed(); }
    changed() { this.onChange(this); }
  }
  TK.TextBox = TextBox;

  /* ------------------------------------------------------------- recordings */

  /** Feed a saved recording back through an engine, as fast as possible. Returns the typed text. */
  TK.replay = function (rec, decoder, engineOpts = {}) {
    const eng = new Engine({ ...rec.settings, ...engineOpts });
    eng.setCalibration(rec.calibration);
    const box = new TextBox(decoder);
    box.autocorrect = engineOpts.autocorrect !== undefined ? engineOpts.autocorrect : rec.settings?.autocorrect !== false;
    eng.on('tap', tp => box.tap(tp));
    box.onAlign = pairs => eng.adapt(pairs);
    const toLm = a => (a ? Array.from({ length: 21 }, (_, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]) : null);
    const onsets = (rec.onsets || []).slice().sort((a, b) => a - b);
    let oi = 0;
    for (const [t, L, R] of rec.frames) {
      while (oi < onsets.length && onsets[oi] <= t) eng.onset(onsets[oi++]);
      eng.frame(t, { L: toLm(L), R: toLm(R) });
    }
    const end = rec.frames.length ? rec.frames[rec.frames.length - 1][0] : 0;
    for (let k = 1; k <= 20; k++) eng.frame(end + k * 33, { L: null, R: null });
    return { text: box.text + (box.word.length ? box.guess()[0].word : ''), box, engine: eng };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = TK;
  root.TK = TK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
