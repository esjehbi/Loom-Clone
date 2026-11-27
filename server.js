'use strict';
// Canopy — a self-hosted screen recorder and video messaging app.
// Zero dependencies: `node server.js` is all it needs (ffmpeg is optional).

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_BYTES) || 8 * 1024 ** 3;
const SESSION_DAYS = 60;

fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(THUMB_DIR, { recursive: true });

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

// ---------------------------------------------------------------- storage
let db = { owner: null, secret: crypto.randomBytes(32).toString('hex'), sessions: {}, folders: [], videos: {} };
if (fs.existsSync(DB_FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };

let saving = Promise.resolve();
let saveQueued = false;
function save() {
  if (saveQueued) return saving;
  saveQueued = true;
  saving = saving.then(async () => {
    saveQueued = false;
    const tmp = DB_FILE + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(db));
    await fsp.rename(tmp, DB_FILE);
  }).catch((e) => console.error('save failed', e));
  return saving;
}

const newId = (n = 9) => crypto.randomBytes(n).toString('base64url');
const ID_RE = /^[A-Za-z0-9_-]{6,32}$/;

// ---------------------------------------------------------------- auth
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isSecure(req) {
  return req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
}
function setCookie(req, res, name, value, maxAgeSec) {
  const prev = res.getHeader('Set-Cookie') || [];
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isSecure(req) ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', [...prev, c]);
}
function isOwner(req) {
  const tok = cookies(req).canopy_session;
  const exp = tok && db.sessions[tok];
  if (!exp) return false;
  if (exp < Date.now()) { delete db.sessions[tok]; save(); return false; }
  return true;
}
function startSession(req, res) {
  const tok = newId(32);
  db.sessions[tok] = Date.now() + SESSION_DAYS * 864e5;
  for (const [k, exp] of Object.entries(db.sessions)) if (exp < Date.now()) delete db.sessions[k];
  setCookie(req, res, 'canopy_session', tok, SESSION_DAYS * 86400);
  return save();
}
const unlockToken = (v) => crypto.createHmac('sha256', db.secret).update(v.id + '|' + v.passwordHash).digest('base64url');
function access(req, v) {
  if (isOwner(req)) return 'owner';
  if (v.privacy === 'private' || !v.ready) return 'none';
  if (v.passwordHash && cookies(req)['canopy_u_' + v.id] !== unlockToken(v)) return 'locked';
  return 'viewer';
}

// Simple in-memory rate limiter: `max` hits per `windowMs` per key.
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  buckets.set(key, hits);
  return hits.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (!v.some((t) => now - t < 3600e3)) buckets.delete(k); }, 600e3).unref();

// ---------------------------------------------------------------- helpers
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function json(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}
async function readJson(req, limit = 2e6) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) fail(415, 'Expected JSON');
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) fail(413, 'Body too large'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (v && typeof v === 'object') return v; } catch {}
  fail(400, 'Invalid JSON');
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, min, max) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : null);

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg' };
const VIDEO_EXT = { 'video/webm': '.webm', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.webm' };

function sendFile(req, res, file, headers = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return json(res, 404, { error: 'Not found' }); }
  if (!st.isFile()) return json(res, 404, { error: 'Not found' });
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', ...headers };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function receiveFile(req, dest, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return reject(new HttpError(413, 'File too large'));
    const out = fs.createWriteStream(dest);
    let size = 0;
    const bail = (err) => { req.unpipe(out); out.destroy(); fs.rm(dest, { force: true }, () => {}); reject(err); };
    req.on('data', (c) => { size += c.length; if (size > limit) bail(new HttpError(413, 'File too large')); });
    req.on('error', bail); req.on('aborted', () => bail(new HttpError(400, 'Upload aborted')));
    out.on('error', bail);
    out.on('finish', () => resolve(size));
    req.pipe(out);
  });
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(null));
    p.on('close', (code) => resolve(code === 0 ? out : null));
  });
}
// Browser-recorded WebM has no duration or seek index; a stream-copy remux adds both.
async function finalizeMedia(v) {
  if (!HAS_FFMPEG) return;
  const file = path.join(MEDIA_DIR, v.file);
  if (v.file.endsWith('.webm')) {
    const tmp = file + '.remux.webm';
    const ok = await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-c', 'copy', tmp]);
    if (ok !== null && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) { await fsp.rename(tmp, file); v.size = fs.statSync(file).size; }
    else await fsp.rm(tmp, { force: true });
  }
  const d = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  if (d && Number(d) > 0) v.duration = Number(d);
}

