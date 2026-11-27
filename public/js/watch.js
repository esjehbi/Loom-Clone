import { $, api, h, fmtTime, fmtSize, timeAgo, toast, copy, modal, confirmDialog, icons } from '/js/common.js';
import { createPlayer } from '/js/player.js';

const id = location.pathname.split('/').pop();
const app = $('#app');
const shareUrl = `${location.origin}/s/${id}`;
const EMOJI = ['👍', '❤️', '😂', '😮', '🙌', '🎉'];
const store = { get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

let v, owner, player, tab = 'comments', replyTo = null;

init();

async function init() {
  let data;
  try { data = await api(`/api/watch/${id}`); }
  catch (e) { return message(e.status === 404 ? 'This video is unavailable' : 'Something went wrong', e.status === 404 ? 'It may have been deleted or made private by its owner.' : e.message); }
  if (data.locked) return lockScreen(data.title);
  ({ video: v, owner } = data);
  document.title = `${v.title} · Canopy`;
  render();
  if (!owner) {
    let seen = false;
    try { seen = sessionStorage.getItem('seen_' + id); sessionStorage.setItem('seen_' + id, '1'); } catch {}
    if (!seen) api(`/api/watch/${id}/view`, { method: 'POST', body: {} }).then((r) => { v.views = r.views; $('#viewCount').textContent = viewsLabel(); }).catch(() => {});
  }
}

function message(title, text) {
  app.replaceChildren(h('div.lock', null, h('div.empty', { style: 'max-width:460px' }, h('div.light'), h('h2', null, title), h('p', null, text), h('a.btn', { href: '/' }, 'Go to Canopy'))));
}

function lockScreen(title) {
  const pw = h('input.input', { type: 'password', placeholder: 'Password', required: true, autocomplete: 'off' });
  const err = h('div.error', { role: 'alert' });
  app.replaceChildren(h('div.auth', null, h('form.auth-card', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api(`/api/watch/${id}/unlock`, { method: 'POST', body: { password: pw.value } }); init(); }
    catch (ex) { err.textContent = ex.message; }
  } }, h('span.brand', null, h('span.brand-mark'), 'Canopy'), h('h1', null, title), h('p', null, 'This video is password protected.'),
    h('label.field', null, h('span', null, 'Password'), pw), err, h('button.btn.primary.lg', { type: 'submit' }, 'Watch video'))));
  pw.focus();
}

const patch = async (body) => { v = await api(`/api/videos/${id}`, { method: 'PATCH', body }); return v; };

// ---------------------------------------------------------------- page
function render() {
  player = createPlayer(v, { onTime });
  player.setMarkers(v.comments, v.reactions);

  const top = h('header.watch-top', null,
    owner ? h('a.btn.ghost', { href: '/', html: icons.back }, 'Library') : h('a.brand', { href: '/' }, h('span.brand-mark'), 'Canopy'),
    h('span.spacer'),
    owner && h('button.btn', { onclick: openTrim, html: icons.trim }, 'Trim'),
    owner && h('button.btn', { onclick: shareDialog, html: icons.gear }, 'Share settings'),
    (owner || v.allowDownload) && h('a.btn', { href: `/download/${id}`, html: icons.download }, 'Download'),
    owner && h('button.btn.danger.icon', { 'aria-label': 'Delete video', title: 'Delete video', onclick: del, html: icons.trash }),
    h('button.btn.primary', { onclick: () => copy(shareUrl), html: icons.link }, 'Copy link'));

  const title = h('h1.watch-title', null, v.title);
  const desc = h('div.desc', { 'data-placeholder': 'Add a description…' }, v.description || '');
  if (owner) {
    for (const [node, key] of [[title, 'title'], [desc, 'description']]) {
      node.contentEditable = 'plaintext-only';
      if (node.contentEditable !== 'plaintext-only') node.contentEditable = 'true';
      node.spellcheck = false;
      node.addEventListener('keydown', (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && key === 'title')) { e.preventDefault(); node.blur(); } });
      node.addEventListener('blur', async () => {
        const text = node.textContent.trim();
        if (text === (v[key] || '')) return;
        await patch({ [key]: text });
        node.textContent = v[key];
        if (key === 'title') document.title = `${v.title} · Canopy`;
        toast('Saved');
      });
    }
  } else if (!v.description) desc.hidden = true;

  const cta = h('span.cta');
  const main = h('section', null, player.el, h('div', { id: 'trimSlot' }), title,
    h('div.watch-meta', null, h('span', null, timeAgo(v.createdAt)), h('span', { id: 'viewCount' }, viewsLabel()),
      owner && v.privacy === 'private' && h('span', null, '🔒 Only you can view'), owner && v.hasPassword && v.privacy !== 'private' && h('span', null, '🔒 Password protected')),
    h('div.react-bar', null, EMOJI.map((e) => h('button', { 'aria-label': `React ${e}`, onclick: () => react(e) }, e)), cta),
    desc);

  const tabs = [['comments', 'Comments'], ['transcript', 'Transcript'], owner && ['insights', 'Insights']].filter(Boolean);
  const aside = h('aside.aside', null,
    h('div.tabs', { role: 'tablist' }, tabs.map(([key, label]) => h('button', { role: 'tab', 'data-tab': key, 'aria-selected': String(tab === key), onclick: () => { tab = key; renderAside(); } }, label))),
    h('div.tab-body', { id: 'tabBody' }), h('div', { id: 'composer' }));

  app.replaceChildren(top, h('main.watch', null, main, aside));
  renderCta();
  renderAside();
}

