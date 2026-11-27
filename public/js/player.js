import { h, fmtTime, icons } from '/js/common.js';

const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.5, 0.75];

// Custom video player. All public times are in the *original* media timeline;
// the trim window [trimStart, trimEnd] is applied non-destructively here.
export function createPlayer(meta, { onTime } = {}) {
  const video = h('video', { src: `/media/${meta.id}`, preload: 'metadata', playsInline: true, poster: meta.hasThumb ? `/thumb/${meta.id}?${meta.hasThumb}` : undefined });
  const fill = h('div.bar-fill'), buf = h('div.bar-buf'), knob = h('div.bar-knob'), markers = h('div');
  const bar = h('div.bar', { role: 'slider', tabIndex: 0, 'aria-label': 'Seek' }, h('div.bar-track', null, buf, fill, markers, knob));
  const time = h('span.time', null, '0:00 / 0:00');
  const caption = h('div.caption', { hidden: true });
  const btn = (label, icon, onclick) => h('button', { 'aria-label': label, title: label, html: icon, onclick });
  const playBtn = btn('Play', icons.play, () => toggle());
  const muteBtn = btn('Mute', icons.volume, () => { video.muted = !video.muted; });
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: 1, 'aria-label': 'Volume', oninput: () => { video.volume = Number(vol.value); video.muted = false; } });
  const speedBtn = h('button', { 'aria-label': 'Playback speed', title: 'Playback speed', onclick: () => setSpeed(SPEEDS[(SPEEDS.indexOf(video.playbackRate) + 1) % SPEEDS.length]) }, '1×');
  const ccBtn = btn('Captions', icons.cc, () => { ccOn = !ccOn; ccBtn.setAttribute('aria-pressed', String(ccOn)); update(); });
  const pipBtn = btn('Picture in picture', icons.pip, () => (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture()).catch(() => {}));
  const fsBtn = btn('Full screen', icons.full, () => (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()).catch(() => {}));
  const bigPlay = h('button.big-play', { 'aria-label': 'Play', html: icons.play, onclick: () => toggle() });
  const el = h('div.player', null, video, caption, bigPlay,
    h('div.controls', null, bar, h('div.ctrl-row', null, playBtn, time, h('span.grow'), speedBtn, ccBtn, muteBtn, vol, pipBtn, fsBtn)));

  let ccOn = false, lastT = 0, comments = [], reactions = [], transcript = meta.transcript || [];
  let trim = { start: meta.trimStart || 0, end: meta.trimEnd ?? null };
  ccBtn.hidden = !transcript.length;
  if (!document.pictureInPictureEnabled) pipBtn.hidden = true;

  const fullDur = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : meta.duration || 0);
  const A = () => Math.min(trim.start, fullDur());
  const B = () => Math.min(trim.end ?? Infinity, fullDur());
  const span = () => Math.max(0.01, B() - A());
  const pct = (t) => Math.min(100, Math.max(0, ((t - A()) / span()) * 100));

  function toggle() { if (video.paused) { if (video.currentTime >= B() - 0.05) video.currentTime = A(); video.play().catch(() => {}); } else video.pause(); }
  function seek(t) { video.currentTime = Math.min(B(), Math.max(A(), t)); lastT = video.currentTime; update(); }
  function setSpeed(r) { video.playbackRate = r; speedBtn.textContent = r + '×'; }

  function update() {
    const t = video.currentTime;
    fill.style.width = knob.style.left = pct(t) + '%';
    time.textContent = `${fmtTime(t - A())} / ${fmtTime(span())}`;
    if (video.buffered.length) buf.style.width = pct(video.buffered.end(video.buffered.length - 1)) + '%';
    let seg = null;
    for (const s of transcript) { if (s.t <= t) seg = s; else break; }
    const show = ccOn && seg && t - seg.t < 8;
    caption.hidden = !show;
    if (show) caption.textContent = seg.text;
    onTime?.(t, seg);
  }

  function renderMarkers() {
    markers.replaceChildren(
      ...comments.filter((c) => c.t != null && !c.parentId && c.t >= A() && c.t <= B()).map((c) => h('span.marker.c', { style: `left:${pct(c.t)}%`, title: `${c.name}: ${c.text.slice(0, 60)}` })),
      ...reactions.filter((r) => r.t >= A() && r.t <= B()).map((r) => h('span.marker', { style: `left:${pct(r.t)}%` }, r.emoji)));
  }

  function floatEmoji(emoji) {
    const f = h('span.float', { style: `left:${10 + Math.random() * 75}%` }, emoji);
    el.append(f);
    setTimeout(() => f.remove(), 1900);
  }

  video.addEventListener('loadedmetadata', () => {
    // Recordings that were not remuxed report an infinite duration; seeking far ahead makes the browser compute it.
    if (video.duration === Infinity) {
      const fix = () => { if (video.duration !== Infinity) { video.removeEventListener('durationchange', fix); video.currentTime = A(); renderMarkers(); update(); } };
      video.addEventListener('durationchange', fix);
      video.currentTime = 1e101;
    } else if (A() > 0) video.currentTime = A();
    renderMarkers(); update();
  });
  video.addEventListener('timeupdate', () => {
    const t = video.currentTime;
    if (t >= B() && !video.paused && Number.isFinite(B())) { video.pause(); video.currentTime = B(); }
    if (t > lastT && t - lastT < 1.5 && !video.paused) for (const r of reactions) if (r.t > lastT && r.t <= t) floatEmoji(r.emoji);
    lastT = t;
    update();
  });
  video.addEventListener('progress', update);
  const syncPlay = () => {
    el.classList.toggle('playing', !video.paused);
    playBtn.innerHTML = video.paused ? icons.play : icons.pause;
    playBtn.setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
  };
  video.addEventListener('play', syncPlay); video.addEventListener('pause', syncPlay); video.addEventListener('ended', syncPlay);
  video.addEventListener('volumechange', () => { muteBtn.innerHTML = video.muted || !video.volume ? icons.muted : icons.volume; });
  video.addEventListener('click', toggle);

  // scrubbing
  const scrub = (e) => { const r = bar.getBoundingClientRect(); seek(A() + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * span()); };
  bar.addEventListener('pointerdown', (e) => { bar.setPointerCapture(e.pointerId); scrub(e); bar.onpointermove = scrub; });
  bar.addEventListener('pointerup', () => { bar.onpointermove = null; });
  bar.addEventListener('pointercancel', () => { bar.onpointermove = null; });

  // auto-hide controls
  let idle;
  const wake = () => { el.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => el.classList.add('idle'), 2600); };
  el.addEventListener('pointermove', wake); el.addEventListener('pointerdown', wake);

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.metaKey || e.ctrlKey || e.altKey || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName) && t !== bar || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'k') toggle();
    else if (k === 'arrowleft') seek(video.currentTime - 5);
    else if (k === 'arrowright') seek(video.currentTime + 5);
    else if (k === 'f') fsBtn.click();
    else if (k === 'm') muteBtn.click();
    else if (k === 'c' && !ccBtn.hidden) ccBtn.click();
    else return;
    e.preventDefault(); wake();
  });

  return {
    el, video, seek, toggle, floatEmoji,
    get time() { return video.currentTime; },
    get fullDuration() { return fullDur(); },
    setMarkers(c, r) { comments = c || []; reactions = r || []; renderMarkers(); },
    setTrim(start, end) { trim = { start: start || 0, end: end ?? null }; if (video.currentTime < A() || video.currentTime > B()) video.currentTime = A(); renderMarkers(); update(); },
  };
}