// ---------------------------------------------------------------- views of data
function ownerView(v) {
  const { passwordHash, viewLog, ...rest } = v;
  return { ...rest, hasPassword: !!passwordHash, viewLog: (viewLog || []).slice(-200) };
}
function publicView(v) {
  return {
    id: v.id, title: v.title, description: v.description, createdAt: v.createdAt, duration: v.duration,
    trimStart: v.trimStart, trimEnd: v.trimEnd, views: v.views, hasThumb: v.hasThumb, mime: v.mime,
    allowComments: v.allowComments, allowDownload: v.allowDownload, cta: v.cta,
    transcript: v.transcript, comments: v.allowComments ? v.comments : [], reactions: v.reactions,
  };
}
function summary(v) {
  return { id: v.id, title: v.title, createdAt: v.createdAt, duration: v.duration, trimStart: v.trimStart, trimEnd: v.trimEnd, views: v.views, folderId: v.folderId, archived: v.archived, privacy: v.privacy, hasPassword: !!v.passwordHash, hasThumb: v.hasThumb, ready: v.ready, size: v.size, comments: v.comments.length, reactions: v.reactions.length };
}
function getVideo(id) {
  const v = ID_RE.test(id || '') && Object.hasOwn(db.videos, id) ? db.videos[id] : null;
  if (!v) fail(404, 'Video not found');
  return v;
}
function cleanTranscript(t) {
  if (!Array.isArray(t)) return [];
  return t.slice(0, 5000).map((s) => ({ t: num(s && s.t, 0, 1e6) || 0, text: str(s && s.text, 500) })).filter((s) => s.text);
}
function cleanCta(c) {
  if (!c || typeof c !== 'object') return null;
  const label = str(c.label, 40), url = str(c.url, 500);
  if (!label || !/^https?:\/\//i.test(url)) return null;
  return { label, url };
}

// ---------------------------------------------------------------- API
const routes = [];
const route = (method, pattern, opts, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), opts, fn });
const OWNER = { owner: true }, PUBLIC = {};

route('GET', '/api/me', PUBLIC, (req, res) => json(res, 200, { setup: !!db.owner, owner: isOwner(req), ffmpeg: HAS_FFMPEG }));

route('POST', '/api/setup', PUBLIC, async (req, res) => {
  if (db.owner) fail(409, 'Already set up');
  const { password } = await readJson(req);
  if (typeof password !== 'string' || password.length < 8) fail(400, 'Password must be at least 8 characters');
  db.owner = { passwordHash: hashPassword(password) };
  await startSession(req, res);
  json(res, 200, { ok: true });
});

route('POST', '/api/login', PUBLIC, async (req, res) => {
  if (limited('login:' + req.socket.remoteAddress, 10, 300e3)) fail(429, 'Too many attempts. Try again in a few minutes.');
  const { password } = await readJson(req);
  if (!db.owner || !checkPassword(password, db.owner.passwordHash)) fail(401, 'Incorrect password');
  await startSession(req, res);
  json(res, 200, { ok: true });
});

route('POST', '/api/logout', PUBLIC, async (req, res) => {
  delete db.sessions[cookies(req).canopy_session];
  setCookie(req, res, 'canopy_session', '', 0);
  await save();
  json(res, 200, { ok: true });
});

route('POST', '/api/password', OWNER, async (req, res) => {
  const { current, next } = await readJson(req);
  if (!checkPassword(current, db.owner.passwordHash)) fail(401, 'Current password is incorrect');
  if (typeof next !== 'string' || next.length < 8) fail(400, 'Password must be at least 8 characters');
  db.owner.passwordHash = hashPassword(next);
  db.sessions = {};
  await startSession(req, res);
  json(res, 200, { ok: true });
});

