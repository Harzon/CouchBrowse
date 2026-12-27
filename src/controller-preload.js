'use strict';
// Gamepad support for web tabs. Runs in the isolated preload world, so pages
// cannot reach ipcRenderer. The main process turns these messages into real input.
//
// Design notes (these are the things that used to break on many sites):
// - The loop never dies: every frame is wrapped in try/catch and always reschedules.
//   Before, one exception (for example a site whose Permissions-Policy blocks the
//   Gamepad API) stopped the controller on that page for good.
// - We do not depend on the "gamepadconnected" event. Chromium only fires it after a
//   button press while the page is focused and visible, and it is easy to miss (page
//   loaded while another view had focus, tab switched, window re-focused). A slow
//   poll finds the pad anyway; the events just make it faster.
const { ipcRenderer, contextBridge } = require('electron');

const DEAD_ZONE = 0.18;
const IDLE_POLL_MS = 300;      // how often to look for a pad while none is visible
const ENABLED_CHECK_MS = 2000; // how often to re-read the "use a gamepad" setting
const HIDE_AFTER_MS = 3000;    // the pointer dot disappears after this long unused
const RAISE_EVERY_MS = 1000;
const BUTTONS = {
  0: 'click', 1: 'back', 2: 'space', 3: 'fullscreen', 4: 'prevTab', 5: 'nextTab',
  6: 'back', 7: 'forward', 8: 'closeTab', 9: 'home', 10: 'reload', 11: 'rightClick',
  12: 'up', 13: 'down', 14: 'left', 15: 'right'
};
const REPEATS = new Set(['up', 'down', 'left', 'right']);

let timer = null;
let quitHeld = false;
let previous = null, lastFrame = 0, lastUse = 0, lastRaise = -Infinity;
let cursor = null, shown = false;
let barHidden = false; // is the browser's top bar hidden?
let enabled = false, enabledAt = -Infinity;
let x = null, y = null;
const held = new Map();

const axis = v => (Math.abs(v || 0) < DEAD_ZONE ? 0 : v);
const send = (action, extra) => { try { ipcRenderer.send('controller', { action, ...extra }); } catch { /* shutting down */ } };
const clamp = (v, max) => Math.min(Math.max(v, 0), Math.max(max - 1, 0));
const now = () => performance.now();

// ---------- pointer dot ----------

function makeCursor() {
  const el = document.createElement('div');
  el.id = 'shield-pad-cursor';
  try { el.popover = 'manual'; } catch { /* old engine: falls back to z-index */ }
  el.style.cssText = 'position:fixed;inset:auto;margin:0;padding:0;width:18px;height:18px;border-radius:50%;' +
    'background:#3b82f6;border:3px solid #fff;box-shadow:0 0 6px #000;pointer-events:none;z-index:2147483647;overflow:visible';
  return el;
}

const openOf = el => { try { return el.matches(':popover-open'); } catch { return false; } };
const isOpen = () => openOf(cursor);

function pop(el) {
  try {
    if (typeof el.showPopover !== 'function') return;
    if (openOf(el)) el.hidePopover();
    el.showPopover();
  } catch { /* not connected yet; retried later */ }
}

// (Re)enter the top layer: whatever entered last is drawn on top, so this puts the
// keyboard and the dot back above a video that just went fullscreen. The dot goes last.
function raise(at) {
  lastRaise = at;
  if (osk.bar?.isConnected) pop(osk.bar);
  if (cursor?.isConnected) pop(cursor);
}

function showCursor(at) {
  const root = document.documentElement;
  if (!root) return;
  if (!cursor) cursor = makeCursor();
  x = clamp(x, innerWidth);
  y = clamp(y, innerHeight);
  if (!cursor.isConnected) root.append(cursor);
  if (!isOpen() || at - lastRaise > RAISE_EVERY_MS) raise(at);
  cursor.style.left = x - 12 + 'px';
  cursor.style.top = y - 12 + 'px';
  shown = true;
}

function hideCursor() {
  if (cursor?.isConnected) cursor.remove();
  shown = false;
}

// ---------- on-screen keyboard ----------
// Opens by itself when a text box gets focus (also in frames), and closes when it loses it.
// Keys are plain elements that never take focus, so the text box keeps the caret. Characters
// are typed by the main process ("osk" messages), so they reach whichever frame has focus.
// Mouse and touch work; with a pad: D-pad or left stick moves the highlight, A presses, X backspace, Y space,
// Menu enter, B closes.

