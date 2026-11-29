// CloudPad — a notepad that keeps your text in Cloudflare D1 and on this device.
//
// Sync model
//  * Every note has a server `version`. A save sends `base_version` (the version this
//    device last saw). The server only accepts it if nothing changed in between;
//    otherwise it returns 409 + its copy, and we ask what to do (never silently overwrite).
//  * Every keystroke is also cached in localStorage, so closing the tab, losing Wi-Fi or an
//    expired login never loses text. Unsynced notes are pushed on the next open.

import { APP_VERSION } from '/version.js';

const API = '/api/notes';
const SAVE_DELAY = 30000;      // autosave at most every 30 s while there are unsaved changes
const LOCAL_DELAY = 1000;      // ms, local cache write (done when the browser is idle)
const POLL_MS = 30000;         // check for changes made on other devices
const RETRY_MS = 10000;        // retry after a network failure
const STATUSES = ['draft', 'ready', 'done'];
const BEACON_LIMIT = 60000;    // keepalive fetch body limit (~64 KB)
const FETCH_TIMEOUT = 15000;

const K = {
  list: 'cp:list',
  current: 'cp:current',
  prefs: 'cp:prefs',
  notePrefix: 'cp:note:',
  note: (id) => 'cp:note:' + id,
};

const $ = (id) => document.getElementById(id);
const app = $('app'), listEl = $('list'), filterEl = $('filter'), titleEl = $('title'),
  editor = $('editor'), statusEl = $('status'), bannerEl = $('banner'), posEl = $('pos'),
  sizeEl = $('size'), tabSel = $('tabSel'), wrapBtn = $('wrapBtn'), noteStatusEl = $('noteStatus');

/** @type {Map<string, any>} id -> doc {id,title,content,base_version,dirty,conflict,saving,...} */
const docs = new Map();
let notes = [];      // sidebar entries: {id,title,version,updated_at}
let cur = null;      // the open doc
let authLost = false;
let authDetail = '';
let prefs = { wrap: false, font: 14, tab: '4', sideHidden: false };

// ---------- storage ----------
function lsGet(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }
function lsDel(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } }

function persistDoc(doc) {
  clearTimeout(doc.ltimer);
  const rec = {
    id: doc.id, title: doc.title, content: doc.content,
    base_version: doc.base_version, dirty: doc.dirty, t: Date.now(),
    sel: doc.sel, scroll: doc.scroll,
    status: doc.status, statusPending: doc.statusPending,
  };
  if (!lsSet(K.note(doc.id), rec) && doc === cur && doc.dirty) {
    setStatus('warn', 'Device storage full');
  }
}
function scheduleLocal(doc) {
  clearTimeout(doc.ltimer);
  doc.ltimer = setTimeout(() => {
    if (window.requestIdleCallback) requestIdleCallback(() => persistDoc(doc), { timeout: 2000 });
    else persistDoc(doc);
  }, LOCAL_DELAY);
}
function loadLocalDoc(id) {
  const r = lsGet(K.note(id));
  if (!r) return null;
  return { id, title: r.title || '', content: r.content || '', base_version: r.base_version ?? null,
    dirty: !!r.dirty, conflict: null, sel: r.sel, scroll: r.scroll,
    status: STATUSES.includes(r.status) ? r.status : null, statusPending: !!r.statusPending };
}
function saveList() { lsSet(K.list, notes); }

// ---------- API ----------
class AuthError extends Error {
  constructor(message, detail) { super(message); this.detail = detail || ''; }
}
class NetError extends Error {}

async function api(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      redirect: 'manual',            // Access login redirect => treat as signed out
      credentials: 'same-origin',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
  } catch (e) {
    throw new NetError(e.message);
  } finally {
    clearTimeout(timer);
  }
  if (res.type === 'opaqueredirect') throw new AuthError('signed out', 'redirected to the Access login page');
  if (res.status === 401 || res.status === 403) {
    let detail = '';
    try { const b = await res.json(); detail = [b.error, b.detail].filter(Boolean).join(': '); } catch { /* ignore */ }
    throw new AuthError('signed out', detail || 'HTTP ' + res.status);
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    if (res.ok) throw new AuthError('unexpected response', 'got a non-JSON page (Access login?)');
    throw new NetError('HTTP ' + res.status);
  }
  return { status: res.status, ok: res.ok, body: await res.json() };
}