const viewsLabel = () => `${v.views} view${v.views === 1 ? '' : 's'}`;

function renderCta() {
  const slot = $('.cta');
  slot.replaceChildren(v.cta ? h('a.btn.primary', { href: v.cta.url, target: '_blank', rel: 'noopener noreferrer' }, v.cta.label) : '');
}

async function react(emoji) {
  player.floatEmoji(emoji);
  try {
    v.reactions = (await api(`/api/watch/${id}/reactions`, { method: 'POST', body: { emoji, t: player.time } })).reactions;
    player.setMarkers(v.comments, v.reactions);
  } catch (e) { toast(e.message); }
}

async function del() {
  if (!await confirmDialog('Delete this video?', 'The video and its comments will be permanently deleted. Anyone with the link will lose access.')) return;
  await api(`/api/videos/${id}`, { method: 'DELETE' });
  location.href = '/';
}

// ---------------------------------------------------------------- side panel
let activeSeg = null;
function onTime(t, seg) {
  const chip = $('#tsChip');
  if (chip) chip.textContent = fmtTime(t - (v.trimStart || 0));
  if (tab === 'transcript' && seg !== activeSeg) {
    activeSeg = seg;
    document.querySelectorAll('.tline').forEach((n) => n.classList.toggle('active', seg && Number(n.dataset.t) === seg.t));
    document.querySelector('.tline.active')?.scrollIntoView({ block: 'nearest' });
  }
}

