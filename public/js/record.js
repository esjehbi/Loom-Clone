import { $, $$, api, upload, fmtTime, icons, toast } from '/js/common.js';

const el = {
  stage: $('#stage'), placeholder: $('#placeholder'), cam: $('#camPreview'), screen: $('#screenPreview'), canvas: $('#canvas'),
  status: $('#status'), clock: $('#clock'), countdown: $('#countdown'), caption: $('#liveCaption'), notice: $('#notice'), hint: $('#stageHint'),
  setup: $('#setup'), live: $('#live'), saving: $('#saving'),
};
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

const s = {
  mode: 'both',            // both | screen | cam
  phase: 'setup',          // setup | countdown | recording | paused | saving
  camStream: null, micStream: null, screenStream: null,
  audioCtx: null, micGain: null, analyser: null, dest: null,
  recorder: null, chunks: [], mime: '',
  elapsedMs: 0, lastTick: 0, clockTimer: null,
  ticker: null, bubble: { x: 0.14, y: 0.8 },
  transcript: [], recog: null, thumb: null, blob: null, pip: null, videoId: null,
};

// ---------------------------------------------------------------- setup UI
const modeLabels = { both: icons.both + 'Screen + Cam', screen: icons.screen + 'Screen', cam: icons.camera + 'Camera' };
$$('#modeSeg button').forEach((b) => {
  b.innerHTML = modeLabels[b.dataset.mode];
  b.addEventListener('click', () => setMode(b.dataset.mode));
});
el.placeholder.innerHTML = icons.screen + '<div>Your recording preview appears here</div>';

const canScreen = !!navigator.mediaDevices?.getDisplayMedia;
if (!window.isSecureContext || !navigator.mediaDevices) {
  notice('Recording needs a secure page. Open Canopy at http://localhost or over HTTPS.');
  $('#startBtn').disabled = true;
} else if (!canScreen) {
  notice('This browser cannot capture the screen (most phones can’t). Camera-only recording still works.');
  s.mode = 'cam';
  $$('#modeSeg button').forEach((b) => { if (b.dataset.mode !== 'cam') b.disabled = true; });
}
if (!SR) $('#captionRow').hidden = true;

function notice(msg) { el.notice.textContent = msg; el.notice.hidden = !msg; }

function setMode(mode) {
  s.mode = mode;
  $$('#modeSeg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('#camField').hidden = mode === 'screen';
  $('#sizeField').hidden = mode !== 'both';
  $('#sysAudioRow').hidden = mode === 'cam';
  el.hint.textContent = mode === 'both' ? 'Your camera appears as a bubble over the screen. Drag it anywhere, even while recording.'
    : mode === 'screen' ? 'You will choose a screen, window or tab after pressing Start.' : '';
  refreshInputs();
}

async function refreshInputs() {
  if (s.phase !== 'setup' || !navigator.mediaDevices) return;
  const wantCam = s.mode !== 'screen';
  const camId = $('#camSel').value, micId = $('#micSel').value;
  stopStream(s.camStream); s.camStream = null;
  stopStream(s.micStream); s.micStream = null;
  notice('');
  if (micId !== 'none') {
    try { s.micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: micId ? { exact: micId } : undefined, echoCancellation: true, noiseSuppression: true } }); }
    catch { notice('Microphone unavailable — check your browser’s permission for this site. You can still record without sound.'); }
  }
  if (wantCam && camId !== 'none') {
    const h = Number($('#quality').value);
    try { s.camStream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: camId ? { exact: camId } : undefined, width: { ideal: h * 16 / 9 }, height: { ideal: h }, frameRate: { ideal: 30 } } }); }
    catch { notice(s.mode === 'cam' ? 'Camera unavailable — check your browser’s permission for this site.' : 'Camera unavailable — recording will continue with the screen only.'); }
  }
  el.cam.srcObject = s.camStream;
  await fillDevices();
  setupMeter();
  showStage();
}