// ---------- status / banner ----------
function setStatus(kind, text) {
  statusEl.className = 'status ' + kind;
  statusEl.textContent = text;
}
function statusFor(doc) {
  if (doc !== cur) return;
  renderSaveBtn();
  if (authLost) return setStatus('auth', 'Signed out – click to sign in');
  if (doc.conflict) return setStatus('conflict', 'Conflict');
  if (doc.saving) return setStatus('saving', 'Saving…');
  if (doc.offline) return setStatus('offline', doc.dirty ? 'Offline – kept on this device' : 'Offline');
  if (doc.dirty) return setStatus('dirty', 'Unsaved changes');
  if (doc.base_version === null) return setStatus('saving', 'Loading…');
  if (doc.base_version === 0) return setStatus('dirty', 'New note');
  setStatus('saved', doc.savedAt ? `Saved ${fmtTime(doc.savedAt)}` : 'Saved');
}
function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function renderSaveBtn() {
  const b = $('saveBtn');
  const unsaved = !!(cur && cur.dirty);
  b.classList.toggle('unsaved', unsaved);
  b.title = unsaved ? 'Unsaved changes – save now (Ctrl+S)' : 'Save now (Ctrl+S)';
}

function showBanner(message, buttons) {
  bannerEl.replaceChildren();
  const msg = document.createElement('span');
  msg.className = 'msg';
  msg.textContent = message;
  bannerEl.append(msg);
  for (const [label, fn] of buttons) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = fn;
    bannerEl.append(b);
  }
  bannerEl.hidden = false;
}
function hideBanner() { bannerEl.hidden = true; bannerEl.replaceChildren(); }

function renderBanner() {
  if (authLost) {
    const why = authDetail ? ` (server said: ${authDetail})` : '';
    return showBanner(`The server didn't accept your sign-in${why}. Your edits are kept on this device and will sync once it does.`,
      [['Sign in again', signInAgain]]);
  }
  const d = cur;
  if (!d || !d.conflict) return hideBanner();
  if (d.conflict.deleted) {
    return showBanner('This note was deleted on another device, but this device has unsynced changes.', [
      ['Restore as new note', () => restoreDeleted(d)],
      ['Discard my changes', () => discardDeleted(d)],
    ]);
  }
  const when = new Date(d.conflict.updated_at).toLocaleString();
  showBanner(`This note was changed on another device (${when}) while you had unsynced edits here.`, [
    ['Load other device’s version', () => resolveTakeServer(d)],
    ['Keep mine as a copy', () => resolveKeepCopy(d)],
    ['Overwrite with mine', () => resolveOverwrite(d)],
  ]);
}

// ---------- saving ----------
function scheduleSave(doc, delay = SAVE_DELAY) {
  clearTimeout(doc.timer);
  doc.timer = setTimeout(() => { doc.timer = null; saveDoc(doc); }, delay);
}

