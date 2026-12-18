/* Table Keyboard app: camera, hand tracker, microphone, drawing and controls.
 * The typing logic lives in core.js (window.TK). */
const MP_VERSION = '1.3.0';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const $ = id => document.getElementById(id);
const FINGER_COLORS = ['#b4b4bb', '#3d9bff', '#34d17a', '#ffad33', '#ff5a7a'];
const ACCENT = '#3d9bff';

/* ------------------------------------------------------------------ settings */

const DEFAULTS = {
  view: 'mirror', useMic: true, micSens: 1, tapSens: 1, autocorrect: true, strict: 0.5,
  follow: true, swap: false, debug: false, camId: '',
};
const store = {
  get(k, d) { try { const v = localStorage.getItem('tablekb.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tablekb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const S = { ...DEFAULTS, ...store.get('settings', {}) };
const save = () => store.set('settings', S);

/* --------------------------------------------------------------------- state */

const decoder = new TK.Decoder($('tk-words').textContent);
const engine = new TK.Engine({ useMic: false, tapSens: S.tapSens, strict: S.strict, follow: S.follow });
const box = new TK.TextBox(decoder);
box.autocorrect = S.autocorrect;
box.onAlign = pairs => engine.adapt(pairs);
box.onChange = renderText;

const video = $('video');
let stream = null, landmarker = null, running = false, replaying = false;
let calibrator = null, calResult = null, lastCal = null;
let hands = { L: null, R: null };
const handState = {};
let facingVote = 0, lastTs = 0, fpsT = [], detectFails = 0;
const flashes = [];   // recent presses, for drawing
const blips = [];     // recent microphone clicks
const rec = { frames: [], onsets: [], taps: [] };
const traces = Array.from({ length: 10 }, () => []); // each finger's press signal, for the debug graph
let audio = null, micLevel = 0, wakeLock = null;

engine.on('tap', tp => {
  flashes.push({ t: performance.now(), key: tp.best, code: tp.code, pos: tp.pos, tip: tp.ep.tip });
  rec.taps.push({ t: tp.t, code: tp.code, key: TK.LAYOUT.keys[tp.best].id });
  box.tap(tp);
});

/* -------------------------------------------------------------------- camera */

async function startCamera(deviceId) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error(location.protocol === 'http:' ?
      'The camera only works over https (or when you open the file directly on your computer).' :
      'This browser cannot use the camera.');
  }
  if (stream) stream.getTracks().forEach(t => t.stop());
  const size = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
  const video_c = deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: 'user', ...size };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: video_c, audio: false });
  } catch (e) {
    if (!deviceId) throw e;
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', ...size }, audio: false });
  }
  video.srcObject = stream;
  await video.play();
  await new Promise(r => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
  const tr = stream.getVideoTracks()[0];
  const st = tr && tr.getSettings ? tr.getSettings() : {};
  if (st.deviceId) S.camId = st.deviceId;
  $('cam').width = video.videoWidth;
  $('cam').height = video.videoHeight;
  await listCameras();
}

async function listCameras() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    $('selCam').innerHTML = devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Camera ' + (i + 1))}</option>`).join('');
    $('selCam').value = S.camId;
  } catch { /* ignore */ }
}

/* -------------------------------------------------------------- hand tracker */