async function fillDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const fill = (sel, kind, stream, noneLabel) => {
    const current = stream?.getTracks()[0]?.getSettings().deviceId || (sel.value === 'none' ? 'none' : '');
    sel.replaceChildren(...devices.filter((d) => d.kind === kind && d.deviceId).map((d, i) => new Option(d.label || `${kind === 'videoinput' ? 'Camera' : 'Microphone'} ${i + 1}`, d.deviceId)), new Option(noneLabel, 'none'));
    if ([...sel.options].some((o) => o.value === current)) sel.value = current;
    else if (!stream) sel.value = 'none';
  };
  fill($('#camSel'), 'videoinput', s.camStream, 'No camera');
  fill($('#micSel'), 'audioinput', s.micStream, 'No microphone');
}
$('#camSel').addEventListener('change', refreshInputs);
$('#micSel').addEventListener('change', refreshInputs);
$('#quality').addEventListener('change', refreshInputs);

function showStage() {
  const recording = s.phase !== 'setup';
  const composite = recording && s.mode === 'both' && s.screenStream && s.camStream;
  const showScreen = recording && s.screenStream && !composite;
  const showCam = !composite && !showScreen && !!s.camStream && s.mode !== 'screen';
  el.canvas.hidden = !composite;
  el.screen.hidden = !showScreen;
  el.cam.hidden = !showCam;
  el.placeholder.hidden = composite || showScreen || showCam;
}

function stopStream(stream) { stream?.getTracks().forEach((t) => t.stop()); }

// ---------------------------------------------------------------- audio
function setupMeter() {
  s.audioCtx?.close().catch(() => {});
  s.audioCtx = null; s.analyser = null;
  if (!s.micStream) return;
  s.audioCtx = new AudioContext();
  s.analyser = s.audioCtx.createAnalyser();
  s.analyser.fftSize = 512;
  s.micGain = s.audioCtx.createGain();
  s.audioCtx.createMediaStreamSource(s.micStream).connect(s.micGain);
  s.micGain.connect(s.analyser);
}
const meterBuf = new Uint8Array(512);
setInterval(() => {
  let level = 0;
  if (s.analyser) {
    s.analyser.getByteTimeDomainData(meterBuf);
    let peak = 0;
    for (const v of meterBuf) peak = Math.max(peak, Math.abs(v - 128));
    level = Math.min(100, (peak / 128) * 160);
  }
  $('#meter').style.width = $('#meter2').style.width = level + '%';
}, 80);

// Mix microphone and system audio into a single track for the recorder.
function buildAudioTrack() {
  const sysTracks = s.screenStream?.getAudioTracks() || [];
  if (!s.micStream && !sysTracks.length) return null;
  if (!s.audioCtx) s.audioCtx = new AudioContext();
  s.audioCtx.resume();
  s.dest = s.audioCtx.createMediaStreamDestination();
  if (s.micGain) s.micGain.connect(s.dest);
  if (sysTracks.length) s.audioCtx.createMediaStreamSource(new MediaStream(sysTracks)).connect(s.dest);
  return s.dest.stream.getAudioTracks()[0];
}
$('#micOn').addEventListener('change', (e) => { if (s.micGain) s.micGain.gain.value = e.target.checked ? 1 : 0; });

// ---------------------------------------------------------------- compositing (screen + camera bubble)
// A worker timer keeps drawing while this tab is in the background, where requestAnimationFrame stops.
function startTicker(fn) {
  const src = 'let t=setInterval(()=>postMessage(0),33);onmessage=()=>{clearInterval(t);close()}';
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  w.onmessage = fn;
  return { stop: () => w.postMessage(0) };
}

function bubbleGeometry() {
  const c = el.canvas;
  const r = (Math.min(c.width, c.height) * Number($('#bubbleSize').value)) / 2;
  const x = Math.min(c.width - r - 8, Math.max(r + 8, s.bubble.x * c.width));
  const y = Math.min(c.height - r - 8, Math.max(r + 8, s.bubble.y * c.height));
  return { x, y, r };
}

function drawComposite() {
  const c = el.canvas, g = c.getContext('2d');
  if (el.screen.videoWidth) g.drawImage(el.screen, 0, 0, c.width, c.height);
  else { g.fillStyle = '#04170f'; g.fillRect(0, 0, c.width, c.height); }
  const v = el.cam;
  if (!v.videoWidth) return;
  const { x, y, r } = bubbleGeometry();
  const side = Math.min(v.videoWidth, v.videoHeight);
  g.save();
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.closePath();
  g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = r * 0.25; g.fillStyle = '#000'; g.fill();
  g.shadowColor = 'transparent';
  g.clip();
  g.translate(x, y); g.scale(-1, 1); // mirror, like a selfie view
  g.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, -r, -r, r * 2, r * 2);
  g.restore();
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  g.lineWidth = Math.max(3, r * 0.045); g.strokeStyle = '#3ee37f'; g.stroke();
}