const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const NUMS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
// Used until Windows' own layouts have been read, or if they can't be. A key is [plain, Shift, AltGr, Shift+AltGr, dead-key bits].
const BUILTIN = [{ id: 'en', name: 'English', layout: '', accents: {}, rows: [
  NUMS.map(c => [c, c, '', '', 0]),
  ...['qwertyuiop', "asdfghjkl'", 'zxcvbnm,.-'].map(r => [...r].map(c => [c, c.toUpperCase(), '', '', 0]))
] }];
const SYMBOLS = [
  NUMS,
  ['@', '#', '$', '%', '&', '*', '-', '+', '(', ')'],
  ['!', '"', "'", ':', ';', '/', '?', '_', '=', '~'],
  ['.', ',', '\\', '|', '<', '>', '[', ']', '{', '}']
];
const BOTTOM = [
  { id: 'sym', w: 1.5 }, { id: 'lang', w: 1.5 }, { id: 'space', label: '\u2423', w: 4 },
  { id: 'left', label: '\u2190' }, { id: 'right', label: '\u2192' },
  { id: 'enter', label: '\u23CE', w: 1.5 }, { id: 'done', label: '\u2715' }
];
const KEY_MESSAGES = { back: 'Backspace', enter: 'Enter', left: 'Left', right: 'Right' };

const osk = { addr: null, line: null, bar: null, keys: [], rows: [], layouts: BUILTIN, lang: '', sym: false, shift: 0, alt: false, dead: null, sel: null, mode: 'pad',
  hover: null, open: false, enabled: true, dismissed: null, hideTimer: null, frames: new Set(), field: null };
const frameId = Math.random().toString(36).slice(2);

function isTextField(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.isContentEditable) return true;
  if (el.disabled || el.readOnly) return false;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_TYPES.has((el.getAttribute('type') || '').toLowerCase());
}

const fieldOf = e => { try { return (e.composedPath && e.composedPath()[0]) || e.target; } catch { return e.target; } };
// While an address is being typed for the top bar, keys edit that text here instead of the page.
function typeText(text) {
  if (osk.addr) return editAddress(text);
  try { ipcRenderer.send('osk', { text }); } catch { /* shutting down */ }
}
function typeKey(key) {
  if (osk.addr) return keyAddress(key);
  try { ipcRenderer.send('osk', { key }); } catch { /* shutting down */ }
}

function updateLine() {
  const a = osk.addr;
  if (!a || !osk.line) return;
  osk.line.textContent = '\u258F' + (a.text ? '' : ' Search or enter address');
  if (a.text) osk.line.textContent = a.text.slice(0, a.caret) + '\u258F' + a.text.slice(a.caret);
  osk.line.style.opacity = a.text ? '1' : '.6';
}

function editAddress(text) {
  const a = osk.addr;
  if (a.text.length + text.length > 2000) return;
  a.text = a.text.slice(0, a.caret) + text + a.text.slice(a.caret);
  a.caret += text.length;
  updateLine();
}

function keyAddress(key) {
  const a = osk.addr;
  if (key === 'Backspace' && a.caret > 0) { a.text = a.text.slice(0, a.caret - 1) + a.text.slice(a.caret); a.caret--; }
  else if (key === 'Left') a.caret = Math.max(0, a.caret - 1);
  else if (key === 'Right') a.caret = Math.min(a.text.length, a.caret + 1);
  else if (key === 'Enter') return submitAddress();
  updateLine();
}

function submitAddress() {
  const text = osk.addr.text.trim();
  if (!text) return cancelAddress();
  osk.addr = null;
  hideKeyboard(false);
  send('address-go', { text });
}

function cancelAddress() {
  osk.addr = null;
  hideKeyboard(false);
  send('address-cancel');
}

function startAddress() {
  hideKeyboard(false);
  osk.addr = { text: '', caret: 0 };
  osk.field = null;
  osk.dismissed = null;
  showKeyboard(null, true);
}

const oskLayout = () => osk.layouts.find(l => l.id === osk.lang) || osk.layouts[0];
// Two layouts of one language (US and Dvorak) need the layout's own name.
const layoutLabel = l => (osk.layouts.some(o => o !== l && o.name === l.name) && l.layout ? l.layout : l.name || l.layout);

function loadLayouts(fresh) {
  ipcRenderer.invoke('osk-layouts', fresh).then(({ layouts, current }) => {
    const found = layouts.length ? layouts : BUILTIN;
    const changed = JSON.stringify(found) !== JSON.stringify(osk.layouts) || (current && current !== osk.lang);
    osk.layouts = found;
    if (current) osk.lang = current;
    if (changed && osk.open) { osk.dead = null; buildKeys(); }
  }, () => {});
}

// An accent key waits for the next letter, as it does on a real keyboard.
function typeChar(ch, dead) {
  if (osk.dead !== null) {
    const accent = osk.dead;
    osk.dead = null;
    if (ch === ' ') return typeText(accent);
    return typeText(oskLayout().accents[accent]?.[ch] || accent + ch);
  }
  if (dead) osk.dead = ch;
  else typeText(ch);
}