function renderAside() {
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  const body = $('#tabBody'), composer = $('#composer');
  composer.replaceChildren();
  activeSeg = null;
  const rel = (t) => fmtTime(t - (v.trimStart || 0));
  const tsBtn = (t) => h('button.ts', { title: 'Jump to this moment', onclick: () => player.seek(t) }, rel(t));

  if (tab === 'transcript') {
    body.replaceChildren(...(v.transcript.length
      ? v.transcript.map((s) => h('div.tline', { 'data-t': s.t, onclick: () => player.seek(s.t) }, tsBtn(s.t), h('span', null, s.text)))
      : [h('div.muted-center', null, owner ? 'No transcript for this video. Turn on “Live transcript” before recording to capture one.' : 'No transcript for this video.')]));
    return;
  }

  if (tab === 'insights') {
    const days = {};
    for (const ts of v.viewLog || []) { const d = new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); days[d] = (days[d] || 0) + 1; }
    body.replaceChildren(
      h('div.stat-row', null, [['Views', v.views], ['Comments', v.comments.length], ['Reactions', v.reactions.length]].map(([l, n]) => h('div.stat', null, h('b', null, String(n)), h('span', null, l)))),
      h('p.hint', null, `${fmtTime(v.duration)} long · ${fmtSize(v.size)} · recorded ${new Date(v.createdAt).toLocaleString()}`),
      h('div.label', { style: 'margin:16px 0 6px' }, 'Views by day'),
      ...(Object.keys(days).length ? Object.entries(days).reverse().map(([d, n]) => h('div.comment', { style: 'display:flex;justify-content:space-between' }, h('span', null, d), h('b', null, String(n))))
        : [h('p.hint', null, 'No views yet. Your own visits are not counted.')]));
    return;
  }

  // comments
  if (!v.allowComments && !owner) { body.replaceChildren(h('div.muted-center', null, 'Comments are turned off for this video.')); return; }
  const roots = v.comments.filter((c) => !c.parentId).sort((a, b) => (a.t ?? 1e9) - (b.t ?? 1e9) || a.createdAt - b.createdAt);
  const one = (c, isReply) => h('div.comment' + (isReply ? '.reply' : ''), null,
    h('div.comment-head', null, h('span.avatar', null, (c.name[0] || '?').toUpperCase()), h('b', null, c.name), c.owner && h('span.owner-tag', null, 'Owner'),
      !isReply && c.t != null && tsBtn(c.t), h('span', null, timeAgo(c.createdAt))),
    h('p', null, c.text),
    h('div.comment-actions', null,
      !isReply && h('button.linkbtn', { onclick: () => { replyTo = c; renderAside(); $('#commentText').focus(); } }, 'Reply'),
      owner && h('button.linkbtn', { onclick: async () => { v.comments = (await api(`/api/videos/${id}/comments/${c.id}`, { method: 'DELETE' })).comments; player.setMarkers(v.comments, v.reactions); renderAside(); } }, 'Delete')),
    !isReply && v.comments.filter((r) => r.parentId === c.id).map((r) => one(r, true)));
  body.replaceChildren(...(roots.length ? roots.map((c) => one(c, false)) : [h('div.muted-center', null, 'No comments yet. Be the first to leave one.')]));

  let stamp = true;
  const name = h('input.input', { placeholder: 'Your name', value: store.get('canopy_name'), maxLength: 60, style: 'height:34px', 'aria-label': 'Your name' });
  const text = h('textarea.input', { id: 'commentText', placeholder: replyTo ? 'Write a reply…' : 'Leave a comment…', maxLength: 2000, rows: 2, 'aria-label': 'Comment' });
  const chip = h('button.ts', { id: 'tsChip', type: 'button', title: 'Toggle timestamp', onclick: () => { stamp = !stamp; chip.style.opacity = stamp ? 1 : 0.4; chip.style.textDecoration = stamp ? '' : 'line-through'; } }, rel(player.time));
  const send = async () => {
    if (!text.value.trim()) return;
    store.set('canopy_name', name.value.trim());
    try {
      v.comments = (await api(`/api/watch/${id}/comments`, { method: 'POST', body: { text: text.value, name: name.value, t: stamp && !replyTo ? player.time : null, parentId: replyTo?.id } })).comments;
      replyTo = null;
      player.setMarkers(v.comments, v.reactions);
      renderAside();
    } catch (e) { toast(e.message); }
  };
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); });
  composer.replaceChildren(h('div.composer', null,
    replyTo && h('div.replying', null, h('span', null, `Replying to ${replyTo.name}`), h('button.linkbtn', { onclick: () => { replyTo = null; renderAside(); } }, 'Cancel')),
    !owner && name, text,
    h('div.composer-row', null, !replyTo && h('span.hint', null, 'At'), !replyTo && chip, h('span', { style: 'flex:1' }), h('button.btn.primary.sm', { onclick: send }, replyTo ? 'Reply' : 'Comment'))));
}

// ---------------------------------------------------------------- share settings (owner)
function shareDialog() {
  modal('Share settings', (close) => {
    const embed = `<iframe src="${location.origin}/embed/${id}" width="640" height="360" frameborder="0" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`;
    const copyRow = (label, value, msg) => h('div.field', null, h('span', null, label), h('div.copy-row', null, h('input.input', { value, readOnly: true, onfocus: (e) => e.target.select() }), h('button.btn', { type: 'button', onclick: () => copy(value, msg) }, 'Copy')));
    const privacy = h('select.input', null, new Option('Anyone with the link', 'public'), new Option('Only me', 'private'));
    privacy.value = v.privacy;
    const pw = h('input.input', { type: 'text', autocomplete: 'off', placeholder: v.hasPassword ? 'Password is set — type to replace' : 'No password' });
    const clearPw = h('input', { type: 'checkbox' });
    const comments = h('input', { type: 'checkbox', checked: v.allowComments });
    const downloads = h('input', { type: 'checkbox', checked: v.allowDownload });
    const ctaLabel = h('input.input', { placeholder: 'Button text, e.g. Book a call', value: v.cta?.label || '', maxLength: 40 });
    const ctaUrl = h('input.input', { type: 'url', placeholder: 'https://…', value: v.cta?.url || '' });
    const err = h('div.error', { role: 'alert' });
    return h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const body = { privacy: privacy.value, allowComments: comments.checked, allowDownload: downloads.checked, cta: ctaLabel.value.trim() ? { label: ctaLabel.value, url: ctaUrl.value } : null };
      if (ctaLabel.value.trim() && !/^https?:\/\//i.test(ctaUrl.value.trim())) { err.textContent = 'The button link must start with http:// or https://'; return; }
      if (pw.value) body.password = pw.value; else if (clearPw.checked) body.password = '';
      try { await patch(body); close(); toast('Settings saved'); render(); } catch (ex) { err.textContent = ex.message; }
    } },
      h('div.dlg-body', null,
        copyRow('Link', shareUrl, 'Link copied'), copyRow('Embed code', embed, 'Embed code copied'),
        h('label.field', null, h('span', null, 'Who can watch'), privacy),
        h('label.field', null, h('span', null, 'Password'), pw),
        v.hasPassword && h('label.switch', null, h('span', null, 'Remove password'), clearPw),
        h('label.switch', null, h('span', null, 'Allow comments'), comments),
        h('label.switch', null, h('span', null, 'Allow viewers to download'), downloads),
        h('div.field', { style: 'margin-top:8px' }, h('span', null, 'Call-to-action button (optional)'), ctaLabel, ctaUrl), err),
      h('div.dlg-foot', null, h('button.btn', { type: 'button', onclick: () => close() }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, 'Save')));
  }, { wide: true });
}