async function fetchModel(onProgress) {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error('Could not download the hand model (' + res.status + ').');
  const total = +res.headers.get('content-length') || 7.8e6;
  if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function loadTracker() {
  status('Loading the hand tracker…');
  const vision = await import(`${MP_BASE}/vision_bundle.mjs`);
  const fileset = await vision.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  const model = await fetchModel((got, total) => status(`Loading the hand tracker… ${(got / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`));
  let lastErr = null;
  for (const delegate of ['GPU', 'CPU']) {
    try {
      const lm = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model.slice(), delegate },
        runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      lm.delegate = delegate;
      lm.vision = vision; lm.fileset = fileset; lm.model = model;
      return lm;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

/* ---------------------------------------------------------------- microphone */

async function startMic() {
  const ms = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  if (ctx.state !== 'running') await ctx.resume();
  const src = ctx.createMediaStreamSource(ms);
  const node = ctx.createScriptProcessor(1024, 1, 1);
  const det = new TK.OnsetDetector();
  det.sens = S.micSens;
  node.onaudioprocess = e => {
    const buf = e.inputBuffer.getChannelData(0);
    // The time the buffer was recorded, on the same clock as the camera frames.
    let tEnd = performance.now();
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      if (ts.performanceTime) tEnd = ts.performanceTime + (e.playbackTime - ts.contextTime) * 1000 - (buf.length / ctx.sampleRate) * 1000;
      if (!(Math.abs(tEnd - performance.now()) < 1000)) tEnd = performance.now();
    }
    for (const o of det.process(buf, ctx.sampleRate, tEnd)) {
      engine.onset(o.t, o.strength);
      rec.onsets.push(Math.round(o.t));
      blips.push(o.t);
    }
    micLevel = det.level;
  };
  const mute = ctx.createGain();
  mute.gain.value = 0;
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  audio = { ctx, ms, node, det };
  engine.set({ useMic: true });
}
function stopMic() {
  if (!audio) return;
  audio.ms.getTracks().forEach(t => t.stop());
  audio.node.disconnect();
  audio.ctx.close();
  audio = null;
  engine.set({ useMic: false });
}

/* ---------------------------------------------------------------- main loop */

function schedule() {
  if (!running) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
  else requestAnimationFrame(tick);
}
let lastVideoTime = -1;
function tick() {
  if (!running) return;
  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    let t = performance.now();
    if (t <= lastTs) t = lastTs + 0.5;
    lastTs = t;
    let res = null;
    try { res = landmarker.detectForVideo(video, t); detectFails = 0; } catch (e) {
      if (++detectFails === 5) switchToCPU(e);
    }
    if (res) onHands(t, res);
  }
  schedule();
}
async function switchToCPU(err) {
  if (!landmarker || landmarker.delegate === 'CPU') { status('The hand tracker stopped: ' + err.message, true); return; }
  running = false;
  const { vision, fileset, model } = landmarker;
  landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model.slice(), delegate: 'CPU' }, runningMode: 'VIDEO', numHands: 2,
  });
  Object.assign(landmarker, { delegate: 'CPU', vision, fileset, model });
  running = true; schedule();
}

function onHands(t, res) {
  const W = video.videoWidth, H = video.videoHeight;
  const dets = (res.landmarks || []).map((lm, i) => ({
    lm: lm.map(p => [p.x * W, p.y * H, p.z * W]),
    score: res.handedness && res.handedness[i] && res.handedness[i][0] ? res.handedness[i][0].score : 1,
  }));
  processHands(t, dets);
}

function leftOnImageRight() {
  if (engine.cal && engine.cal.leftOnImageRight !== undefined) return engine.cal.leftOnImageRight !== S.swap;
  return (facingVote >= 0) !== S.swap;
}

function keepTraces(t) {
  for (let c = 0; c < 10; c++) {
    const tr = engine.tracks[c], buf = traces[c];
    if (tr.lastT === t && tr.sm !== null) buf.push({ t, s: tr.sm });
    while (buf.length && t - buf[0].t > 4500) buf.shift();
  }
}
function processHands(t, dets) {
  for (const d of dets) facingVote = 0.97 * facingVote + 0.03 * Math.sign(TK.handFeatures(d.lm).facing);
  const a = TK.assignHands(dets, handState, leftOnImageRight(), t);
  hands = { L: a.L ? a.L.lm : null, R: a.R ? a.R.lm : null };
  record(t);
  if (calibrator) calibrationStep(t);
  else if (engine.H) engine.frame(t, hands);
  keepTraces(t);
  fpsT.push(t);
  while (fpsT.length && t - fpsT[0] > 1000) fpsT.shift();
  draw();
}

/* -------------------------------------------------------------- calibration */