function keyLook(el) {
  const sel = el === osk.sel && osk.mode === 'pad';
  const hot = sel || el === osk.hover;
  const active = (el.dataset.id === 'shift' && osk.shift) || (el.dataset.id === 'alt' && osk.alt) ||
    (el.dataset.dead && el.dataset.ch === osk.dead);
  const base = active ? '#3b6fd4' : 'rgba(70,74,82,.96)';
  el.style.background = hot ? '#3b82f6' : base;
  el.style.outline = sel ? '2px solid #fff' : 'none';
}

function makeKey(def, size) {
  const key = typeof def === 'string' ? { ch: def, label: def } : def;
  const el = document.createElement('div');
  const next = osk.layouts[(osk.layouts.indexOf(oskLayout()) + 1) % osk.layouts.length];
  el.textContent = key.label ?? ({ sym: osk.sym ? 'ABC' : '?123', lang: layoutLabel(next) }[key.id] || '');
  el.dataset.id = key.id || '';
  el.dataset.ch = key.ch || '';
  if (key.dead) el.dataset.dead = '1';
  el.style.cssText = 'all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;' +
    `flex:${key.w || 1} 1 0;min-width:0;height:${size}px;border-radius:8px;color:#fff;cursor:pointer;` +
    `font:600 ${Math.round(size * (key.id === 'lang' ? 0.3 : 0.42))}px system-ui,sans-serif;user-select:none;pointer-events:auto;` +
    `white-space:nowrap;overflow:hidden;text-decoration:${key.dead ? 'underline' : 'none'};`;
  // Keep focus in the text box when a key is pressed with a mouse or finger.
  el.addEventListener('mousedown', e => e.preventDefault());
  el.addEventListener('click', e => { if (e.isTrusted) { osk.mode = 'pointer'; pressKey(el); } });
  return el;
}

// The typing rows of the chosen Windows layout, with Shift / AltGr applied.
function letterRows() {
  const lay = oskLayout(), level = (osk.shift ? 1 : 0) + (osk.alt ? 2 : 0);
  const rows = lay.rows.map(row => row.map(c => {
    const ch = c[level];
    return { ch, label: /^\p{M}/u.test(ch) ? '\u25CC' + ch : ch, dead: !!(c[4] & (1 << level)) };
  }));
  rows[3].unshift({ id: 'shift', label: '\u21E7', w: 1.5 });
  if (lay.rows.some(row => row.some(c => c[2] || c[3]))) rows[3].push({ id: 'alt', label: 'AltGr', w: 1.5 });
  return rows;
}

function buildKeys() {
  const size = Math.max(34, Math.min(58, Math.round(innerHeight * 0.075)));
  // where the highlight is now, so it stays on the same spot
  const id = osk.sel?.dataset.id;
  const y = osk.rows.findIndex(keys => keys.includes(osk.sel));
  const x = y < 0 ? 0 : osk.rows[y].indexOf(osk.sel);
  const defs = osk.sym ? SYMBOLS.map(row => [...row]) : letterRows();
  defs[0].push({ id: 'back', label: '\u232B', w: 1.6 });
  defs.push(BOTTOM.filter(k => k.id !== 'lang' || osk.layouts.length > 1));
  const rows = defs.map(row => row.map(def => makeKey(def, size)));
  osk.rows = rows;
  osk.keys = rows.flat();
  osk.line = null;
  if (osk.addr) {
    osk.line = document.createElement('div');
    osk.line.style.cssText = 'all:initial;box-sizing:border-box;display:block;height:' + size + 'px;line-height:' + size + 'px;' +
      'padding:0 12px;border-radius:8px;background:#f4f6f8;color:#111;white-space:pre;overflow:hidden;' +
      'text-overflow:ellipsis;direction:auto;font:500 ' + Math.round(size * 0.42) + 'px system-ui,sans-serif;';
  }
  osk.bar.replaceChildren(...(osk.line ? [osk.line] : []), ...rows.map(keys => {
    const row = document.createElement('div');
    row.style.cssText = 'all:initial;display:flex;gap:5px;direction:ltr;';
    row.append(...keys);
    return row;
  }));
  osk.sel = (id && osk.keys.find(k => k.dataset.id === id)) || (y < 0 ? rows[1][0] : rows[y][Math.min(x, rows[y].length - 1)]);
  osk.hover = null;
  osk.keys.forEach(keyLook);
  updateLine();
}