route('GET', '/api/videos', OWNER, (req, res) => {
  const videos = Object.values(db.videos).filter((v) => v.ready).sort((a, b) => b.createdAt - a.createdAt).map(summary);
  json(res, 200, { videos, folders: db.folders });
});

route('POST', '/api/videos', OWNER, async (req, res) => {
  const b = await readJson(req);
  const id = newId();
  const folderId = db.folders.some((f) => f.id === b.folderId) ? b.folderId : null;
  db.videos[id] = {
    id, title: str(b.title, 200) || 'Untitled recording', description: '', createdAt: Date.now(),
    duration: num(b.duration, 0, 1e6) || 0, size: 0, mime: '', file: '', ready: false, hasThumb: false,
    folderId, archived: false, trimStart: 0, trimEnd: null, views: 0, viewLog: [],
    privacy: 'public', passwordHash: null, allowComments: true, allowDownload: true, cta: null,
    transcript: cleanTranscript(b.transcript), comments: [], reactions: [],
  };
  await save();
  json(res, 201, { id });
});

route('PUT', '/api/videos/:id/media', OWNER, async (req, res, p) => {
  const v = getVideo(p.id);
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = VIDEO_EXT[mime];
  if (!ext) fail(415, 'Unsupported video type. Use WebM, MP4 or MOV.');
  const file = v.id + ext;
  const size = await receiveFile(req, path.join(MEDIA_DIR, file), MAX_UPLOAD);
  if (!size) fail(400, 'Empty upload');
  if (v.file && v.file !== file) await fsp.rm(path.join(MEDIA_DIR, v.file), { force: true });
  Object.assign(v, { file, size, mime: mime === 'video/x-matroska' ? 'video/webm' : mime });
  await finalizeMedia(v);
  v.ready = true;
  await save();
  json(res, 200, ownerView(v));
});

route('PUT', '/api/videos/:id/thumb', OWNER, async (req, res, p) => {
  const v = getVideo(p.id);
  if (!/^image\/jpeg/i.test(req.headers['content-type'] || '')) fail(415, 'Thumbnail must be JPEG');
  await receiveFile(req, path.join(THUMB_DIR, v.id + '.jpg'), 5e6);
  v.hasThumb = Date.now();
  await save();
  json(res, 200, { ok: true });
});

route('GET', '/api/videos/:id', OWNER, (req, res, p) => json(res, 200, ownerView(getVideo(p.id))));

route('PATCH', '/api/videos/:id', OWNER, async (req, res, p) => {
  const v = getVideo(p.id);
  const b = await readJson(req);
  if ('title' in b) v.title = str(b.title, 200) || 'Untitled recording';
  if ('description' in b) v.description = str(b.description, 5000);
  if ('folderId' in b) v.folderId = db.folders.some((f) => f.id === b.folderId) ? b.folderId : null;
  if ('archived' in b) v.archived = !!b.archived;
  if ('privacy' in b) v.privacy = b.privacy === 'private' ? 'private' : 'public';
  if ('allowComments' in b) v.allowComments = !!b.allowComments;
  if ('allowDownload' in b) v.allowDownload = !!b.allowDownload;
  if ('cta' in b) v.cta = cleanCta(b.cta);
  if ('password' in b) v.passwordHash = typeof b.password === 'string' && b.password ? hashPassword(b.password.slice(0, 200)) : null;
  if ('transcript' in b) v.transcript = cleanTranscript(b.transcript);
  if ('trimStart' in b || 'trimEnd' in b) {
    const s = num(b.trimStart, 0, v.duration) || 0;
    const e = b.trimEnd == null ? null : num(b.trimEnd, 0, v.duration);
    if (e !== null && e - s < 0.5) fail(400, 'Trimmed video must be at least half a second long');
    v.trimStart = s; v.trimEnd = e !== null && e >= v.duration - 0.05 ? null : e;
  }
  await save();
  json(res, 200, ownerView(v));
});