// Drag the bubble on the preview.
let dragging = null;
const canvasPoint = (e) => {
  const rect = el.canvas.getBoundingClientRect(), c = el.canvas;
  const scale = Math.min(rect.width / c.width, rect.height / c.height);
  const ox = (rect.width - c.width * scale) / 2, oy = (rect.height - c.height * scale) / 2;
  return { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale };
};
el.canvas.addEventListener('pointerdown', (e) => {
  const p = canvasPoint(e), b = bubbleGeometry();
  if (Math.hypot(p.x - b.x, p.y - b.y) > b.r) return;
  dragging = { dx: p.x - b.x, dy: p.y - b.y };
  el.canvas.setPointerCapture(e.pointerId);
});
el.canvas.addEventListener('pointermove', (e) => {
  const p = canvasPoint(e);
  if (!dragging) { const b = bubbleGeometry(); el.canvas.style.cursor = Math.hypot(p.x - b.x, p.y - b.y) <= b.r ? 'grab' : ''; return; }
  s.bubble.x = (p.x - dragging.dx) / el.canvas.width;
  s.bubble.y = (p.y - dragging.dy) / el.canvas.height;
});
el.canvas.addEventListener('pointerup', () => { dragging = null; });

// ---------------------------------------------------------------- recording lifecycle
function pickMime() {
  const options = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  return options.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function setPhase(phase) {
  s.phase = phase;
  el.setup.hidden = phase !== 'setup';
  el.live.hidden = !['countdown', 'recording', 'paused'].includes(phase);
  el.saving.hidden = phase !== 'saving';
  el.status.hidden = !['recording', 'paused'].includes(phase);
  el.stage.classList.toggle('paused', phase === 'paused');
  $('#liveTitle').textContent = phase === 'paused' ? 'Paused' : phase === 'countdown' ? 'Get ready…' : 'Recording';
  $('#pauseBtn').textContent = phase === 'paused' ? 'Resume' : 'Pause';
  $('#pauseBtn').disabled = $('#stopBtn').disabled = $('#restartBtn').disabled = phase === 'countdown';
  $('#backBtn').hidden = phase !== 'setup';
  $('#liveHint').hidden = s.mode === 'cam';
  showStage();
  syncPip();
}

async function start() {
  notice('');
  const height = Number($('#quality').value);
  if (s.mode !== 'cam') {
    try {
      s.screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30 }, height: { ideal: height } },
        audio: $('#sysAudio').checked,
      });
    } catch (e) {
      if (e.name !== 'NotAllowedError') notice('Could not start screen capture: ' + e.message);
      return;
    }
    el.screen.srcObject = s.screenStream;
    s.screenStream.getVideoTracks()[0].addEventListener('ended', () => { if (['recording', 'paused'].includes(s.phase)) finish(); else if (s.phase === 'countdown') cancel(); });
    await el.screen.play().catch(() => {});
  } else if (!s.camStream) {
    notice('No camera available to record.');
    return;
  }
  if ('documentPictureInPicture' in window) { $('#popBtn').hidden = false; openPip(true); }
  await beginTake();
}

async function beginTake() {
  setPhase('countdown');
  if ($('#useCountdown').checked) {
    el.countdown.hidden = false;
    for (let n = 3; n > 0; n--) {
      el.countdown.textContent = n;
      syncPip(n);
      await new Promise((r) => setTimeout(r, 1000));
      if (s.phase !== 'countdown') { el.countdown.hidden = true; return; }
    }
    el.countdown.hidden = true;
  }

  // Video source: composited canvas, raw screen, or raw camera.
  let videoTrack;
  if (s.mode === 'both' && s.camStream && s.screenStream) {
    const st = s.screenStream.getVideoTracks()[0].getSettings();
    const maxH = Number($('#quality').value);
    const scale = Math.min(1, maxH / (st.height || maxH));
    el.canvas.width = Math.round(((st.width || 1280) * scale) / 2) * 2;
    el.canvas.height = Math.round(((st.height || 720) * scale) / 2) * 2;
    drawComposite();
    s.ticker = startTicker(drawComposite);
    videoTrack = el.canvas.captureStream(30).getVideoTracks()[0];
  } else {
    videoTrack = (s.screenStream || s.camStream).getVideoTracks()[0];
  }
  const tracks = [videoTrack];
  const audio = buildAudioTrack();
  if (audio) tracks.push(audio);

  s.mime = pickMime();
  s.chunks = []; s.transcript = []; s.thumb = null; s.elapsedMs = 0;
  s.recorder = new MediaRecorder(new MediaStream(tracks), {
    mimeType: s.mime || undefined,
    videoBitsPerSecond: Number($('#quality').value) >= 1080 ? 5_000_000 : 2_500_000,
    audioBitsPerSecond: 128_000,
  });
  s.recorder.ondataavailable = (e) => { if (e.data.size) s.chunks.push(e.data); };
  s.recorder.start(1000);
  s.lastTick = performance.now();
  s.clockTimer = setInterval(tick, 250);
  setPhase('recording');
  startCaptions();
  setTimeout(grabThumb, 1200);
}