function placeKeyboard() {
  const f = osk.field;
  let low = false;
  try { const r = f?.getBoundingClientRect(); low = !!r && r.top + r.height / 2 > innerHeight / 2; } catch { /* no box */ }
  // The keyboard goes on the side of the screen that the text box is not on.
  osk.bar.style.top = low ? '8px' : 'auto';
  osk.bar.style.bottom = low ? 'auto' : '8px';
}

function showKeyboard(field, force) {
  if (!osk.enabled && !force) return;
  clearTimeout(osk.hideTimer);
  if (field && field !== osk.field) osk.dead = null;
  if (field) osk.field = field;
  if (osk.dismissed && osk.dismissed === field) return;
  const root = document.documentElement;
  if (!root) return;
  if (!osk.bar) {
    osk.bar = document.createElement('div');
    osk.bar.id = 'shield-osk';
    try { osk.bar.popover = 'manual'; } catch { /* z-index fallback */ }
    osk.bar.addEventListener('mousedown', e => e.preventDefault());
  }
  const width = Math.min(innerWidth - 16, 1000);
  osk.bar.style.cssText = 'all:initial;position:fixed;inset:auto;margin:0;display:flex;flex-direction:column;gap:5px;' +
    `left:${Math.round((innerWidth - width) / 2)}px;width:${width}px;padding:8px;box-sizing:border-box;` +
    'background:rgba(20,22,26,.94);border:1px solid rgba(255,255,255,.25);border-radius:12px;' +
    'box-shadow:0 4px 24px rgba(0,0,0,.6);z-index:2147483647;overflow:visible;pointer-events:auto;';
  if (!osk.bar.isConnected) root.append(osk.bar);
  if (!osk.open) { osk.mode = 'pad'; osk.shift = 0; osk.alt = false; osk.dead = null; buildKeys(); loadLayouts(true); }
  placeKeyboard();
  osk.open = true;
  raise(now());
}

function hideKeyboard(dismiss) {
  if (osk.addr) return cancelAddress();
  clearTimeout(osk.hideTimer);
  if (dismiss && osk.field) osk.dismissed = osk.field;
  if (osk.bar?.isConnected) osk.bar.remove();
  osk.open = false;
  osk.hover = null;
}

// Decide again whether the keyboard should be on screen (here or in a frame).
function recheckKeyboard() {
  if (osk.addr) return;
  let active = null;
  try { active = document.activeElement; } catch { /* no document */ }
  if (isTextField(active)) return showKeyboard(active);
  if (osk.frames.size) return showKeyboard(null);
  osk.dismissed = null;
  hideKeyboard(false);
}

function pressKey(el) {
  const { id, ch, dead } = el.dataset;
  if (ch || id === 'space') {
    typeChar(ch || ' ', !!dead);
    if (osk.shift === 1) osk.shift = 0;
    osk.alt = false; // AltGr lasts for one key
  } else if (id === 'back' && osk.dead !== null) osk.dead = null;
  else if (KEY_MESSAGES[id]) { osk.dead = null; typeKey(KEY_MESSAGES[id]); }
  else if (id === 'shift') osk.shift = (osk.shift + 1) % 3;
  else if (id === 'alt') osk.alt = !osk.alt;
  else if (id === 'sym') { osk.sym = !osk.sym; osk.shift = 0; osk.alt = false; }
  else if (id === 'lang') {
    osk.lang = osk.layouts[(osk.layouts.indexOf(oskLayout()) + 1) % osk.layouts.length].id;
    ipcRenderer.send('osk-layout', osk.lang);
    osk.sym = false; osk.shift = 0; osk.alt = false; osk.dead = null;
  } else if (id === 'done') return hideKeyboard(true);
  if (osk.open) buildKeys(); // Enter on an address has already closed it
}

function keyById(id) { return osk.keys.find(k => k.dataset.id === id); }

function moveSelection(action) {
  const cur = osk.sel || osk.keys[0];
  const r = cur.getBoundingClientRect();
  const row = osk.rows.findIndex(keys => keys.includes(cur));
  const target = action === 'up' ? row - 1 : action === 'down' ? row + 1 : row;
  if (target < 0 || target >= osk.rows.length) return;
  const keys = osk.rows[target];
  if (action === 'left' || action === 'right') {
    const i = keys.indexOf(cur) + (action === 'left' ? -1 : 1);
    osk.sel = keys[Math.min(Math.max(i, 0), keys.length - 1)];
  } else {
    const mid = (r.left + r.right) / 2;
    const dist = k => { const b = k.getBoundingClientRect(); return Math.abs((b.left + b.right) / 2 - mid); };
    osk.sel = keys.reduce((a, b) => (dist(b) < dist(a) ? b : a));
  }
  osk.mode = 'pad';
  osk.keys.forEach(keyLook);
}