route('DELETE', '/api/videos/:id', OWNER, async (req, res, p) => {
  const v = getVideo(p.id);
  if (v.file) await fsp.rm(path.join(MEDIA_DIR, v.file), { force: true });
  await fsp.rm(path.join(THUMB_DIR, v.id + '.jpg'), { force: true });
  delete db.videos[v.id];
  await save();
  json(res, 200, { ok: true });
});

route('DELETE', '/api/videos/:id/comments/:cid', OWNER, async (req, res, p) => {
  const v = getVideo(p.id);
  v.comments = v.comments.filter((c) => c.id !== p.cid && c.parentId !== p.cid);
  await save();
  json(res, 200, { comments: v.comments });
});

route('POST', '/api/folders', OWNER, async (req, res) => {
  const name = str((await readJson(req)).name, 60);
  if (!name) fail(400, 'Folder name required');
  const f = { id: newId(6), name };
  db.folders.push(f);
  await save();
  json(res, 201, f);
});
route('PATCH', '/api/folders/:id', OWNER, async (req, res, p) => {
  const f = db.folders.find((x) => x.id === p.id) || fail(404, 'Folder not found');
  const name = str((await readJson(req)).name, 60);
  if (!name) fail(400, 'Folder name required');
  f.name = name;
  await save();
  json(res, 200, f);
});
route('DELETE', '/api/folders/:id', OWNER, async (req, res, p) => {
  db.folders = db.folders.filter((x) => x.id !== p.id);
  for (const v of Object.values(db.videos)) if (v.folderId === p.id) v.folderId = null;
  await save();
  json(res, 200, { ok: true });
});

// ---- public watch API
function watchable(req, id) {
  const v = getVideo(id);
  const a = access(req, v);
  if (a === 'none') fail(404, 'Video not found');
  return { v, a };
}
const publicWriteGuard = (req) => { if (limited('w:' + req.socket.remoteAddress, 40, 60e3)) fail(429, 'Slow down a little'); };

route('GET', '/api/watch/:id', PUBLIC, (req, res, p) => {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked') return json(res, 200, { locked: true, title: v.title });
  json(res, 200, { owner: a === 'owner', video: a === 'owner' ? ownerView(v) : publicView(v) });
});

route('POST', '/api/watch/:id/unlock', PUBLIC, async (req, res, p) => {
  const v = getVideo(p.id);
  if (v.privacy === 'private' || !v.ready) fail(404, 'Video not found');
  if (limited('unlock:' + req.socket.remoteAddress, 10, 300e3)) fail(429, 'Too many attempts. Try again in a few minutes.');
  const { password } = await readJson(req);
  if (!v.passwordHash || !checkPassword(password, v.passwordHash)) fail(401, 'Incorrect password');
  setCookie(req, res, 'canopy_u_' + v.id, unlockToken(v), 7 * 86400);
  json(res, 200, { ok: true });
});

route('POST', '/api/watch/:id/view', PUBLIC, async (req, res, p) => {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked') fail(403, 'Locked');
  if (a === 'viewer' && !limited('view:' + v.id + req.socket.remoteAddress, 3, 3600e3)) {
    v.views += 1;
    v.viewLog = [...(v.viewLog || []), Date.now()].slice(-1000);
    await save();
  }
  json(res, 200, { views: v.views });
});

route('POST', '/api/watch/:id/comments', PUBLIC, async (req, res, p) => {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked') fail(403, 'Locked');
  if (a !== 'owner') { if (!v.allowComments) fail(403, 'Comments are turned off'); publicWriteGuard(req); }
  if (v.comments.length >= 2000) fail(400, 'Comment limit reached');
  const b = await readJson(req, 2e4);
  const text = str(b.text, 2000);
  if (!text) fail(400, 'Comment is empty');
  const parent = v.comments.find((c) => c.id === b.parentId && !c.parentId);
  const c = { id: newId(6), t: parent ? parent.t : num(b.t, 0, 1e6), name: a === 'owner' ? (str(b.name, 60) || 'Owner') : (str(b.name, 60) || 'Anonymous'), owner: a === 'owner', text, parentId: parent ? parent.id : null, createdAt: Date.now() };
  v.comments.push(c);
  await save();
  json(res, 201, { comments: v.comments });
});