function tick() {
  const now = performance.now();
  if (s.phase === 'recording') s.elapsedMs += now - s.lastTick;
  s.lastTick = now;
  el.clock.textContent = fmtTime(s.elapsedMs / 1000);
  syncPip();
}

function grabThumb() {
  if (!['recording', 'paused'].includes(s.phase)) return;
  const src = !el.canvas.hidden ? el.canvas : s.screenStream ? el.screen : el.cam;
  const w = src.videoWidth || src.width, h = src.videoHeight || src.height;
  if (!w || !h) return;
  const c = document.createElement('canvas');
  c.width = 640; c.height = Math.round((640 * h) / w);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  c.toBlob((b) => { s.thumb = b; }, 'image/jpeg', 0.8);
}

function togglePause() {
  if (s.phase === 'recording') { s.recorder.pause(); stopCaptions(); setPhase('paused'); }
  else if (s.phase === 'paused') { s.lastTick = performance.now(); s.recorder.resume(); setPhase('recording'); startCaptions(); }
}

function stopRecorder() {
  return new Promise((resolve) => {
    clearInterval(s.clockTimer);
    stopCaptions();
    s.ticker?.stop(); s.ticker = null;
    const rec = s.recorder;
    s.recorder = null;
    if (!rec || rec.state === 'inactive') return resolve();
    rec.onstop = resolve;
    rec.stop();
  });
}

function releaseScreen() {
  stopStream(s.screenStream); s.screenStream = null;
  el.screen.srcObject = null;
  closePip();
}

async function restart() {
  if (!['recording', 'paused'].includes(s.phase)) return;
  s.phase = 'restarting';
  await stopRecorder();
  await beginTake();
}

async function cancel() {
  s.phase = 'cancelling';
  await stopRecorder();
  s.chunks = [];
  releaseScreen();
  setPhase('setup');
  refreshInputs();
}

async function finish() {
  if (!['recording', 'paused'].includes(s.phase)) return;
  if (!s.thumb) grabThumb();
  const duration = s.elapsedMs / 1000;
  s.phase = 'finishing';
  await stopRecorder();
  releaseScreen();
  stopStream(s.camStream); stopStream(s.micStream);
  s.camStream = s.micStream = null;
  el.cam.srcObject = null;
  s.blob = new Blob(s.chunks, { type: (s.mime || 'video/webm').split(';')[0] });
  s.chunks = [];
  s.duration = duration;
  $('#titleInput').value = 'Recording — ' + new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  setPhase('saving');
  window.focus();
  save();
}

async function save() {
  $('#failActions').hidden = true;
  $('#savingTitle').textContent = 'Saving your recording…';
  $('#savingHint').textContent = 'Uploading — keep this tab open.';
  const fill = $('#upFill');
  fill.style.width = '0';
  try {
    if (!s.blob.size) throw new Error('Nothing was recorded.');
    if (!s.videoId) {
      const folderId = new URLSearchParams(location.search).get('folder');
      s.videoId = (await api('/api/videos', { method: 'POST', body: { title: $('#titleInput').value, duration: s.duration, transcript: s.transcript, folderId } })).id;
    }
    await upload(`/api/videos/${s.videoId}/media`, s.blob, s.blob.type, (p) => {
      fill.style.width = (p * 100).toFixed(1) + '%';
      if (p === 1) $('#savingHint').textContent = 'Processing…';
    });
    if (s.thumb) await upload(`/api/videos/${s.videoId}/thumb`, s.thumb, 'image/jpeg').catch(() => {});
    await api(`/api/videos/${s.videoId}`, { method: 'PATCH', body: { title: $('#titleInput').value } }).catch(() => {});
    s.phase = 'done';
    location.href = `/s/${s.videoId}`;
  } catch (e) {
    $('#savingTitle').textContent = 'Upload failed';
    $('#savingHint').textContent = e.message + ' Your recording is still safe in this tab.';
    $('#failActions').hidden = false;
  }
}