// Pad buttons while the keyboard is open. Returns true when the button was used up here.
function padKeyboard(action) {
  if (!osk.open) return false;
  if (['up', 'down', 'left', 'right'].includes(action)) { moveSelection(action); return true; }
  if (action === 'click') {
    // After a mouse click the highlight is hidden: the first press only shows it again.
    if (osk.mode !== 'pad') { osk.mode = 'pad'; osk.keys.forEach(keyLook); }
    else if (osk.sel) pressKey(osk.sel);
    return true;
  }
  // X and Y by their page actions: with the keyboard open, X is backspace and Y is space.
  if (action === 'space') { pressKey(keyById('back')); return true; }
  if (action === 'fullscreen') { pressKey(keyById('space')); return true; }
  if (action === 'home') { pressKey(keyById('enter')); return true; }
  if (action === 'back') { hideKeyboard(true); return true; }
  return false;
}

function watchFields(isTop) {
  const frameState = active => { try { ipcRenderer.send('osk-field', { id: frameId, active }); } catch { /* shutting down */ } };
  const check = () => {
    clearTimeout(osk.hideTimer);
    osk.hideTimer = setTimeout(() => {
      if (!isTop) return frameState(isTextField(document.activeElement));
      recheckKeyboard();
    }, 150);
  };
  document.addEventListener('focusin', e => {
    const el = fieldOf(e);
    if (!isTextField(el)) return check();
    if (isTop) { osk.dismissed = osk.dismissed === el ? el : null; showKeyboard(el); } else frameState(true);
  }, true);
  document.addEventListener('focusout', check, true);
  // A click on a text box that already has focus brings the keyboard back after it was closed.
  document.addEventListener('click', e => {
    const el = fieldOf(e);
    if (!isTextField(el)) return;
    if (isTop) { osk.dismissed = null; showKeyboard(el); } else frameState(true);
  }, true);
  window.addEventListener('pagehide', () => { if (!isTop) frameState(false); });
  if (isTop) {
    loadLayouts(false);
    ipcRenderer.on('osk-field', (_e, { id, active }) => {
      if (active) osk.frames.add(id); else osk.frames.delete(id);
      recheckKeyboard();
    });
    ipcRenderer.invoke('osk-enabled').then(v => { osk.enabled = !!v; if (!osk.enabled) hideKeyboard(false); }, () => {});
    ipcRenderer.on('osk-enabled', (_e, v) => { osk.enabled = !!v; if (!osk.enabled) hideKeyboard(false); });
  }
}

// ---------- hide the real mouse cursor ----------
// A constructed style sheet is not blocked by a page's Content-Security-Policy. The selectors are
// made specific on purpose, so pages that set their own "cursor: ... !important" lose.
const CURSOR_CSS = ':not(#shield-x):not(#shield-y), :not(#shield-x):not(#shield-y)::before, ' +
  ':not(#shield-x):not(#shield-y)::after { cursor: none !important; }';
let cursorSheet = null;

// The real cursor is hidden while the pad is in use and comes back when the real mouse moves.
let steamOverlay = false;
let cursorSetting = false, padActive = false, lastPadAt = -Infinity, lastMouse = null;

function syncCursor() { applyCursorHidden(cursorSetting && padActive); }

function setPadActive(active, tell) {
  if (active === padActive) return;
  padActive = active;
  syncCursor();
  if (tell) { try { ipcRenderer.send('pad-active', active); } catch { /* shutting down */ } }
}

function padUsed(at) {
  lastUse = at;
  lastPadAt = at;
  setPadActive(true, true);
}

function mouseUsed(e, at) {
  const moved = !lastMouse || Math.abs(e.clientX - lastMouse.x) > 3 || Math.abs(e.clientY - lastMouse.y) > 3;
  lastMouse = { x: e.clientX, y: e.clientY };
  // Moves the pad itself makes (it sends mouse events) do not count.
  if (!moved || at - lastPadAt < 300) return;
  if (shown && Math.abs(e.clientX - x) <= 4 && Math.abs(e.clientY - y) <= 4) return;
  setPadActive(false, true);
}

function applyCursorHidden(hidden) {
  try {
    if (!cursorSheet) { cursorSheet = new CSSStyleSheet(); cursorSheet.replaceSync(CURSOR_CSS); }
    const rest = document.adoptedStyleSheets.filter(s => s !== cursorSheet);
    document.adoptedStyleSheets = hidden ? [...rest, cursorSheet] : rest;
  } catch { /* no style sheet support: the cursor just stays visible */ }
}