async function saveDoc(doc) {
  clearTimeout(doc.timer);
  doc.timer = null;
  if (!doc.dirty || doc.conflict || authLost || doc.base_version === null) return;
  if (doc.saving) { doc.pending = true; return; }
  doc.saving = true;
  statusFor(doc);
  const sent = { title: doc.title, content: doc.content, base: doc.base_version, status: doc.status || 'draft' };
  try {
    const r = await api(`${API}/${encodeURIComponent(doc.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ title: sent.title, content: sent.content, base_version: sent.base, status: sent.status }),
    });
    doc.offline = false;
    if (r.ok) {
      doc.base_version = r.body.version;
      doc.savedAt = Date.now();
      if (sent.base === 0 && doc.status === sent.status) doc.statusPending = false; // sent with the create
      else if (doc.statusPending) pushStatus(doc);
      if (doc.title === sent.title && doc.content === sent.content) doc.dirty = false;
      if (!docs.has(doc.id)) { // deleted locally while the save was in flight
        api(`${API}/${encodeURIComponent(doc.id)}`, { method: 'DELETE' }).catch(() => {});
        return;
      }
      upsertEntry({ id: doc.id, title: doc.title, status: doc.status || 'draft', version: doc.base_version, updated_at: r.body.updated_at });
    } else if (r.status === 409) {
      const s = r.body.note;
      if (s && s.content === sent.content && s.title === sent.title) {
        // our earlier save (e.g. on tab close) already landed
        doc.base_version = s.version;
        if (doc.title === sent.title && doc.content === sent.content) doc.dirty = false;
      } else {
        doc.conflict = s || { updated_at: Date.now(), content: '', title: '', version: sent.base };
      }
    } else if (r.status === 404) {
      doc.conflict = { deleted: true };
    } else if (r.status === 413) {
      if (doc === cur) setStatus('error', 'Too large to sync (max 1 MB) – kept on this device');
      persistDoc(doc);
      return;
    } else {
      throw new NetError('HTTP ' + r.status);
    }
    persistDoc(doc);
  } catch (e) {
    if (e instanceof AuthError) { onAuthLost(e.detail); return; }
    doc.offline = true;
    persistDoc(doc);
    scheduleSave(doc, RETRY_MS);
  } finally {
    doc.saving = false;
    if (doc.pending) { doc.pending = false; if (doc.dirty && !doc.conflict) scheduleSave(doc, 200); }
    else if (doc.dirty && !doc.conflict && !doc.timer && !authLost) scheduleSave(doc); // typed during the save
    statusFor(doc);
    if (doc === cur) renderBanner();
    renderList();
  }
}

// Called when the page is hidden/closed: write everything locally, try a last network save.
function flushAll() {
  for (const doc of docs.values()) {
    if (doc === cur) captureView();
    persistDoc(doc);
    if (doc.dirty && !doc.conflict && !authLost && doc.base_version !== null && !doc.saving) {
      const body = JSON.stringify({ title: doc.title, content: doc.content, base_version: doc.base_version });
      if (body.length < BEACON_LIMIT) {
        try {
          fetch(`${API}/${encodeURIComponent(doc.id)}`, {
            method: 'PUT', keepalive: true, credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }, body,
          }).catch(() => {});
        } catch { /* ignore */ }
      }
    }
  }
}

// ---------- loading / reconciling ----------
async function refreshDoc(doc) {
  if (doc.saving || authLost) return;
  try {
    const r = await api(`${API}/${encodeURIComponent(doc.id)}`);
    doc.offline = false;
    if (r.status === 404) {
      if (doc.base_version === 0 || doc.base_version === null) {
        doc.base_version = 0;           // never reached the server yet
        if (doc.dirty) saveDoc(doc);
      } else if (doc.dirty) {
        doc.conflict = { deleted: true };
      } else {
        forgetDoc(doc.id);              // deleted on another device, nothing to lose here
        if (doc === cur) openFallback();
        return;
      }
    } else if (r.ok) {
      const s = r.body.note;
      if (doc.statusPending) pushStatus(doc);
      else doc.status = STATUSES.includes(s.status) ? s.status : 'draft';
      if (!doc.dirty) {
        const changed = s.content !== doc.content || s.title !== doc.title;
        doc.title = s.title; doc.content = s.content; doc.base_version = s.version;
        if (changed && doc === cur) renderEditor(true);
      } else if (doc.base_version === s.version) {
        saveDoc(doc);                   // our local edits sit on top of the latest version
      } else if (s.content === doc.content && s.title === doc.title) {
        doc.base_version = s.version; doc.dirty = false;
      } else {
        doc.conflict = s;
      }
      upsertEntry({ id: s.id, title: doc.title, status: doc.status, version: s.version, updated_at: s.updated_at });
    }
    persistDoc(doc);
  } catch (e) {
    if (e instanceof AuthError) { onAuthLost(e.detail); return; }
    doc.offline = true;
  }
  if (doc === cur) { renderHeader(); renderBanner(); statusFor(doc); }
  renderList();
}

async function loadList() {
  try {
    const r = await api(API);
    if (!r.ok) return;
    const server = r.body.notes;
    const ids = new Set(server.map((n) => n.id));
    for (const n of server) {
      const d = docs.get(n.id);
      if (!d) continue;
      if (d.statusPending) n.status = d.status;
      else d.status = n.status;
    }
    // keep local-only notes that still have unsynced text
    const localOnly = notes.filter((n) => !ids.has(n.id) &&
      ((cur && n.id === cur.id) || (docs.get(n.id) || loadLocalDoc(n.id) || {}).dirty));
    notes = [...localOnly, ...server];
    sortNotes();
    saveList();
    renderList();
  } catch (e) {
    if (e instanceof AuthError) onAuthLost(e.detail);
  }
}

function syncAllDirty() {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(K.notePrefix)) continue;
    const id = key.slice(K.notePrefix.length);
    let doc = docs.get(id);
    if (!doc) {
      const local = loadLocalDoc(id);
      if (!local || (!local.dirty && !local.statusPending)) continue;
      doc = local; docs.set(id, doc);
      if (!notes.some((n) => n.id === id)) upsertEntry({ id, title: doc.title, version: doc.base_version || 0, updated_at: Date.now() });
    }
    if (doc.dirty && !doc.saving) refreshDoc(doc);
    else if (doc.statusPending) pushStatus(doc);
  }
}

// ---------- status (draft / ready / done) ----------
// Saved on its own endpoint, immediately, without a version bump.
function statusOf(n) {
  const d = docs.get(n.id);
  const st = (d && d.status) || n.status;
  return STATUSES.includes(st) ? st : 'draft';
}

async function pushStatus(doc) {
  if (!doc.statusPending || authLost || !doc.base_version || doc.statusSaving) return;
  doc.statusSaving = true;
  const sent = doc.status;
  try {
    const r = await api(`${API}/${encodeURIComponent(doc.id)}/status`, {
      method: 'PUT', body: JSON.stringify({ status: sent }),
    });
    if (r.ok || r.status === 404) { if (doc.status === sent) doc.statusPending = false; }
    persistDoc(doc);
  } catch (e) {
    if (e instanceof AuthError) onAuthLost(e.detail);
    // offline: stays pending, retried on reconnect / next open
  } finally {
    doc.statusSaving = false;
    if (doc.statusPending && doc.status !== sent) pushStatus(doc); // changed again meanwhile
  }
}

function setNoteStatus(value) {
  if (!cur || !STATUSES.includes(value)) return;
  cur.status = value;
  cur.statusPending = true;
  persistDoc(cur);
  upsertStatusOnly(cur.id, value);
  renderStatusSel();
  renderList();
  pushStatus(cur);
}
function upsertStatusOnly(id, status) {
  const n = notes.find((x) => x.id === id);
  if (n) { n.status = status; saveList(); }
}
function renderStatusSel() {
  const st = (cur && cur.status) || 'draft';
  if (noteStatusEl.value !== st) noteStatusEl.value = st;
  noteStatusEl.className = 'st-' + st;
}

// ---------- notes list ----------
function sortNotes() { notes.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0)); }
function upsertEntry(entry) {
  const i = notes.findIndex((n) => n.id === entry.id);
  if (i >= 0) notes[i] = { ...notes[i], ...entry }; else notes.unshift(entry);
  sortNotes();
  saveList();
}
function forgetDoc(id) {
  const d = docs.get(id);
  if (d) { clearTimeout(d.timer); clearTimeout(d.ltimer); }
  docs.delete(id);
  lsDel(K.note(id));
  notes = notes.filter((n) => n.id !== id);
  saveList();
  renderList();
}

function ago(ts) {
  if (!ts) return '';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
  return new Date(ts).toLocaleDateString();
}

function renderList() {
  const q = filterEl.value.trim().toLowerCase();
  listEl.replaceChildren();
  for (const n of notes) {
    const d = docs.get(n.id);
    const title = (d ? d.title : n.title) || '';
    if (q && !title.toLowerCase().includes(q)) continue;
    const li = document.createElement('li');
    if (cur && cur.id === n.id) li.className = 'active';
    const t = document.createElement('span');
    const st = statusOf(n);
    t.className = 't st-' + st + (title ? '' : ' untitled');
    t.title = st.charAt(0).toUpperCase() + st.slice(1);
    t.textContent = title || 'Untitled';
    const m = document.createElement('span');
    m.className = 'm';
    m.textContent = ago(n.updated_at);
    if (d && d.conflict) {
      const b = document.createElement('span'); b.className = 'bang'; b.textContent = ' · conflict'; m.append(b);
    } else if (d && d.dirty) {
      const b = document.createElement('span'); b.className = 'dot'; b.textContent = ' · unsynced'; m.append(b);
    }
    li.append(t, m);
    li.onclick = () => { openNote(n.id); app.classList.remove('side-open'); };
    listEl.append(li);
  }
}

// ---------- editor ----------
function captureView() {
  if (!cur) return;
  cur.sel = [editor.selectionStart, editor.selectionEnd];
  cur.scroll = editor.scrollTop;
}

function renderHeader() {
  if (!cur) return;
  if (titleEl.value !== cur.title) titleEl.value = cur.title;
  renderStatusSel();
  document.title = (cur.title || 'Untitled') + ' – CloudPad';
}

function renderEditor(keepPosition = false) {
  if (!cur) return;
  const sel = keepPosition ? [editor.selectionStart, editor.selectionEnd] : cur.sel;
  const scroll = keepPosition ? editor.scrollTop : cur.scroll;
  if (editor.value !== cur.content) editor.value = cur.content;
  editor.placeholder = cur.base_version === null && !cur.content ? 'Loading…' : 'Start typing…';
  if (sel) {
    const max = editor.value.length;
    try { editor.setSelectionRange(Math.min(sel[0], max), Math.min(sel[1], max)); } catch { /* ignore */ }
  }
  if (typeof scroll === 'number') editor.scrollTop = scroll;
  renderHeader();
  updateFooter();
}

let footerQueued = false, lastLen = -1, lastLines = 0;
function updateFooter() {
  if (footerQueued) return;
  footerQueued = true;
  requestAnimationFrame(() => { footerQueued = false; drawFooter(); });
}
function drawFooter() {
  const v = editor.value, s = editor.selectionStart;
  let line = 1, last = -1;
  for (let i = v.indexOf('\n'); i !== -1 && i < s; i = v.indexOf('\n', i + 1)) { line++; last = i; }
  posEl.textContent = `Ln ${line}, Col ${s - last}`;
  if (v.length !== lastLen) {
    let n = v ? 1 : 0;
    for (let i = v.indexOf('\n'); i !== -1; i = v.indexOf('\n', i + 1)) n++;
    lastLen = v.length; lastLines = n;
    sizeEl.textContent = `${lastLines} lines · ${v.length.toLocaleString()} chars`;
  }
}

function markDirty() {
  if (!cur) return;
  cur.dirty = true;
  scheduleLocal(cur);
  if (!cur.conflict && !cur.timer && !cur.saving) scheduleSave(cur);
  statusFor(cur);
}

function insertText(text) {
  editor.focus();
  // execCommand keeps the browser's undo history (Ctrl+Z) working
  if (!document.execCommand('insertText', false, text)) {
    editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
    editor.dispatchEvent(new Event('input'));
  }
}

function indentUnit() { return prefs.tab === 'tab' ? '\t' : ' '.repeat(Number(prefs.tab) || 4); }

function onEditorKey(e) {
  if (e.isComposing) return;
  if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    const unit = indentUnit();
    const { selectionStart: s, selectionEnd: en, value: v } = editor;
    if (s === en && !e.shiftKey) { insertText(unit); return; }
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    let end = en;
    if (en > s && v[en - 1] === '\n') end = en - 1;
    const lines = v.slice(lineStart, end).split('\n');
    const width = unit === '\t' ? 4 : unit.length;
    const out = e.shiftKey
      ? lines.map((l) => (l.startsWith('\t') ? l.slice(1) : l.replace(new RegExp(`^ {1,${width}}`), '')))
      : lines.map((l) => unit + l);
    const block = out.join('\n');
    if (block === lines.join('\n')) return;
    editor.setSelectionRange(lineStart, end);
    insertText(block);
    editor.setSelectionRange(lineStart, lineStart + block.length);
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    // keep the indentation of the current line
    const s = editor.selectionStart, v = editor.value;
    const ls = v.lastIndexOf('\n', s - 1) + 1;
    const indent = (v.slice(ls, s).match(/^[ \t]*/) || [''])[0];
    if (indent) { e.preventDefault(); insertText('\n' + indent); }
  }
}

// ---------- actions ----------
async function openNote(id) {
  if (cur && cur.id === id) return;
  if (cur) {
    captureView();
    persistDoc(cur);
    if (cur.dirty) saveDoc(cur);
  }
  let doc = docs.get(id);
  if (!doc) {
    doc = loadLocalDoc(id) || { id, title: '', content: '', base_version: null, dirty: false, conflict: null };
    const entry = notes.find((n) => n.id === id);
    if (!doc.title && entry) doc.title = entry.title || '';
    if (!doc.status) doc.status = (entry && entry.status) || 'draft';
    docs.set(id, doc);
  }
  cur = doc;
  lsSet(K.current, id);
  renderEditor();
  renderBanner();
  statusFor(doc);
  renderList();
  editor.focus();
  await refreshDoc(doc);
}

function newNote() {
  const id = crypto.randomUUID();
  const doc = { id, title: '', content: '', status: 'draft', base_version: 0, dirty: false, conflict: null };
  docs.set(id, doc);
  upsertEntry({ id, title: '', status: 'draft', version: 0, updated_at: Date.now() });
  openNote(id);
  editor.focus();
}

function openFallback() {
  cur = null;
  const next = notes[0];
  if (next) openNote(next.id); else newNote();
}

async function deleteCurrent() {
  if (!cur) return;
  const d = cur;
  if (!confirm(`Delete "${d.title || 'Untitled'}"?`)) return;
  if (d.base_version) {
    try {
      const r = await api(`${API}/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
      if (!r.ok) throw new NetError('HTTP ' + r.status);
    } catch (e) {
      if (e instanceof AuthError) { onAuthLost(e.detail); return; }
      alert('Could not delete right now (offline?). Try again when connected.');
      return;
    }
  }
  forgetDoc(d.id);
  openFallback();
}