$('#startBtn').addEventListener('click', start);
$('#pauseBtn').addEventListener('click', togglePause);
$('#stopBtn').addEventListener('click', finish);
$('#restartBtn').addEventListener('click', restart);
$('#cancelBtn').addEventListener('click', cancel);
$('#retryBtn').addEventListener('click', save);
$('#saveLocalBtn').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(s.blob);
  a.download = ($('#titleInput').value || 'recording').replace(/[^\w\- ]+/g, '') + (s.blob.type.includes('mp4') ? '.mp4' : '.webm');
  a.click();
});
window.addEventListener('beforeunload', (e) => { if (['recording', 'paused', 'saving', 'countdown'].includes(s.phase)) e.preventDefault(); });

// ---------------------------------------------------------------- live transcript (optional)
function startCaptions() {
  if (!SR || !$('#useCaptions').checked || !s.micStream || !$('#micOn').checked) return;
  const r = new SR();
  r.continuous = true; r.interimResults = true; r.lang = navigator.language || 'en-US';
  const starts = {};
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i], text = res[0].transcript.trim();
      if (starts[i] == null) starts[i] = Math.max(0, s.elapsedMs / 1000 - 1);
      if (res.isFinal) { if (text) s.transcript.push({ t: Math.round(starts[i] * 10) / 10, text }); }
      else interim += text + ' ';
    }
    el.caption.textContent = interim || s.transcript.at(-1)?.text || '';
    el.caption.hidden = !el.caption.textContent;
  };
  r.onend = () => { if (s.recog === r && s.phase === 'recording') { try { r.start(); } catch {} } };
  r.onerror = (e) => { if (['not-allowed', 'service-not-allowed'].includes(e.error)) { s.recog = null; toast('Live transcript is unavailable in this browser'); } };
  s.recog = r;
  try { r.start(); } catch {}
}
function stopCaptions() {
  const r = s.recog;
  s.recog = null;
  el.caption.hidden = true;
  try { r?.stop(); } catch {}
}

// ---------------------------------------------------------------- floating controls (Document Picture-in-Picture)
async function openPip(silent) {
  if (!('documentPictureInPicture' in window) || s.pip) return;
  try {
    const win = await window.documentPictureInPicture.requestWindow({ width: 300, height: 96 });
    win.document.body.innerHTML = `
      <style>
        body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;gap:10px;background:#072b1f;color:#fff;font:600 15px system-ui,sans-serif}
        #dot{width:10px;height:10px;border-radius:50%;background:#d8362b}
        #time{font-variant-numeric:tabular-nums;min-width:48px}
        button{border:0;border-radius:99px;height:36px;padding:0 14px;font:inherit;cursor:pointer;color:#fff;background:#0f5a3c}
        #stop{background:#d8362b}
      </style>
      <span id="dot"></span><span id="time">0:00</span><button id="pause">Pause</button><button id="stop">Finish</button>`;
    win.document.getElementById('pause').onclick = togglePause;
    win.document.getElementById('stop').onclick = finish;
    win.addEventListener('pagehide', () => { s.pip = null; });
    s.pip = win;
    syncPip();
  } catch { if (!silent) toast('Floating controls are not available'); }
}
function syncPip(count) {
  const d = s.pip?.document;
  if (!d) return;
  d.getElementById('time').textContent = count ? `Starting in ${count}` : fmtTime(s.elapsedMs / 1000);
  d.getElementById('pause').textContent = s.phase === 'paused' ? 'Resume' : 'Pause';
  d.getElementById('dot').style.background = s.phase === 'paused' ? '#f0b429' : '#d8362b';
  d.getElementById('pause').disabled = d.getElementById('stop').disabled = s.phase === 'countdown';
}
function closePip() { try { s.pip?.close(); } catch {} s.pip = null; }
$('#popBtn').addEventListener('click', () => openPip(false));

setMode(s.mode);
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (s.phase === 'setup') fillDevices(); });