function watchCursor() {
  ipcRenderer.invoke('cursor-hidden').then(v => { cursorSetting = !!v; syncCursor(); }, () => {});
  ipcRenderer.on('cursor-hidden', (_e, value) => { cursorSetting = !!value; syncCursor(); });
  ipcRenderer.invoke('pad-active').then(v => setPadActive(!!v, false), () => {});
  ipcRenderer.on('pad-active', (_e, value) => setPadActive(!!value, false));
  ipcRenderer.on('steam-overlay', (_e, value) => { steamOverlay = !!value; if (steamOverlay) release(); });
}

// ---------- top bar with the pad ----------
// Push the pointer up against the top edge and the top bar appears. While it is open the D-pad or
// the stick moves a highlight along it, A presses, B closes. The main process owns the highlight
// and runs the commands; this side only reads the pad.
const EDGE_DWELL_MS = 250;
const EDGE_PUSH = 0.4;
const STICK_NAV = 0.6;
let barMode = false, edgeSince = null, stickDir = null, stickNext = 0;

function setBarMode(on) {
  if (on === barMode) return;
  barMode = on;
  edgeSince = null;
  stickDir = null;
  if (on) { hideCursor(); return; }
  // Back to the pointer, a little below the edge so it does not open the bar again at once.
  y = Math.min(80, Math.max(innerHeight - 1, 0));
  showCursor(now());
  send('move', { x, y });
}

// Digital use of the stick for the bar and the keyboard: one step, then a repeat while it is held.
function stickSteps(lx, ly, at, step) {
  const horizontal = Math.abs(lx) >= Math.abs(ly);
  const dir = horizontal ? (lx < -STICK_NAV ? 'left' : lx > STICK_NAV ? 'right' : null) : (ly < -STICK_NAV ? 'up' : ly > STICK_NAV ? 'down' : null);
  if (!dir) { stickDir = null; return; }
  if (dir !== stickDir) { stickDir = dir; stickNext = at + 350; return step(dir); }
  if (at >= stickNext) { stickNext = at + 160; step(dir); }
}

function watchEdge(ly, at) {
  const pushing = !barMode && !osk.open && !document.fullscreenElement && ly < -EDGE_PUSH && y <= 0;
  if (!pushing) { edgeSince = null; return; }
  edgeSince ??= at;
  if (at - edgeSince < EDGE_DWELL_MS) return;
  edgeSince = null;
  setBarMode(true);
  send('bar-open');
}

// The real mouse: resting it on the top edge for a moment shows the bar, moving it back down into
// the page hides it again. The main process ignores this for a moment after the pad moved the
// pointer, because the pad's pointer produces mouse events too.
const MOUSE_EDGE_MS = 200;
let mouseEdgeTimer = null, mouseAwayAt = -Infinity;

// Middle-click on a link opens it in a new tab. Handled here so it also works in frames and on
// pages that take over clicks; the page never sees it, so no second tab and no auto-scroll.
function linkAt(e) {
  for (const node of e.composedPath?.() ?? []) {
    if (node?.href && typeof node.href === 'string' && /^https?:/i.test(node.href) && node.tagName === 'A') return node.href;
  }
  return null;
}

function watchMiddleClick() {
  window.addEventListener('mousedown', e => {
    if (e.button === 1 && e.isTrusted && linkAt(e)) e.preventDefault(); // no auto-scroll circle
  }, true);
  window.addEventListener('auxclick', e => {
    if (e.button !== 1 || !e.isTrusted) return;
    const url = linkAt(e);
    if (!url) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    try { ipcRenderer.send('open-link-tab', url); } catch { /* shutting down */ }
  }, true);
}

function watchMouse() {
  const tell = kind => { try { ipcRenderer.send('mouse-edge', kind); } catch { /* shutting down */ } };
  window.addEventListener('mousemove', e => {
    if (!e.isTrusted) return;
    mouseUsed(e, now());
    if (barMode) return;
    if (e.clientY <= 1) {
      if (!mouseEdgeTimer && barHidden && !document.fullscreenElement) {
        mouseEdgeTimer = setTimeout(() => { mouseEdgeTimer = null; tell('edge'); }, MOUSE_EDGE_MS);
      }
      return;
    }
    clearTimeout(mouseEdgeTimer);
    mouseEdgeTimer = null;
    const at = now();
    if (!barHidden && e.clientY > 8 && at - mouseAwayAt > 250) { mouseAwayAt = at; tell('away'); }
  }, true);
}

// Pad buttons while the bar is open. Returns true when the button was used up here.
function padBar(action) {
  if (!barMode) return false;
  if (['up', 'down', 'left', 'right'].includes(action)) { send('bar-' + action); return true; }
  if (action === 'click') { send('bar-press'); return true; }
  if (action === 'back') { send('bar-close'); return true; }
  if (action === 'space' || action === 'closeTab') { send('bar-close-tab'); return true; } // X or View
  return action === 'fullscreen'; // would only reach the page behind the bar
}