function resolveTakeServer(d) {
  const s = d.conflict;
  d.title = s.title; d.content = s.content; d.base_version = s.version;
  d.dirty = false; d.conflict = null;
  persistDoc(d);
  if (d === cur) { renderEditor(true); renderBanner(); statusFor(d); }
  upsertEntry({ id: d.id, title: d.title, version: s.version, updated_at: s.updated_at });
  renderList();
}

function resolveOverwrite(d) {
  d.base_version = d.conflict.version;
  d.conflict = null;
  d.dirty = true;
  renderBanner();
  saveDoc(d);
}

function resolveKeepCopy(d) {
  const id = crypto.randomUUID();
  const copy = { id, title: (d.title || 'Untitled') + ' (copy)', content: d.content,
    status: d.status || 'draft', base_version: 0, dirty: true, conflict: null };
  docs.set(id, copy);
  persistDoc(copy);
  upsertEntry({ id, title: copy.title, version: 0, updated_at: Date.now() });
  resolveTakeServer(d);
  saveDoc(copy);
  openNote(id);
}

function restoreDeleted(d) {
  const id = crypto.randomUUID();
  const copy = { id, title: d.title, content: d.content, status: d.status || 'draft',
    base_version: 0, dirty: true, conflict: null };
  docs.set(id, copy);
  persistDoc(copy);
  forgetDoc(d.id);
  upsertEntry({ id, title: copy.title, version: 0, updated_at: Date.now() });
  cur = null;
  openNote(id);
  saveDoc(copy);
}