function startCalibration() {
  calibrator = new TK.Calibrator();
  calResult = null;
  $('calCard').hidden = false;
  $('calDone').hidden = true;
  $('calSteps').hidden = false;
  renderCalCard({ progress: 0, missing: [] });
}
function cancelCalibration() {
  calibrator = null;
  $('calCard').hidden = true;
}
function calibrationStep(t) {
  const r = calibrator.update(t, hands);
  renderCalCard(r);
  if (!calibrator.done) return;
  const cal = calibrator.result(video.videoWidth, video.videoHeight);
  calibrator = null;
  if (!cal) { status('Calibration did not work. Keep both hands in view and try again.', true); startCalibration(); return; }
  cal.leftOnImageRight = (facingVote >= 0);
  applyCalibration(cal);
  store.set('cal', cal);
  calResult = cal;
  $('calSteps').hidden = true;
  $('calDone').hidden = false;
  const good = cal.rms < 0.35;
  setReadyStatus();
  $('calVerdict').textContent = good ? 'Calibrated. Start typing.' : 'Calibrated, but your fingers wobbled. Typing may be less accurate; you can calibrate again.';
  if (good) setTimeout(() => { if (calResult === cal) $('calCard').hidden = true; }, 2200);
}
function applyCalibration(cal) {
  engine.setCalibration(cal);
  handState.midX = cal.midX;
  lastCal = cal;
}
function renderCalCard(r) {
  if (!calibrator) return;
  const step = calibrator.current;
  if (!step) return;
  $('calTitle').textContent = `${calibrator.step + 1} of 3 · ${step.title}`;
  const keys = Object.values(step.keys).sort((a, b) => TK.key(a).cx - TK.key(b).cx).map(k => k.toUpperCase());
  $('calKeys').textContent = keys.slice(0, 4).join(' ') + '    ' + keys.slice(4).join(' ');
  let hint = step.hint + ' Hold still.';
  if (r.missing && r.missing.length) hint = 'Put both hands in view of the camera.';
  else if (r.waitingForMove) hint = 'Got it. ' + step.hint;
  $('calHint').textContent = hint;
  $('calBar').style.width = Math.round((r.progress || 0) * 100) + '%';
}

/* ---------------------------------------------------------------- recording */