// ---------------------------------------------------------------- trim (owner, non-destructive)
function openTrim() {
  const slot = $('#trimSlot');
  if (slot.firstChild) return;
  const D = player.fullDuration || v.duration;
  if (!D) return toast('Video is still loading');
  let a = v.trimStart || 0, b = v.trimEnd ?? D;
  player.video.pause();
  player.setTrim(0, null);

  const keep = h('div.trim-keep'), shadeL = h('div.trim-shade', { style: 'left:0;border-radius:8px 0 0 8px' }), shadeR = h('div.trim-shade', { style: 'right:0;border-radius:0 8px 8px 0' });
  const hA = h('button.trim-handle', { 'aria-label': 'Trim start' }), hB = h('button.trim-handle', { 'aria-label': 'Trim end' }), head = h('div.trim-play');
  const track = h('div.trim-track', null, shadeL, shadeR, keep, head, hA, hB);
  const label = h('span.hint');
  const draw = () => {
    const pa = (a / D) * 100, pb = (b / D) * 100;
    hA.style.left = pa + '%'; hB.style.left = pb + '%';
    keep.style.left = pa + '%'; keep.style.width = pb - pa + '%';
    shadeL.style.width = pa + '%'; shadeR.style.width = 100 - pb + '%';
    label.textContent = `Keeping ${fmtTime(a)} – ${fmtTime(b)} (${fmtTime(b - a)} of ${fmtTime(D)})`;
  };
  const drag = (handle, set) => {
    const at = (e) => { const r = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * D; };
    handle.addEventListener('pointerdown', (e) => { handle.setPointerCapture(e.pointerId); handle.onpointermove = (ev) => { set(at(ev)); draw(); }; });
    handle.addEventListener('pointerup', () => { handle.onpointermove = null; });
    handle.addEventListener('keydown', (e) => { const step = e.key === 'ArrowLeft' ? -0.5 : e.key === 'ArrowRight' ? 0.5 : 0; if (step) { set((handle === hA ? a : b) + step); draw(); } });
  };
  drag(hA, (t) => { a = Math.max(0, Math.min(t, b - 0.5)); player.video.currentTime = a; });
  drag(hB, (t) => { b = Math.min(D, Math.max(t, a + 0.5)); player.video.currentTime = b; });
  const onT = () => { head.style.left = (player.time / D) * 100 + '%'; };
  player.video.addEventListener('timeupdate', onT);

  const close = () => { player.video.removeEventListener('timeupdate', onT); slot.replaceChildren(); player.setTrim(v.trimStart, v.trimEnd); };
  const saveTrim = async (start, end) => {
    try { await patch({ trimStart: start, trimEnd: end }); toast(start || end != null ? 'Trim saved' : 'Trim removed'); close(); }
    catch (e) { toast(e.message); }
  };
  slot.append(h('div.trim', null,
    h('div.trim-head', null, h('b', null, 'Trim video'), label,
      h('button.btn.sm', { onclick: () => { player.setTrim(a, b); player.seek(a); player.video.play(); } }, 'Preview'),
      h('button.btn.sm', { onclick: () => saveTrim(0, null) }, 'Reset'),
      h('button.btn.sm', { onclick: close }, 'Cancel'),
      h('button.btn.primary.sm', { onclick: () => saveTrim(a, b >= D - 0.05 ? null : b) }, 'Save trim')),
    track,
    h('p.hint', { style: 'margin:10px 0 0' }, 'Drag the handles to cut the start or end. Trimming hides those parts for viewers; the original file is kept, so you can undo it any time.')));
  draw(); onT();
}
