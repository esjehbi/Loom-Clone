import { $, api, upload, h, fmtTime, timeAgo, toast, copy, menu, modal, promptDialog, confirmDialog, icons } from '/js/common.js';

const state = { videos: [], folders: [], view: 'library', query: '' }; // view: 'library' | 'archive' | folder id

$('#searchIcon').innerHTML = icons.search;
$('#uploadBtn').innerHTML = icons.upload + 'Upload';
$('.btn.record').innerHTML = icons.record + 'New recording';

async function load() {
  try {
    Object.assign(state, await api('/api/videos'));
  } catch (e) {
    if (e.status === 401) return location.replace('/login');
    throw e;
  }
  if (!['library', 'archive'].includes(state.view) && !state.folders.some((f) => f.id === state.view)) state.view = 'library';
  render();
}

const shareUrl = (id) => `${location.origin}/s/${id}`;
const playLength = (v) => (v.trimEnd ?? v.duration) - (v.trimStart || 0);

function visible() {
  const q = state.query.toLowerCase();
  return state.videos.filter((v) => {
    if (q && !v.title.toLowerCase().includes(q)) return false;
    if (state.view === 'archive') return v.archived;
    if (v.archived) return false;
    return state.view === 'library' || v.folderId === state.view;
  });
}

function render() {
  renderSide();
  const folder = state.folders.find((f) => f.id === state.view);
  $('#heading').textContent = folder ? folder.name : state.view === 'archive' ? 'Archive' : 'Library';
  $('.topbar .btn.record').href = folder ? `/record?folder=${folder.id}` : '/record';
  const list = visible();
  const content = $('#content');
  content.replaceChildren();
  if (!list.length) {
    const searching = !!state.query;
    content.append(h('div.empty', null, h('div.light'),
      h('h2', null, searching ? 'No videos match your search' : state.view === 'archive' ? 'Nothing archived' : folder ? 'This folder is empty' : 'Record your first video'),
      h('p', null, searching ? 'Try a different title.' : state.view === 'archive' ? 'Archived videos stay shareable but are kept out of your library.' : 'Capture your screen, your camera, or both — then share it with a link.'),
      !searching && state.view !== 'archive' && h('a.btn.record.lg', { href: '/record', html: icons.record + 'New recording' })));
    return;
  }
  content.append(h('div.grid', null, list.map(card)));
}

function card(v) {
  const kebab = h('button.kebab', { 'aria-label': `Options for ${v.title}`, onclick: () => videoMenu(kebab, v) }, '⋯');
  return h('article.card', null,
    h('a.thumb', { href: `/s/${v.id}` },
      v.hasThumb && h('img', { src: `/thumb/${v.id}?${v.hasThumb}`, alt: '', loading: 'lazy' }),
      (v.privacy === 'private' || v.hasPassword) && h('span.badge.tl', { html: icons.lock + (v.privacy === 'private' ? 'Private' : 'Password') }),
      h('span.badge', null, fmtTime(playLength(v)))),
    h('div.card-body', null,
      h('a.card-title', { href: `/s/${v.id}`, title: v.title }, v.title),
      kebab,
      h('div.card-meta', null,
        h('span', null, timeAgo(v.createdAt)),
        h('span', { html: icons.eye + v.views, title: 'Views' }),
        h('span', { html: icons.chat + v.comments, title: 'Comments' }))));
}

function videoMenu(anchor, v) {
  const patch = async (body, msg) => { await api(`/api/videos/${v.id}`, { method: 'PATCH', body }); if (msg) toast(msg); load(); };
  menu(anchor, [
    { label: 'Copy link', onclick: () => copy(shareUrl(v.id)) },
    { label: 'Rename', onclick: async () => { const t = await promptDialog('Rename video', { label: 'Title', value: v.title }); if (t) patch({ title: t }); } },
    { label: 'Move to folder…', onclick: () => moveDialog(v) },
    { label: 'Download', onclick: () => { location.href = `/download/${v.id}`; } },
    { label: v.archived ? 'Restore from archive' : 'Archive', onclick: () => patch({ archived: !v.archived }, v.archived ? 'Restored' : 'Archived') },
    'hr',
    { label: 'Delete', danger: true, onclick: async () => {
      if (await confirmDialog('Delete this video?', `"${v.title}" and its comments will be permanently deleted. Anyone with the link will lose access.`)) {
        await api(`/api/videos/${v.id}`, { method: 'DELETE' }); toast('Deleted'); load();
      } } },
  ]);
}

function moveDialog(v) {
  modal('Move to folder', (close) => {
    const pick = async (folderId) => { await api(`/api/videos/${v.id}`, { method: 'PATCH', body: { folderId } }); close(); toast('Moved'); load(); };
    const row = (label, id) => h('button.btn', { style: 'width:100%;justify-content:flex-start;margin-bottom:8px', disabled: v.folderId === id, onclick: () => pick(id), html: icons.folder }, label);
    return h('div.dlg-body', { style: 'padding-bottom:18px' }, row('No folder', null), state.folders.map((f) => row(f.name, f.id)),
      !state.folders.length && h('p.hint', null, 'Create a folder from the sidebar first.'));
  });
}

