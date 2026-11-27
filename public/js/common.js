// Shared helpers for every page.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Raw upload with progress. Resolves with the parsed JSON response.
export function upload(path, blob, type, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', path);
    xhr.setRequestHeader('Content-Type', type);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed — check your connection'));
    xhr.send(blob);
  });
}

// h('div.card', {onclick}, child, 'text') — tiny DOM builder; strings become text nodes (never HTML).
export function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only ever used with static icon markup
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
}

export function timeAgo(ts) {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return Math.floor(d / 60) + ' min ago';
  if (d < 86400) return Math.floor(d / 3600) + ' hr ago';
  if (d < 7 * 86400) return Math.floor(d / 86400) + ' d ago';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtSize(b) {
  if (b > 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b > 1e6) return (b / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}

export function toast(msg) {
  $$('.toast').forEach((t) => t.remove());
  const t = h('div.toast', { role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2400);
}

export async function copy(text, msg = 'Link copied') {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = h('textarea', { value: text });
    document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(msg);
}

// Modal built on <dialog>. `build(close)` returns the body; resolves with the value passed to close().
export function modal(title, build, { wide } = {}) {
  return new Promise((resolve) => {
    const dlg = h('dialog');
    if (wide) dlg.style.width = 'min(560px, calc(100vw - 32px))';
    const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(
      h('div.dlg-head', null, h('h2', null, title), h('button.btn.ghost.icon.sm', { 'aria-label': 'Close', onclick: () => close() }, '✕')),
      build(close),
    );
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function promptDialog(title, { label, value = '', action = 'Save', type = 'text', placeholder = '' } = {}) {
  return modal(title, (close) => {
    const input = h('input.input', { value, type, placeholder, maxLength: 200 });
    const form = h('form', { onsubmit: (e) => { e.preventDefault(); close(input.value.trim()); } },
      h('div.dlg-body', null, h('label.field', null, label && h('span', null, label), input)),
      h('div.dlg-foot', null, h('button.btn', { type: 'button', onclick: () => close() }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, action)));
    setTimeout(() => { input.focus(); input.select(); });
    return form;
  });
}

export function confirmDialog(title, text, action = 'Delete') {
  return modal(title, (close) => h('div', null,
    h('div.dlg-body', null, h('p', { style: 'margin:0;color:var(--ink-2)' }, text)),
    h('div.dlg-foot', null, h('button.btn', { onclick: () => close(false) }, 'Cancel'), h('button.btn.danger', { onclick: () => close(true) }, action))));
}

// Popup menu anchored to an element. items: [{label, icon, danger, onclick}] | 'hr' | {heading}
export function menu(anchor, items) {
  $$('.menu').forEach((m) => m.remove());
  const m = h('div.menu', { role: 'menu' });
  for (const it of items) {
    if (it === 'hr') m.append(h('hr'));
    else if (it.heading) m.append(h('div.menu-label', null, it.heading));
    else m.append(h('button' + (it.danger ? '.danger' : ''), { role: 'menuitem', onclick: () => { m.remove(); it.onclick(); } }, it.label));
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.min(r.left + scrollX, scrollX + innerWidth - m.offsetWidth - 12);
  const below = r.bottom + m.offsetHeight + 8 < innerHeight;
  m.style.left = Math.max(8, left) + 'px';
  m.style.top = (below ? r.bottom + scrollY + 4 : r.top + scrollY - m.offsetHeight - 4) + 'px';
  setTimeout(() => {
    const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('pointerdown', off, true); } };
    document.addEventListener('pointerdown', off, true);
  });
}

const svg = (d, fill) => `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const icons = {
  play: svg('<path d="M7 4.5v15l13-7.5z"/>', true),
  pause: svg('<rect x="6" y="4.5" width="4.5" height="15" rx="1"/><rect x="13.5" y="4.5" width="4.5" height="15" rx="1"/>', true),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>', true),
  record: svg('<circle cx="12" cy="12" r="7"/>', true),
  volume: svg('<path d="M4 9.5v5h3.5l5 4v-13l-5 4z"/><path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>'),
  muted: svg('<path d="M4 9.5v5h3.5l5 4v-13l-5 4z"/><path d="m16.5 9.5 5 5m0-5-5 5"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  pip: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11.5" width="7" height="5.5" rx="1" fill="currentColor"/>'),
  cc: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10.5 10.5a2 2 0 1 0 0 3M16.5 10.5a2 2 0 1 0 0 3"/>'),
  library: svg('<rect x="3" y="4" width="18" height="14" rx="2.5"/><path d="m10 8.5 4.5 2.5-4.5 2.5z" fill="currentColor"/><path d="M7 21h10"/>'),
  archive: svg('<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  eye: svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  chat: svg('<path d="M4 5.5h16v11H9.5L5 20v-3.5H4z"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  link: svg('<path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.2 4.2 0 0 0-6-6l-1 1"/><path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.2 4.2 0 0 0 6 6l1-1"/>'),
  upload: svg('<path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 16v2.5A1.5 1.5 0 0 0 5.500 20h13a1.5 1.5 0 0 0 1.500-1.500V16"/>'),
  download: svg('<path d="M12 4v12m0 0-4.5-4.500M12 16l4.500-4.500M4 16v2.500A1.500 1.500 0 0 0 5.500 20h13a1.500 1.500 0 0 0 1.500-1.500V16"/>'),
  screen: svg('<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.500 20h7M12 16.500V20"/>'),
  camera: svg('<rect x="3" y="6.500" width="12.500" height="11" rx="2.500"/><path d="m15.500 10.500 5.500-3v9l-5.500-3z"/>'),
  both: svg('<rect x="3" y="4.500" width="18" height="12" rx="2"/><circle cx="8" cy="12" r="2.300" fill="currentColor"/><path d="M8.500 20h7"/>'),
  trim: svg('<circle cx="6" cy="7" r="2.500"/><circle cx="6" cy="17" r="2.500"/><path d="M8 8.500 20 17M8 15.500 20 7"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M5.600 18.400l1.800-1.800M16.600 7.400l1.800-1.800"/>'),
  trash: svg('<path d="M4 7h16M9.500 7V4.500h5V7M6.500 7l.8 12a1.500 1.500 0 0 0 1.500 1.400h6.400a1.500 1.500 0 0 0 1.500-1.400l.8-12"/>'),
  code: svg('<path d="m8.500 7.500-5 4.500 5 4.500M15.500 7.500l5 4.500-5 4.500"/>'),
  back: svg('<path d="M14.500 5.500 8 12l6.500 6.500"/>'),
};