function record(t) {
  const flat = lm => (lm ? lm.flatMap(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round((p[2] || 0) * 10) / 10]) : null);
  rec.frames.push([Math.round(t * 10) / 10, flat(hands.L), flat(hands.R)]);
  const cutoff = t - 120000;
  while (rec.frames.length && rec.frames[0][0] < cutoff) rec.frames.shift();
  while (rec.onsets.length && rec.onsets[0] < cutoff) rec.onsets.shift();
  while (rec.taps.length && rec.taps[0].t < cutoff) rec.taps.shift();
}
function downloadRecording() {
  const data = {
    version: 1, created: new Date().toISOString(), app: 'table-keyboard',
    video: { width: video.videoWidth, height: video.videoHeight, delegate: landmarker && landmarker.delegate },
    settings: { ...S, useMic: !!audio }, calibration: lastCal, frames: rec.frames, onsets: rec.onsets, taps: rec.taps,
    text: box.text, ua: navigator.userAgent,
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `table-keyboard-recording-${Date.now()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function replayFile(file) {
  const data = JSON.parse(await file.text());
  if (!data.frames || !data.calibration) throw new Error('That file is not a Table Keyboard recording.');
  running = false;
  replaying = true;
  $('startCard').hidden = true;
  const W = data.video.width, H = data.video.height;
  $('cam').width = W; $('cam').height = H;
  engine.resetState();
  engine.set({ useMic: !!data.settings.useMic });
  applyCalibration(data.calibration);
  box.clear();
  status('Replaying a recording…');
  const toLm = a => (a ? Array.from({ length: 21 }, (_, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]) : null);
  const t0 = data.frames[0][0], start = performance.now();
  let fi = 0, oi = 0;
  const step = () => {
    if (!replaying) return;
    const now = performance.now() - start + t0;
    while (fi < data.frames.length && data.frames[fi][0] <= now) {
      const [t, L, R] = data.frames[fi++];
      while (oi < data.onsets.length && data.onsets[oi] <= t) { engine.onset(data.onsets[oi]); blips.push(data.onsets[oi] - t0 + start); oi++; }
      hands = { L: toLm(L), R: toLm(R) };
      engine.frame(t, hands);
      keepTraces(t);
    }
    draw(true);
    if (fi < data.frames.length) requestAnimationFrame(step); else { replaying = false; status('Replay finished.'); }
  };
  requestAnimationFrame(step);
}

/* ------------------------------------------------------------------ drawing */

function viewXY(x, y, W, H) {
  switch (S.view) {
    case 'raw': return [x, y];
    case 'flip': return [W - x, H - y];
    case 'flipmirror': return [x, H - y];
    default: return [W - x, y];
  }
}
function viewMatrix(W, H) {
  switch (S.view) {
    case 'raw': return [1, 0, 0, 1, 0, 0];
    case 'flip': return [-1, 0, 0, -1, W, H];
    case 'flipmirror': return [1, 0, 0, -1, 0, H];
    default: return [-1, 0, 0, 1, W, 0];
  }
}
function keyOffset(k) {
  const owners = k.owners.length ? k.owners : [];
  if (!owners.length) return [0, 0];
  const o = owners.map(c => engine.offsets[c]);
  return [o.reduce((a, v) => a + v[0], 0) / o.length, o.reduce((a, v) => a + v[1], 0) / o.length];
}

function draw(noVideo) {
  drawCam(noVideo);
  drawKeyboard();
  if (S.debug) drawDebug();
}

function drawCam(noVideo) {
  const cv = $('cam'), ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const now = performance.now();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (noVideo || !video.videoWidth) { ctx.fillStyle = '#0b0b0c'; ctx.fillRect(0, 0, W, H); } else {
    ctx.setTransform(...viewMatrix(W, H));
    ctx.drawImage(video, 0, 0, W, H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgba(5,5,8,0.28)';
    ctx.fillRect(0, 0, W, H);
  }
  const unit = Math.max(W, H) / 1280;
  const P = (x, y) => viewXY(x, y, W, H);

  // The keyboard, drawn onto the table as the camera sees it.
  if (engine.Hinv && !calibrator) {
    const recent = new Map();
    for (const f of flashes) if (now - f.t < 380) recent.set(f.key, 1 - (now - f.t) / 380);
    TK.LAYOUT.keys.forEach((k, i) => {
      const off = keyOffset(k), g = 0.07;
      const corners = [[k.x + g, k.y + g], [k.x + k.w - g, k.y + g], [k.x + k.w - g, k.y + k.h - g], [k.x + g, k.y + k.h - g]]
        .map(([u, v]) => engine.unproject(u + off[0], v + off[1]));
      if (corners.some(c => !c || !isFinite(c[0]))) return;
      const pts = corners.map(c => P(c[0], c[1]));
      ctx.beginPath();
      pts.forEach((p, j) => (j ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
      const hot = recent.get(i);
      ctx.fillStyle = hot ? `rgba(61,155,255,${0.25 + 0.6 * hot})` : 'rgba(20,20,24,0.35)';
      ctx.fill();
      ctx.lineWidth = 1.4 * unit;
      ctx.strokeStyle = hot ? '#9cc9ff' : 'rgba(255,255,255,0.38)';
      ctx.stroke();
      const wpx = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) / k.w;
      if (k.label && wpx > 14 && k.label.length <= (wpx > 34 ? 9 : 1)) {
        const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
        ctx.font = `600 ${Math.round(Math.min(26 * unit, wpx * (k.label.length > 1 ? 0.22 : 0.42)))}px -apple-system, system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = hot ? '#fff' : 'rgba(255,255,255,0.75)';
        ctx.fillText(k.label, cx, cy);
      }
    });
  }

  // Hands.
  for (const [h, lm] of [[0, hands.L], [1, hands.R]]) {
    if (!lm) continue;
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    for (const [a, b] of TK.HAND_EDGES) {
      const p = P(lm[a][0], lm[a][1]), q = P(lm[b][0], lm[b][1]);
      ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
    }
    ctx.stroke();
    for (let f = 0; f < 5; f++) {
      const tip = lm[TK.TIP[f]], p = P(tip[0], tip[1]);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 7 * unit, 0, Math.PI * 2);
      ctx.fillStyle = FINGER_COLORS[f];
      ctx.fill();
      ctx.lineWidth = 2 * unit; ctx.strokeStyle = '#0b0b0c'; ctx.stroke();
    }
    const w = P(lm[0][0], lm[0][1]);
    ctx.font = `700 ${Math.round(22 * unit)}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(h === 0 ? 'L' : 'R', w[0], w[1]);
  }

  // Which key each finger should rest on while calibrating.
  if (calibrator && calibrator.current) {
    for (const [c, id] of Object.entries(calibrator.current.keys)) {
      const lm = TK.handOf(+c) === 0 ? hands.L : hands.R;
      if (!lm) continue;
      const tip = lm[TK.TIP[TK.fingerOf(+c)]], p = P(tip[0], tip[1]);
      ctx.font = `700 ${Math.round(26 * unit)}px -apple-system, system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 5 * unit;
      ctx.strokeText(id.toUpperCase(), p[0], p[1] - 26 * unit);
      ctx.fillText(id.toUpperCase(), p[0], p[1] - 26 * unit);
    }
  }

  // Press flashes at the fingertip.
  for (const f of flashes) {
    const age = now - f.t;
    if (age > 450) continue;
    const p = P(f.tip[0], f.tip[1]);
    ctx.beginPath();
    ctx.arc(p[0], p[1], (10 + age / 12) * unit, 0, Math.PI * 2);
    ctx.lineWidth = 3 * unit;
    ctx.strokeStyle = `rgba(61,155,255,${1 - age / 450})`;
    ctx.stroke();
  }
  while (flashes.length && now - flashes[0].t > 2000) flashes.shift();
}