function discardDeleted(d) {
  forgetDoc(d.id);
  openFallback();
}

function onAuthLost(detail) {
  if (authLost) return;
  authLost = true;
  authDetail = detail || '';
  for (const d of docs.values()) persistDoc(d);
  if (cur) statusFor(cur);
  renderBanner();
}
function signInAgain() { flushLocalOnly(); location.reload(); }
function flushLocalOnly() { captureView(); for (const d of docs.values()) persistDoc(d); }

// ---------- prefs ----------
function applyPrefs() {
  editor.classList.toggle('wrap', prefs.wrap);
  editor.setAttribute('wrap', prefs.wrap ? 'soft' : 'off');
  wrapBtn.classList.toggle('on', prefs.wrap);
  document.documentElement.style.setProperty('--font-size', prefs.font + 'px');
  tabSel.value = prefs.tab;
  editor.style.tabSize = prefs.tab === 'tab' ? 4 : Number(prefs.tab);
  app.classList.toggle('side-hidden', prefs.sideHidden && innerWidth > 720);
}
function savePrefs() { lsSet(K.prefs, prefs); applyPrefs(); }

// ---------- wiring ----------
editor.addEventListener('input', () => {
  if (!cur) return;
  cur.content = editor.value;
  markDirty();
  updateFooter();
});
editor.addEventListener('keydown', onEditorKey);
for (const ev of ['keyup', 'click', 'select']) editor.addEventListener(ev, updateFooter);
document.addEventListener('selectionchange', () => { if (document.activeElement === editor) updateFooter(); });