function renderSide() {
  const live = state.videos.filter((v) => !v.archived);
  const item = (view, icon, name, count, extra) => h('button.side-item', {
    'aria-current': String(state.view === view), onclick: () => { state.view = view; render(); },
  }, h('span', { html: icon, style: 'display:contents' }), h('span.name', null, name), extra || h('span.count', null, String(count)));

  $('#side').replaceChildren(...[
    h('a.brand', { href: '/' }, h('span.brand-mark'), 'Canopy'),
    item('library', icons.library, 'Library', live.length),
    item('archive', icons.archive, 'Archive', state.videos.length - live.length),
    h('div.side-head', null, 'Folders', h('button', { 'aria-label': 'New folder', title: 'New folder', onclick: newFolder }, '+')),
    state.folders.map((f) => {
      const more = h('span.more', { role: 'button', tabIndex: 0, 'aria-label': `Options for folder ${f.name}`, onclick: (e) => { e.stopPropagation(); folderMenu(more, f); } }, '⋯');
      return item(f.id, icons.folder, f.name, 0, more);
    }),
    !state.folders.length && h('div.hint', { style: 'padding:2px 10px;color:#86a595' }, 'No folders yet'),
    h('div.side-foot', null,
      h('button.side-item', { onclick: changePassword, html: icons.lock }, 'Change password'),
      h('button.side-item', { onclick: async () => { await api('/api/logout', { method: 'POST', body: {} }); location.replace('/login'); }, html: icons.back }, 'Sign out'))].flat().filter(Boolean));
}

async function newFolder() {
  const name = await promptDialog('New folder', { label: 'Folder name', action: 'Create' });
  if (!name) return;
  const f = await api('/api/folders', { method: 'POST', body: { name } });
  state.view = f.id;
  load();
}

function folderMenu(anchor, f) {
  menu(anchor, [
    { label: 'Rename', onclick: async () => { const name = await promptDialog('Rename folder', { label: 'Folder name', value: f.name }); if (name) { await api(`/api/folders/${f.id}`, { method: 'PATCH', body: { name } }); load(); } } },
    { label: 'Delete folder', danger: true, onclick: async () => {
      if (await confirmDialog('Delete this folder?', 'Videos inside it are kept and moved back to your library.')) { await api(`/api/folders/${f.id}`, { method: 'DELETE' }); load(); }
    } },
  ]);
}

function changePassword() {
  modal('Change password', (close) => {
    const cur = h('input.input', { type: 'password', autocomplete: 'current-password', required: true });
    const next = h('input.input', { type: 'password', autocomplete: 'new-password', required: true, minLength: 8 });
    const err = h('div.error', { role: 'alert' });
    return h('form', { onsubmit: async (e) => {
      e.preventDefault();
      try { await api('/api/password', { method: 'POST', body: { current: cur.value, next: next.value } }); close(); toast('Password changed'); }
      catch (ex) { err.textContent = ex.message; }
    } },
      h('div.dlg-body', null, h('label.field', null, h('span', null, 'Current password'), cur), h('label.field', null, h('span', null, 'New password (8+ characters)'), next), err),
      h('div.dlg-foot', null, h('button.btn', { type: 'button', onclick: () => close() }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, 'Change password')));
  });
}

// ---- upload an existing video file
$('#uploadBtn').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const type = file.type || (/\.mp4$/i.test(file.name) ? 'video/mp4' : /\.mov$/i.test(file.name) ? 'video/quicktime' : 'video/webm');
  const fill = h('i');
  const label = h('b', null, 'Uploading…');
  const bar = h('div.upload-bar', { role: 'status' }, label, h('div.hint', null, file.name), h('div.progress', null, fill));
  document.body.append(bar);
  try {
    const probe = await probeFile(file);
    const { id } = await api('/api/videos', { method: 'POST', body: { title: file.name.replace(/\.[^.]+$/, ''), duration: probe.duration, folderId: state.folders.some((f) => f.id === state.view) ? state.view : null } });
    try {
      await upload(`/api/videos/${id}/media`, file, type, (p) => { fill.style.width = (p * 100).toFixed(1) + '%'; if (p === 1) label.textContent = 'Processing…'; });
    } catch (err) { await api(`/api/videos/${id}`, { method: 'DELETE' }).catch(() => {}); throw err; }
    if (probe.thumb) await upload(`/api/videos/${id}/thumb`, probe.thumb, 'image/jpeg').catch(() => {});
    toast('Upload complete');
    load();
  } catch (err) {
    toast(err.message);
  } finally { bar.remove(); }
});

// Read duration and grab a poster frame locally (best effort — the server also probes with ffmpeg).
function probeFile(file) {
  return new Promise((resolve) => {
    const video = h('video', { muted: true, preload: 'auto', playsInline: true });
    const url = URL.createObjectURL(file);
    const done = (r) => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(r); };
    const timer = setTimeout(() => done({ duration: 0, thumb: null }), 8000);
    video.onerror = () => done({ duration: 0, thumb: null });
    video.onloadedmetadata = () => { video.currentTime = Math.min(1, (Number.isFinite(video.duration) ? video.duration : 2) / 2); };
    video.onseeked = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const c = h('canvas', { width: 640, height: Math.round(640 * video.videoHeight / (video.videoWidth || 1)) || 360 });
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      c.toBlob((thumb) => done({ duration, thumb }), 'image/jpeg', 0.8);
    };
    video.src = url;
  });
}

$('#search').addEventListener('input', (e) => { state.query = e.target.value.trim(); render(); });
load();