const EMOJI = ['👍', '❤️', '😂', '😮', '🙌', '🎉'];
route('POST', '/api/watch/:id/reactions', PUBLIC, async (req, res, p) => {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked') fail(403, 'Locked');
  if (a !== 'owner') publicWriteGuard(req);
  const b = await readJson(req, 2e3);
  if (!EMOJI.includes(b.emoji)) fail(400, 'Unknown reaction');
  if (v.reactions.length >= 5000) fail(400, 'Reaction limit reached');
  v.reactions.push({ t: num(b.t, 0, 1e6) || 0, emoji: b.emoji });
  await save();
  json(res, 201, { reactions: v.reactions });
});

// ---- media
function serveMedia(req, res, p, download) {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked') fail(403, 'Locked');
  if (download && a !== 'owner' && !v.allowDownload) fail(403, 'Downloads are turned off');
  const headers = { 'Cache-Control': 'private, max-age=3600' };
  if (download) {
    const name = (v.title.replace(/[^\w\- ]+/g, '').trim() || 'recording') + path.extname(v.file);
    headers['Content-Disposition'] = `attachment; filename="${name}"`;
  }
  sendFile(req, res, path.join(MEDIA_DIR, v.file), headers);
}
route('GET', '/media/:id', PUBLIC, (req, res, p) => serveMedia(req, res, p, false));
route('GET', '/download/:id', PUBLIC, (req, res, p) => serveMedia(req, res, p, true));
route('GET', '/thumb/:id', PUBLIC, (req, res, p) => {
  const { v, a } = watchable(req, p.id);
  if (a === 'locked' || !v.hasThumb) fail(404, 'No thumbnail');
  sendFile(req, res, path.join(THUMB_DIR, v.id + '.jpg'), { 'Cache-Control': 'private, max-age=300' });
});

// ---------------------------------------------------------------- pages + static
const PAGES = [
  [/^\/$/, 'index.html', true],
  [/^\/record$/, 'record.html', true],
  [/^\/login$/, 'login.html', false],
  [/^\/s\/[A-Za-z0-9_-]+$/, 'watch.html', false],
  [/^\/embed\/[A-Za-z0-9_-]+$/, 'embed.html', false],
];

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { fail(400, 'Bad path'); }
  const method = req.method === 'HEAD' ? 'GET' : req.method;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (!pathname.startsWith('/embed/') && !pathname.startsWith('/media/') && !pathname.startsWith('/thumb/')) res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  // CSRF: state-changing requests must come from this origin.
  if (method !== 'GET') {
    const origin = req.headers.origin;
    if (origin) { let h = ''; try { h = new URL(origin).host; } catch {} if (h !== req.headers.host) fail(403, 'Cross-origin request blocked'); }
  }

  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (!m) continue;
    if (r.opts.owner && !isOwner(req)) fail(401, 'Sign in required');
    return r.fn(req, res, m.groups || {}, url);
  }
  if (method !== 'GET') fail(404, 'Not found');

  for (const [re, file, ownerOnly] of PAGES) {
    if (!re.test(pathname)) continue;
    if (ownerOnly && !isOwner(req)) { res.writeHead(302, { Location: '/login' }); return res.end(); }
    return sendFile(req, res, path.join(PUBLIC_DIR, file), { 'Cache-Control': 'no-cache' });
  }
  const file = path.join(PUBLIC_DIR, pathname);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || pathname.endsWith('.html')) fail(404, 'Not found');
  sendFile(req, res, file, { 'Cache-Control': 'no-cache' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.destroy();
    // Drain any unread upload so the client reliably receives the error.
    req.resume();
    json(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
  });
});
server.requestTimeout = 0; // long uploads
server.listen(PORT, HOST, () => {
  console.log(`Canopy running at http://localhost:${PORT}  (data: ${DATA_DIR}, ffmpeg: ${HAS_FFMPEG ? 'yes' : 'no'})`);
});