titleEl.addEventListener('input', () => {
  if (!cur) return;
  cur.title = titleEl.value;
  document.title = (cur.title || 'Untitled') + ' – CloudPad';
  markDirty();
  renderList();
});
titleEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); editor.focus(); } });

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (cur) { captureView(); persistDoc(cur); saveDoc(cur); }
  }
});

$('newBtn').onclick = () => { newNote(); app.classList.remove('side-open'); };
$('saveBtn').onclick = () => { if (cur) { captureView(); persistDoc(cur); saveDoc(cur); editor.focus(); } };
$('delBtn').onclick = deleteCurrent;
$('copyBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText(editor.value);
    const b = $('copyBtn'); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200);
  } catch { editor.select(); }
};
wrapBtn.onclick = () => { prefs.wrap = !prefs.wrap; savePrefs(); };
$('fontUp').onclick = () => { prefs.font = Math.min(28, prefs.font + 1); savePrefs(); };
$('fontDown').onclick = () => { prefs.font = Math.max(10, prefs.font - 1); savePrefs(); };
tabSel.onchange = () => { prefs.tab = tabSel.value; savePrefs(); };
$('menuBtn').onclick = () => {
  if (innerWidth <= 720) app.classList.toggle('side-open');
  else { prefs.sideHidden = !prefs.sideHidden; savePrefs(); }
};
$('scrim').onclick = () => app.classList.remove('side-open');
filterEl.addEventListener('input', renderList);
noteStatusEl.addEventListener('change', () => setNoteStatus(noteStatusEl.value));
statusEl.addEventListener('click', () => { if (authLost) signInAgain(); });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { flushAll(); return; }
  if (authLost) return;
  loadList();
  if (cur) refreshDoc(cur);
  syncAllDirty();
});
window.addEventListener('pagehide', flushAll);
window.addEventListener('online', () => { if (!authLost) syncAllDirty(); });
setInterval(() => {
  if (document.visibilityState !== 'visible' || authLost || !cur) return;
  if (!cur.dirty && !cur.saving) refreshDoc(cur);
  loadList(); // picks up status / title changes from other devices, refreshes "x m ago"
}, POLL_MS);