// ---------- reading the pad ----------

function pickPad() {
  // Not available on non-HTTPS pages (the Gamepad API needs a secure context).
  if (typeof navigator.getGamepads !== 'function') return null;
  const pads = [...navigator.getGamepads()].filter(p => p && p.connected);
  return pads.find(p => p.mapping === 'standard') || pads[0] || null;
}

function refreshEnabled(at) {
  enabledAt = at;
  ipcRenderer.invoke('controller-enabled').then(value => { enabled = !!value; }, () => {});
}

function release() {
  edgeSince = null;
  previous = null;
  held.clear();
  if (shown) hideCursor();
}

function readPad(pad, at) {
  // The Steam overlay is open: it has the pad, not this page. Nothing moves; held buttons are ignored afterwards.
  if (steamOverlay) { previous = null; return; }
  if (x === null) { x = innerWidth / 2; y = innerHeight / 2; }
  const pressed = pad.buttons.map(b => b.pressed);
  // After a pause (hidden tab) or on the first frame, ignore buttons already held.
  if (!previous || at - lastFrame > 250) { previous = pressed; held.clear(); }
  // Menu + RB together quit the app (checked before anything else uses the buttons).
  const quitNow = !!pressed[9] && !!pressed[5];
  if (quitNow && !quitHeld) send('quit');
  quitHeld = quitNow;
  const step = Math.min(Math.max((at - lastFrame) / 1000, 0), 0.05);
  lastFrame = at;

  const [lx, ly, rx, ry] = [0, 1, 2, 3].map(i => axis(pad.axes[i]));
  if (osk.open) {
    // With the keyboard up (also when typing in the top bar), the left stick moves only the key highlight.
    if (lx || ly) { padUsed(at); hideCursor(); }
    stickSteps(lx, ly, at, moveSelection);
  } else if (barMode) {
    if (lx || ly) padUsed(at);
    stickSteps(lx, ly, at, dir => send('bar-' + dir));
  } else if (lx || ly) {
    padUsed(at);
    showCursor(at);
    // Squared response: fine control near the centre, fast at the edge.
    x = clamp(x + lx * Math.abs(lx) * 1100 * step, innerWidth);
    y = clamp(y + ly * Math.abs(ly) * 1100 * step, innerHeight);
    showCursor(at);
    send('move', { x, y });
  }
  if (!barMode) watchEdge(ly, at);
  if (!barMode && (rx || ry)) {
    padUsed(at);
    showCursor(at);
    send('scroll', { x, y, dx: rx * 1400 * step, dy: ry * 1400 * step });
  }

  for (const [index, action] of Object.entries(BUTTONS)) {
    const down = !!pressed[index];
    const fresh = down && !previous[index];
    if (fresh) held.set(index, at + 400);
    const repeat = down && !fresh && REPEATS.has(action) && at >= (held.get(index) ?? Infinity);
    if (repeat) held.set(index, at + 120);
    if (!fresh && !repeat) continue;
    padUsed(at);
    // While the on-screen keyboard is open it gets the buttons first.
    if (padKeyboard(action)) continue;
    if (padBar(action)) continue;
    // While the right-click menu is open, B or R3 closes it.
    if (menu && (action === 'back' || action === 'rightClick')) { closeMenu(); continue; }
    // The first press only reveals a hidden pointer, so nothing is clicked blindly.
    const pointed = action === 'click' || action === 'rightClick';
    if (pointed && !shown) { showCursor(at); continue; }
    send(action, pointed ? { x, y } : undefined);
  }
  previous = pressed;
  if (shown && at - lastUse > HIDE_AFTER_MS) { hideCursor(); }
}

// ---------- right-click menu for the pad ----------
// A native menu cannot be driven with a gamepad, so R3 gets this one: point at an entry, press A.

let menu = null;

function closeMenu() {
  menu?.remove();
  menu = null;
}

function showMenu(labels) {
  closeMenu();
  const root = document.documentElement;
  if (!root || !Array.isArray(labels)) return;
  menu = document.createElement('div');
  try { menu.popover = 'manual'; } catch { /* z-index fallback */ }
  menu.style.cssText = 'position:fixed;inset:auto;margin:0;padding:4px;width:240px;height:auto;border:1px solid #555;' +
    'border-radius:10px;background:#23262c;color:#fff;font:14px system-ui,sans-serif;z-index:2147483646;box-shadow:0 6px 24px #0008';
  menu.style.left = Math.max(Math.min(x, innerWidth - 250), 0) + 'px';
  menu.style.top = Math.max(Math.min(y, innerHeight - 34 * (labels.length + 1) - 12), 0) + 'px';
  [...labels, 'Close menu'].forEach((label, index) => {
    const item = document.createElement('div');
    item.textContent = label;
    item.style.cssText = 'padding:8px 10px;border-radius:6px;cursor:pointer;user-select:none';
    item.addEventListener('mouseenter', () => { item.style.background = '#3b82f6'; });
    item.addEventListener('mouseleave', () => { item.style.background = 'none'; });
    item.addEventListener('click', e => {
      if (!e.isTrusted) return; // pages cannot choose entries
      closeMenu();
      if (index < labels.length) ipcRenderer.send('pad-menu-choice', index);
    });
    menu.append(item);
  });
  root.append(menu);
  pop(menu);
  if (cursor?.isConnected) pop(cursor); // the pointer stays on top
}