function fitCanvas(cv) {
  const r = cv.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return { w, h, d };
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawKeyboard() {
  const cv = $('kb'), ctx = cv.getContext('2d');
  const { w, h, d } = fitCanvas(cv);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const L = TK.LAYOUT, pad = 10 * d;
  const u = Math.min((w - 2 * pad) / L.width, (h - 2 * pad) / L.height);
  const ox = (w - u * L.width) / 2, oy = (h - u * L.height) / 2;
  roundRect(ctx, ox - pad * 0.7, oy - pad * 0.7, u * L.width + pad * 1.4, u * L.height + pad * 1.4, 10 * d);
  ctx.fillStyle = '#26272b';
  ctx.fill();
  const now = performance.now();
  const hot = new Map();
  for (const f of flashes) if (now - f.t < 420) hot.set(f.key, 1 - (now - f.t) / 420);
  const targets = new Map();
  if (calibrator && calibrator.current) for (const [c, id] of Object.entries(calibrator.current.keys)) targets.set(id, +c);
  L.keys.forEach((k, i) => {
    const g = 0.08 * u;
    const x = ox + k.x * u + g, y = oy + k.y * u + g, kw = k.w * u - 2 * g, kh = k.h * u - 2 * g;
    roundRect(ctx, x, y, kw, kh, 0.12 * u);
    const heat = hot.get(i);
    const tgt = targets.get(k.id);
    ctx.fillStyle = heat ? `rgba(61,155,255,${0.35 + 0.65 * heat})` : '#0e0e10';
    ctx.fill();
    if (tgt !== undefined) {
      ctx.lineWidth = 2.5 * d;
      ctx.strokeStyle = FINGER_COLORS[TK.fingerOf(tgt)];
      ctx.stroke();
    }
    if (k.label) {
      const small = k.label.length > 1 && !/^F\d+$/.test(k.label);
      ctx.fillStyle = heat ? '#fff' : '#e8e8ed';
      ctx.font = `${small ? 500 : 600} ${Math.round(u * (small ? 0.2 : k.label.length > 1 ? 0.24 : 0.36))}px -apple-system, system-ui, sans-serif`;
      if (small) { ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(k.label, x + 0.12 * u, y + kh - 0.1 * u); } else {
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(k.label, x + kw / 2, y + kh / 2);
      }
    }
    if (k.id === 'f' || k.id === 'j') {
      ctx.fillStyle = '#5a5a60';
      ctx.fillRect(x + kw / 2 - 0.12 * u, y + kh - 0.2 * u, 0.24 * u, 0.04 * u);
    }
  });
  // Where each fingertip is over the keyboard.
  if (engine.H && !calibrator) {
    for (const [hand, lm] of [[0, hands.L], [1, hands.R]]) {
      if (!lm) continue;
      for (let f = 0; f < 5; f++) {
        const c = hand * 5 + f, tip = lm[TK.TIP[f]];
        const p = engine.project(tip[0], tip[1]);
        if (!p) continue;
        const off = engine.offsets[c];
        const x = ox + (p[0] - off[0]) * u, y = oy + (p[1] - off[1]) * u;
        if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
        ctx.beginPath();
        ctx.arc(x, y, 0.16 * u, 0, Math.PI * 2);
        ctx.fillStyle = FINGER_COLORS[f];
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.5 * d; ctx.strokeStyle = '#0e0e10'; ctx.stroke();
      }
    }
  }
}

function drawDebug() {
  const cv = $('sigCanvas'), ctx = cv.getContext('2d');
  const { w, h, d } = fitCanvas(cv);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#111114'; ctx.fillRect(0, 0, w, h);
  const now = engine.now || performance.now(), span = 4000;
  const rows = 11, rh = h / rows;
  const X = t => w - ((now - t) / span) * w;
  ctx.font = `${Math.round(10 * d)}px -apple-system, system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  for (let c = 0; c < 10; c++) {
    const y0 = c * rh;
    ctx.fillStyle = c % 2 ? '#141418' : '#18181d';
    ctx.fillRect(0, y0, w, rh);
    const hist = traces[c];
    if (hist.length > 1) {
      let lo = Infinity, hi = -Infinity;
      for (const p of hist) { lo = Math.min(lo, p.s); hi = Math.max(hi, p.s); }
      const rng = Math.max(0.25, hi - lo);
      ctx.beginPath();
      hist.forEach((p, i) => { const x = X(p.t), y = y0 + rh - 3 * d - ((p.s - lo) / rng) * (rh - 6 * d); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = FINGER_COLORS[c % 5]; ctx.lineWidth = 1.5 * d; ctx.stroke();
    }
    for (const ep of engine.episodes) {
      if (ep.code !== c || now - ep.t > span) continue;
      const x = X(ep.t);
      ctx.fillStyle = ep.used || engine.accepted.includes(ep) ? '#ffffff' : ep.cam ? '#8a8a92' : '#44444a';
      ctx.fillRect(x - 1.5 * d, y0 + 2 * d, 3 * d, rh - 4 * d);
    }
    ctx.fillStyle = '#8e8e93';
    ctx.fillText((c < 5 ? 'L ' : 'R ') + TK.FINGERS[c % 5], 4 * d, y0 + 2 * d);
  }
  const y0 = 10 * rh;
  ctx.fillStyle = '#0c0c0f'; ctx.fillRect(0, y0, w, rh);
  const lv = Math.min(1, Math.sqrt(micLevel) * 12);
  ctx.fillStyle = '#2f6f3f'; ctx.fillRect(0, y0 + rh * (1 - lv), 6 * d, rh * lv);
  for (const b of blips) {
    const x = X(b);
    if (x < 0) continue;
    ctx.fillStyle = '#34d17a'; ctx.fillRect(x - 1, y0 + 2 * d, 2 * d, rh - 4 * d);
  }
  while (blips.length && performance.now() - blips[0] > span + 1000) blips.shift();
  ctx.fillStyle = '#8e8e93';
  ctx.fillText(audio ? 'microphone clicks' : 'microphone off', 10 * d, y0 + 2 * d);

  const fps = fpsT.length;
  const offs = engine.offsets.map(o => Math.hypot(o[0], o[1]));
  $('stats').textContent = [
    `${fps} frames/s`, landmarker ? `tracker on ${landmarker.delegate}` : '',
    engine.cal ? `calibration error ${engine.cal.rms.toFixed(2)} keys` : 'not calibrated',
    audio ? `sound to picture delay ${Math.round(engine.lag)} ms` : '',
    `largest drift ${Math.max(...offs).toFixed(2)} keys`,
  ].filter(Boolean).join(' · ');
}

/* --------------------------------------------------------------------- text */

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderText() {
  const g = box.word.length ? box.guess() : [];
  const pend = g.length ? g[0].word : '';
  $('out').innerHTML = esc(box.text) + (pend ? `<span class="pend">${esc(pend)}</span>` : '') + '<span class="caret"></span>';
  $('out').scrollTop = $('out').scrollHeight;
  $('placeholder').hidden = !!(box.text || pend);
  let chips = [];
  if (g.length) chips = g.slice(0, 3).map((c, i) => ({ label: c.word, act: () => pickPending(i) }));
  else if (box.last && box.last.cands.length > 1) {
    chips = box.last.cands.slice(0, 4).map((c, i) => ({ label: c.word, act: () => box.choose(i), on: i === box.last.chosen }));
  }
  const el = $('chips');
  el.innerHTML = chips.map((c, i) => `<button class="chip${c.on ? ' on' : ''}" data-i="${i}">${esc(c.label)}</button>`).join('');
  el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => chips[+b.dataset.i].act()));
}
function pickPending(i) {
  const g = box.guess();
  if (!g[i]) return;
  const taps = box.word;
  box.word = [];
  box.text += box.capitalize(g[i].word) + ' ';
  box.last = { start: box.text.length - g[i].word.length - 1, taps, cands: g, sep: ' ', shown: box.capitalize(g[i].word), chosen: i };
  box.changed();
}

/* ------------------------------------------------------------------- status */

let statusTimer = null;
function status(msg, isError) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('err', !!isError);
  clearTimeout(statusTimer);
}
function setReadyStatus() {
  status(engine.H ? (audio ? 'Typing · camera and microphone' : 'Typing · camera only') : 'Ready to calibrate');
}

/* ------------------------------------------------------------------- start */

async function start() {
  $('bStart').disabled = true;
  S.useMic = $('chkMicStart').checked;
  save();
  try {
    status('Starting the camera…');
    await startCamera(S.camId || undefined);
  } catch (e) {
    $('bStart').disabled = false;
    status(cameraError(e), true);
    return;
  }
  $('startCard').hidden = true;
  if (S.useMic) {
    try { await startMic(); } catch (e) { status('Microphone unavailable, using the camera only.', true); S.useMic = false; }
  }
  try {
    landmarker = await loadTracker();
  } catch (e) {
    status('Could not load the hand tracker: ' + (e && e.message ? e.message : e) + ' Check your internet connection and reload.', true);
    return;
  }
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not supported */ }
  running = true;
  schedule();
  const saved = store.get('cal', null);
  if (saved && saved.width === video.videoWidth && saved.height === video.videoHeight) {
    applyCalibration(saved);
    status('Using your last calibration. If you moved the camera, press Calibrate.');
    setTimeout(setReadyStatus, 5000);
  } else {
    setReadyStatus();
    startCalibration();
  }
  syncSettingsUI();
}
function cameraError(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera access was blocked. Allow the camera for this page in your browser settings, then press Start again.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera was found.';
  if (n === 'NotReadableError') return 'The camera is busy in another app. Close it and press Start again.';
  return (e && e.message) || 'The camera could not start.';
}

/* ----------------------------------------------------------------- controls */

function syncSettingsUI() {
  $('selView').value = S.view;
  $('chkMic').checked = !!audio;
  $('rngMic').value = S.micSens;
  $('rngTap').value = S.tapSens;
  $('chkAuto').checked = S.autocorrect;
  $('rngStrict').value = S.strict;
  $('chkFollow').checked = S.follow;
  $('chkSwap').checked = S.swap;
  $('chkDebug').checked = S.debug;
  $('debugBox').hidden = !S.debug;
}

function bind() {
  $('chkMicStart').checked = S.useMic;
  $('bStart').addEventListener('click', start);
  $('bCal').addEventListener('click', () => { if (running) startCalibration(); });
  $('bCalCancel').addEventListener('click', cancelCalibration);
  $('bCalOk').addEventListener('click', () => { $('calCard').hidden = true; });
  $('bCalAgain').addEventListener('click', startCalibration);
  $('bBack').addEventListener('click', () => box.backspace());
  $('bSpace').addEventListener('click', () => box.commit(' '));
  $('bClear').addEventListener('click', () => box.clear());
  $('bCopy').addEventListener('click', async () => {
    const txt = box.text + (box.word.length ? box.guess()[0].word : '');
    try { await navigator.clipboard.writeText(txt); status('Copied.'); setTimeout(setReadyStatus, 1500); } catch {
      const r = document.createRange(); r.selectNodeContents($('out'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      status('Selected. Use your copy shortcut.');
    }
  });
  $('bSet').addEventListener('click', () => { $('settings').hidden = false; syncSettingsUI(); });
  $('bSetClose').addEventListener('click', () => { $('settings').hidden = true; });
  $('selCam').addEventListener('change', async e => {
    S.camId = e.target.value; save();
    try { await startCamera(S.camId); status('Camera changed. Calibrate again.'); startCalibration(); } catch (err) { status(cameraError(err), true); }
  });
  $('selView').addEventListener('change', e => { S.view = e.target.value; save(); });
  $('chkMic').addEventListener('change', async e => {
    S.useMic = e.target.checked; save();
    if (S.useMic) { try { await startMic(); } catch { status('Microphone unavailable.', true); e.target.checked = false; } } else stopMic();
    setReadyStatus();
  });
  $('rngMic').addEventListener('input', e => { S.micSens = +e.target.value; save(); if (audio) audio.det.sens = S.micSens; });
  $('rngTap').addEventListener('input', e => { S.tapSens = +e.target.value; save(); engine.set({ tapSens: S.tapSens }); });
  $('chkAuto').addEventListener('change', e => { S.autocorrect = e.target.checked; save(); box.autocorrect = S.autocorrect; renderText(); });
  $('rngStrict').addEventListener('input', e => { S.strict = +e.target.value; save(); engine.set({ strict: S.strict }); });
  $('chkFollow').addEventListener('change', e => { S.follow = e.target.checked; save(); engine.set({ follow: S.follow }); });
  $('chkSwap').addEventListener('change', e => { S.swap = e.target.checked; save(); });
  $('chkDebug').addEventListener('change', e => { S.debug = e.target.checked; save(); $('debugBox').hidden = !S.debug; });
  $('bResetDrift').addEventListener('click', () => { engine.offsets.forEach(o => { o[0] = 0; o[1] = 0; }); });
  $('bRecord').addEventListener('click', downloadRecording);
  $('fileReplay').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    $('settings').hidden = true;
    try { await replayFile(f); } catch (err) { status(err.message, true); }
  });
  document.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input,select,textarea')) return;
    if (e.key === 'Backspace') { box.backspace(); e.preventDefault(); }
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && running && 'wakeLock' in navigator) {
      try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
    }
  });
  new ResizeObserver(() => drawKeyboard()).observe($('kb'));
}

bind();
renderText();
drawKeyboard();

// For automated tests and for poking around in the browser console.
window.__tk = {
  engine, box, decoder, S, rec,
  get hands() { return hands; },
  get landmarker() { return landmarker; },
  get calibrating() { return !!calibrator; },
  processHands, applyCalibration, startCalibration, draw,
  stop() { running = false; },
};