// ---------- version ----------
async function showVersion() {
  const el = $('ver');
  el.textContent = `v${APP_VERSION}`;
  el.title = 'Page version';
  try {
    const res = await fetch('/api/version', { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return;
    const v = await res.json();
    const when = v.deployed_at ? new Date(v.deployed_at).toLocaleString() : 'unknown';
    if (v.version !== APP_VERSION) {
      el.textContent = `page v${APP_VERSION} ≠ server v${v.version} – reload`;
      el.className = 'ver mismatch';
    } else {
      el.textContent = `v${APP_VERSION} · deployed ${when}`;
      el.className = 'ver';
    }
    el.title = `Server version ${v.version}\nDeployed: ${when}\nVersion id: ${v.version_id || '-'}` +
      `\nAccess email header: ${v.access?.email_header ? 'yes' : 'no'} · Access token: ${v.access?.token ? 'yes' : 'no'}`;
  } catch { /* offline */ }
}

// ---------- start ----------
async function init() {
  showVersion();
  prefs = { ...prefs, ...(lsGet(K.prefs) || {}) };
  applyPrefs();
  notes = lsGet(K.list) || [];
  renderList();
  await loadList();
  const last = lsGet(K.current);
  if (last && notes.some((n) => n.id === last)) await openNote(last);
  else if (notes.length) await openNote(notes[0].id);
  else newNote();
  syncAllDirty();
}
init();