// ---------- loop ----------

function schedule(kind, delay = IDLE_POLL_MS) {
  cancel();
  timer = kind === 'raf'
    ? { kind, id: requestAnimationFrame(tick) }
    : { kind, id: setTimeout(() => tick(now()), delay) };
}

function cancel() {
  if (!timer) return;
  if (timer.kind === 'raf') cancelAnimationFrame(timer.id); else clearTimeout(timer.id);
  timer = null;
}

function tick(at) {
  timer = null;
  let pad = null;
  try { pad = pickPad(); } catch { /* Gamepad API blocked on this page */ }
  if (pad && at - enabledAt > ENABLED_CHECK_MS) refreshEnabled(at);
  if (pad && enabled) {
    try { readPad(pad, at); } catch { /* keep going, the next frame may be fine */ }
    schedule('raf');
  } else {
    try { release(); } catch { /* ignore */ }
    schedule('timeout');
  }
}

// Look right now instead of waiting for the next slow poll.
const kick = () => schedule('timeout', 0);

function start() {
  const setBarHidden = value => { barHidden = !!value; };
  ipcRenderer.invoke('toolbar-hidden').then(setBarHidden, () => {});
  ipcRenderer.on('toolbar-hidden', (_event, value) => setBarHidden(value));
  ipcRenderer.on('pad-menu', (_event, labels) => { try { showMenu(labels); } catch { /* ignore */ } });
  ipcRenderer.on('pad-bar', (_event, on) => { try { setBarMode(!!on); } catch { /* ignore */ } });
  ipcRenderer.on('osk-address', () => { try { startAddress(); } catch { /* ignore */ } });
  try { watchMouse(); } catch { /* ignore */ }
  try { watchMiddleClick(); } catch { /* ignore */ }
  window.addEventListener('gamepadconnected', kick);
  window.addEventListener('focus', kick);
  document.addEventListener('visibilitychange', kick);
  document.addEventListener('fullscreenchange', () => {
    if (!shown && !osk.bar?.isConnected) return;
    raise(now());
    setTimeout(() => raise(now()), 300);
  });
  // Using the real mouse takes over from the pad pointer.
  window.addEventListener('mousedown', e => {
    if (shown && (Math.abs(e.clientX - x) > 4 || Math.abs(e.clientY - y) > 4)) hideCursor();
  }, true);
  kick();
}

// The same for our own home screen.
try {
  if (typeof location !== 'undefined' && location.protocol === 'file:' && location.pathname.endsWith('/ui/home.html') && window === window.top) {
    contextBridge.exposeInMainWorld('shieldHome', { call: (action, arg) => ipcRenderer.invoke('home-sites', action, arg) });
  }
} catch { /* not our page */ }

// Our own Settings page gets the same kind of access.
try {
  if (typeof location !== 'undefined' && location.protocol === 'file:' && location.pathname.endsWith('/ui/settings.html') && window === window.top) {
    contextBridge.exposeInMainWorld('shield', {
      settings: (action, payload) => ipcRenderer.invoke('settings', action, payload),
      google: {
        status: () => ipcRenderer.invoke('google:status'),
        signIn: () => ipcRenderer.invoke('google:sign-in'),
        cancel: () => ipcRenderer.invoke('google:cancel'),
        signOut: () => ipcRenderer.invoke('google:sign-out')
      }
    });
  }
} catch { /* not our page */ }

// Our own History page (a local file) may talk to the main process; no website can.
try {
  if (typeof location !== 'undefined' && location.protocol === 'file:' && location.pathname.endsWith('/ui/history.html') && window === window.top) {
    contextBridge.exposeInMainWorld('shieldHistory', { call: (action, arg) => ipcRenderer.invoke('history', action, arg) });
  }
} catch { /* not our page */ }

let isTop = false;
try { isTop = window === window.top; } catch { /* cross-origin parent: not the top frame */ }
try { watchCursor(); } catch { /* ignore */ }
try { watchFields(isTop); } catch { /* the page is changing under us */ }
if (isTop) start();
