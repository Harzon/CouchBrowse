'use strict';
const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, screen, session, net, clipboard, nativeTheme, safeStorage, shell, nativeImage } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { hostOf, domainMatches } = require('./engine');
const { decidePopup } = require('./popup-policy');
const { createStore } = require('./store');
const { createHistory } = require('./history');
const { createLists } = require('./lists');
const { toUrl } = require('./address');
const { alignClientHints } = require('./clienthints');
const { chromeUserAgent, electronUserAgent } = require('./useragent');
const { applySteamSwitches, launchedFromSteam, wantsSteamOverlay } = require('./steam');
const { createGoogleAuth } = require('./google-auth');
const { changeSites, readBackground, writeBackground } = require('./home-sites');
const { createShortcut, urlFromArgs } = require('./shortcut');
// The keyboard layouts installed in Windows, for the on-screen keyboard.
const readKeyboardLayouts = require('./keyboard-layouts')({ log: message => console.warn(message) });
let keyboardLayouts = [];
const steamActive = { value: false };
const appIcon = () => nativeImage.createFromPath(path.join(__dirname, '..', 'icon.png'));

const ui = name => path.join(__dirname, 'ui', name);
const BUILTIN_HOME = pathToFileURL(ui('home.html')).href;
const HISTORY_URL = pathToFileURL(ui('history.html')).href;
const SETTINGS_URL = pathToFileURL(ui('settings.html')).href;
const SELFCHECK_URL = pathToFileURL(ui('selfcheck.html')).href;
// Google sign-in pages are never filtered: a blocked sign-in script looks like a broken login.
const AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);
const TOOLBAR_HEIGHT = 82;
const NOTICE_HEIGHT = 36;
const PARTITION = 'persist:web';
const KEEP_TOOLBAR_FOCUS = new Set(['newTab', 'ready', 'shieldMenu', 'dragStart', 'dragEnd', 'toggleMaximize']);

let win, toolbar, store, lists, engine, webSession, history;
const tabs = new Map(); // webContents id -> tab
let activeId = null;
let fullscreenId = null;
let closing = false;
let toolbarHidden = false; // top bar hidden (setting, or shown for a moment by Ctrl+L / Ctrl+T)
let mouseBar = false; // the real mouse showed the bar (it hides again when the mouse leaves)
let toolbarRevealed = false; // true while it is shown only to type an address
let nextPushTimer = null;
let googleAuth;

const settings = () => store.data;
const activeTab = () => tabs.get(activeId);
const homeUrl = () => settings().homePage || BUILTIN_HOME;
const isWeb = url => /^https?:\/\//i.test(url);
const inList = (list, host) => !!host && list.some(d => domainMatches(host, d));
// Always blocked, even with the ad blocker off or pop-ups allowed.
const isBlockedSite = url => inList(settings().blockedSites, hostOf(url));
const blockedNotice = url => ({ kind: 'error', text: 'Blocked site: ' + hostOf(url) });
const urlOf = tab => tab.view.webContents.getURL() || tab.pendingUrl || '';

function rebuildEngine() {
  engine = lists.build(settings());
  pushState();
}

async function updateLists(force) {
  await lists.update(settings().lists, force);
  rebuildEngine();
}

// ---------- state ----------

function lastSiteFor(current) {
  return settings().recent.find(u => u !== current && !isBlockedSite(u)) || '';
}

function remember(url) {
  if (!isWeb(url) || url === settings().homePage || isBlockedSite(url)) return;
  settings().recent = [url, ...settings().recent.filter(u => u !== url)].slice(0, 10);
  store.save();
}

function pushState() {
  if (nextPushTimer) return;
  nextPushTimer = setTimeout(() => {
    nextPushTimer = null;
    if (!toolbar || toolbar.webContents.isDestroyed()) return;
    const tab = activeTab();
    if (!tab) return;
    const wc = tab.view.webContents;
    const url = urlOf(tab);
    toolbar.webContents.send('state', {
      tabs: [...tabs.values()].map(t => ({ id: t.id, title: t.view.webContents.getTitle() || 'New tab', loading: t.view.webContents.isLoading() })),
      activeId,
      url: url === BUILTIN_HOME || url === HISTORY_URL || url === SETTINGS_URL ? '' : url,
      canBack: wc.navigationHistory.canGoBack(),
      canForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
      lastSite: lastSiteFor(url),
      blocked: tab.blocked,
      shieldOn: settings().adblock && !inList(settings().siteOff, hostOf(url)),
      notice: tab.notice,
      dark: nativeTheme.shouldUseDarkColors
    });
    layout();
  }, 30);
}

// The top bar is hidden only while the window is fullscreen; in a window it is shown.
function barDefault() {
  return !!win && !win.isDestroyed() && win.isFullScreen();
}

// ---------- Steam overlay ----------
// Steam gives no signal when its overlay opens, but the window loses focus while it is up. Then the
// pad must not move the pointer, videos pause (and carry on when it closes), and the picture is
// redrawn, because the overlay's last frame can stay on screen until something moves.
let overlayOpen = false;
const PAUSE_VIDEOS = "(()=>{for(const v of document.querySelectorAll('video'))if(!v.paused&&!v.ended){v.__cvPaused=true;v.pause();}})()";
const RESUME_VIDEOS = "(()=>{for(const v of document.querySelectorAll('video'))if(v.__cvPaused){v.__cvPaused=false;v.play().catch(()=>{});}})()";

function setOverlay(open) {
  if (!steamActive.value || !win || win.isDestroyed() || open === overlayOpen) return;
  overlayOpen = open;
  for (const t of tabs.values()) {
    const wc = t.view.webContents;
    if (wc.isDestroyed()) continue;
    for (const frame of wc.mainFrame?.framesInSubtree ?? []) {
      try { frame.send('steam-overlay', open); frame.executeJavaScript(open ? PAUSE_VIDEOS : RESUME_VIDEOS).catch(() => {}); } catch { /* frame gone */ }
    }
  }
  if (!open) refreshPicture();
}

function refreshPicture() {
  const redraw = () => {
    if (!win || win.isDestroyed()) return;
    layout();
    toolbar.webContents.invalidate();
    for (const t of tabs.values()) if (!t.view.webContents.isDestroyed()) t.view.webContents.invalidate();
  };
  // A one-pixel resize forces a full repaint; then the real size is put back.
  const tab = activeTab();
  if (tab) {
    const [width, height] = win.getContentSize();
    const top = tab.view.getBounds().y;
    tab.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top - 1) });
  }
  setTimeout(redraw, 50);
  setTimeout(redraw, 350);
}

// The top bar slides in and out. barH is the height of bar currently showing; while it changes the
// bar view moves down from above the window and the page is pushed down by the same amount.
const BAR_SLIDE_MS = 240;
let barH = null; // null until the first layout
let barAnim = null; // { timer, from, to, start }

function barTarget() {
  const tab = activeTab();
  const full = fullscreenId !== null && fullscreenId === activeId;
  return full || toolbarHidden ? 0 : TOOLBAR_HEIGHT + (tab?.notice ? NOTICE_HEIGHT : 0);
}

function applyLayout(shown, target) {
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize();
  const full = Math.max(shown, target);
  toolbar.setBounds({ x: 0, y: Math.round(shown - full), width, height: full });
  toolbar.setVisible(shown > 0);
  const top = Math.round(shown);
  for (const t of tabs.values()) {
    t.view.setVisible(t.id === activeId);
    if (t.id === activeId) t.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  }
}

function stopBarAnim() {
  if (barAnim) clearInterval(barAnim.timer);
  barAnim = null;
}

function startBarAnim(to) {
  const from = barH;
  stopBarAnim();
  const anim = barAnim = { from, to, start: Date.now(), timer: null };
  anim.timer = setInterval(() => {
    if (barAnim !== anim || !win || win.isDestroyed()) return stopBarAnim();
    const t = Math.min(1, (Date.now() - anim.start) / BAR_SLIDE_MS);
    const eased = 1 - Math.pow(1 - t, 3); // ease out
    barH = anim.from + (anim.to - anim.from) * eased;
    if (t >= 1) { barH = anim.to; stopBarAnim(); }
    applyLayout(barH, anim.to);
  }, 16);
}

// animate: slide to the new bar height instead of jumping. A layout that is not animated lets a
// running slide carry on (state pushes and resizes call layout all the time).
function layout(animate = false) {
  if (!win || win.isDestroyed()) return;
  const target = barTarget();
  if (barAnim) {
    if (barAnim.to !== target) startBarAnim(target);
    else applyLayout(barH, target);
    return;
  }
  if (animate === true && barH !== null && barH !== target) return startBarAnim(target);
  barH = target;
  applyLayout(target, target);
}

// ---------- top bar ----------

function setToolbarHidden(hidden, revealed = false, animate = true) {
  toolbarHidden = hidden;
  toolbarRevealed = revealed;
  mouseBar = false;
  // Pages show their own small History and Settings buttons while the bar is hidden.
  for (const t of tabs.values()) if (!t.view.webContents.isDestroyed()) t.view.webContents.send('toolbar-hidden', hidden);
  layout(animate);
  pushState();
}

// Typing an address needs the bar: show it, and hide it again after the address is sent.
function revealToolbar() {
  if (toolbarHidden) setToolbarHidden(false, true);
}

// ---------- tabs ----------

function load(tab, url, options) {
  tab.pendingUrl = url;
  // Failures are reported through "did-fail-load".
  tab.view.webContents.loadURL(url, options).catch(() => {});
}

function selectTab(id) {
  if (!tabs.has(id)) return;
  if (id !== activeId && !padBar?.keep) leaveBar();
  activeId = id;
  tabs.get(id).view.webContents.focus();
  layout();
  pushState();
}

function createTab({ url, background = false, adopt, deferLoad = false } = {}) {
  const view = adopt
    ? new WebContentsView({ webContents: adopt })
    : new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.setBackgroundColor('#ffffff');
  const wc = view.webContents;
  const tab = { id: wc.id, view, blocked: 0, notice: null, lastClick: 0, pendingUrl: url };
  tabs.set(tab.id, tab);
  win.contentView.addChildView(view);
  wireTab(tab);
  if (url && !adopt && !deferLoad) load(tab, url);
  if (!background || activeId === null) selectTab(tab.id);
  else { layout(); pushState(); }
  return tab;
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab || closing) return;
  if (!tab.view.webContents.isDestroyed()) remember(urlOf(tab));
  const order = [...tabs.keys()];
  const index = order.indexOf(id);
  tabs.delete(id);
  win.contentView.removeChildView(tab.view);
  if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  if (!tabs.size) return createTab({ url: homeUrl() });
  if (activeId === id) selectTab(order[index + 1] ?? order[index - 1]);
  else pushState();
}

// Gets a tab away from a blocked site. A tab opened just for that site is closed;
// otherwise the tab returns to the page it showed before.
function leaveBlocked(tab, url) {
  // Deferred so Chromium can finish with the cancelled navigation first.
  setTimeout(() => {
    const wc = tab.view.webContents;
    if (!tabs.has(tab.id) || wc.isDestroyed()) return;
    const notice = blockedNotice(url);
    const opener = tabs.get(tab.openerId);
    if (opener && !tab.hasPage) {
      opener.notice = notice;
      closeTab(tab.id);
      selectTab(opener.id);
      return;
    }
    tab.notice = notice;
    // Nothing to do if the previous page is still on screen.
    if (isBlockedSite(wc.getURL()) || !wc.getURL()) {
      tab.keepNotice = true;
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      else load(tab, lastSiteFor(url) || homeUrl());
    }
    pushState();
  }, 100);
}

function wireTab(tab) {
  const wc = tab.view.webContents;
  const visited = url => {
    if (isBlockedSite(url)) return leaveBlocked(tab, url);
    if (isWeb(url)) tab.hasPage = true;
    tab.pendingUrl = url;
    remember(url);
    history.add(url, wc.getTitle());
    pushState();
  };

  wc.on('input-event', (_e, input) => {
    if (input.type === 'mouseDown' || input.type === 'gestureTap') tab.lastClick = Date.now();
  });
  wc.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Enter') tab.lastClick = Date.now();
  });
  wc.on('did-start-navigation', details => {
    if (!details.isMainFrame || details.isSameDocument) return;
    tab.blocked = 0;
    if (!tab.keepNotice) tab.notice = null;
    tab.keepNotice = false;
    pushState();
  });
  wc.on('did-navigate', (_e, url, code) => { if (code < 400) visited(url); else pushState(); });
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) visited(url); });
  wc.on('page-title-updated', (_e, title) => { history.setTitle(wc.getURL(), title); pushState(); });
  wc.on('did-start-loading', pushState);
  wc.on('did-stop-loading', pushState);
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: cancelled
    if (isBlockedSite(url)) return leaveBlocked(tab, url);
    tab.pendingUrl = url;
    tab.notice = { kind: 'error', text: code === -20 ? 'Blocked by a filter: ' + url : `Could not load ${url} (${description})` };
    pushState();
  });
  wc.on('dom-ready', () => {
    // No visible scrollbars; scrolling itself still works.
    wc.insertCSS('*{scrollbar-width:none!important}', { cssOrigin: 'user' }).catch(() => {});
    const url = wc.getURL();
    if (!isWeb(url)) return;
    const hideAds = settings().adblock && !inList(settings().siteOff, hostOf(url));
    // Also hide links and banners that lead to blocked sites.
    const links = settings().blockedSites.filter(d => /^[a-z0-9.-]+$/.test(d))
      .map(d => `a[href*="${d}"]{display:none!important}`);
    const css = [hideAds ? engine.cosmeticCss(url) : '', ...links].filter(Boolean).join('\n');
    if (css) wc.insertCSS(css, { cssOrigin: 'user' }).catch(() => {});
  });
  wc.on('enter-html-full-screen', () => { fullscreenId = tab.id; layout(); });
  wc.on('leave-html-full-screen', () => { fullscreenId = null; layout(); });
  wc.on('destroyed', () => { if (tabs.has(tab.id)) closeTab(tab.id); });

  // Stop same-tab redirects early so the current page stays on screen.
  const guard = (event, url) => {
    if (!isBlockedSite(url)) return;
    event.preventDefault();
    leaveBlocked(tab, url);
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);

  wc.setWindowOpenHandler(details => {
    if (isBlockedSite(details.url)) {
      tab.blocked++;
      tab.notice = blockedNotice(details.url);
      pushState();
      return { action: 'deny' };
    }
    const verdict = decidePopup({
      url: details.url, openerUrl: wc.getURL(), disposition: details.disposition,
      lastClick: tab.lastClick, now: Date.now(), settings: settings(), engine
    });
    if (verdict === 'block') {
      tab.blocked++; // still counted on the shield, but no banner is shown
      pushState();
      return { action: 'deny' };
    }
    tab.lastClick = 0; // one tab per click
    return {
      action: 'allow',
      outlivesOpener: true,
      // Pop-ups (Google sign-in uses them) get the same isolated, persistent setup as tabs.
      overrideBrowserWindowOptions: { webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } },
      createWindow: options => {
        const background = details.disposition === 'background-tab';
        const child = createTab({ background, adopt: options.webContents, url: details.url, deferLoad: true });
        child.openerId = tab.id;
        if (!options.webContents) load(child, details.url, { httpReferrer: details.referrer });
        return child.view.webContents;
      }
    };
  });

  wc.on('context-menu', (_e, p) => {
    const items = [];
    if (isWeb(p.linkURL)) items.push(
      { label: 'Open link in new tab', click: () => createTab({ url: p.linkURL, background: true }) },
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
      { type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'paste' });
    items.push({ role: 'copy' }, { role: 'selectAll' }, { type: 'separator' },
      { label: 'Set this page as home', enabled: isWeb(wc.getURL()), click: () => setHome(wc.getURL()) },
      { label: 'Add to home screen', enabled: isWeb(wc.getURL()), click: () => addToHome(wc.getURL(), wc.getTitle()) },
      { label: 'Create desktop shortcut', enabled: isWeb(wc.getURL()) && process.platform !== 'darwin', click: () => {
        try { makeShortcut({ url: wc.getURL(), name: wc.getTitle() }); } catch (error) { tab.notice = { kind: 'error', text: error.message }; pushState(); }
      } });
    if (Date.now() - (tab.padRightClick || 0) < 1000) {
      tab.padRightClick = 0;
      const entries = items.filter(i => i.type !== 'separator' && i.enabled !== false);
      const roleNames = { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all' };
      tab.padMenu = entries.map(i => i.click || (() => wc[i.role]()));
      return wc.send('pad-menu', entries.map(i => i.label || roleNames[i.role]));
    }
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

// ---------- blocking ----------

function onBeforeRequest(details, callback) {
  const { url, resourceType } = details;
  if (isBlockedSite(url)) {
    const owner = details.webContents && tabs.get(details.webContents.id);
    if (owner) { owner.blocked++; pushState(); }
    return callback({ cancel: true });
  }
  if (!settings().adblock || !/^(https?|wss?):/i.test(url) || AUTH_HOSTS.has(hostOf(url))) return callback({});
  const tab = details.webContents ? tabs.get(details.webContents.id) : null;
  const pageUrl = resourceType === 'mainFrame' ? url : (tab ? tab.view.webContents.getURL() : details.referrer) || '';
  if (inList(settings().siteOff, hostOf(pageUrl))) return callback({});
  let frameUrl = '';
  try { frameUrl = details.frame?.url || ''; } catch { /* frame already gone */ }
  const source = resourceType !== 'mainFrame' && isWeb(frameUrl) ? frameUrl : pageUrl;
  const cancel = !engine.isPageAllowed(pageUrl) && engine.shouldBlock(url, resourceType, source);
  if (cancel && tab) { tab.blocked++; pushState(); }
  callback({ cancel });
}

function setupSession() {
  webSession = session.fromPartition(PARTITION);
  webSession.webRequest.onBeforeRequest(onBeforeRequest);
  // The same clean Chrome identity everywhere: tabs, pop-ups, and our own pages.
  const userAgent = chromeUserAgent();
  webSession.setUserAgent(userAgent);
  session.defaultSession.setUserAgent(userAgent);
  // Sec-CH-UA / Sec-CH-UA-Full-Version-List must agree with that User-Agent.
  // Exception: Google's sign-in hosts are told it is Electron, and client hints are left untouched.
  webSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!AUTH_HOSTS.has(hostOf(details.url))) return callback({ requestHeaders: alignClientHints(details.requestHeaders) });
    const requestHeaders = { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) if (name.toLowerCase() === 'user-agent') delete requestHeaders[name];
    requestHeaders['User-Agent'] = SIGN_IN_USER_AGENT;
    callback({ requestHeaders });
  });
  webSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'controller-preload.js') });
  webSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'youtube-preload.js') });
  // Camera, microphone, location, notifications etc. are denied.
  const allowed = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);
  webSession.setPermissionRequestHandler((_wc, permission, done) => done(allowed.has(permission)));
  webSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

// ---------- commands ----------

function makeShortcut(site) {
  if (!site) throw new Error('No such site.');
  createShortcut({
    site, platform: process.platform, env: process.env, execPath: process.execPath,
    // Started with "npm start", the app folder has to be passed to Electron too.
    appPath: process.defaultApp ? app.getAppPath() : '',
    desktop: app.getPath('desktop'), dataDir: app.getPath('userData'), nativeImage,
    writeShortcutLink: (...args) => shell.writeShortcutLink(...args)
  });
}

function addToHome(url, name) {
  settings().homeSites = changeSites(settings().homeSites, 'save', { url, name });
  store.save();
}

function setHome(url) {
  settings().homePage = url;
  store.save();
  pushState();
}

function toggleIn(key, host) {
  const list = settings()[key];
  settings()[key] = inList(list, host) ? list.filter(d => !domainMatches(host, d)) : [...list, host];
  store.save();
}

function shieldMenu() {
  const tab = activeTab();
  const host = hostOf(urlOf(tab));
  Menu.buildFromTemplate([
    { label: `Blocked on this page: ${tab.blocked}`, enabled: false },
    { type: 'separator' },
    { label: 'Ad blocker enabled', type: 'checkbox', checked: settings().adblock,
      click: () => { settings().adblock = !settings().adblock; store.save(); tab.view.webContents.reload(); pushState(); } },
    { label: host ? `Turn off blocking on ${host}` : 'Turn off blocking on this site', type: 'checkbox', enabled: !!host,
      checked: inList(settings().siteOff, host), click: () => { toggleIn('siteOff', host); tab.view.webContents.reload(); } },
    { label: host ? `Allow pop-ups on ${host}` : 'Allow pop-ups on this site', type: 'checkbox', enabled: !!host,
      checked: inList(settings().popupAllow, host), click: () => toggleIn('popupAllow', host) },
    { type: 'separator' },
    { label: 'Filter lists and settings…', click: openSettings }
  ]).popup({ window: win });
}

const commands = {
  navigate: text => {
    const url = toUrl(text, settings().searchUrl);
    if (url) { load(activeTab(), url); activeTab().view.webContents.focus(); }
    leaveBar();
    if (toolbarRevealed) setToolbarHidden(barDefault());
  },
  back: () => activeTab().view.webContents.navigationHistory.goBack(),
  forward: () => activeTab().view.webContents.navigationHistory.goForward(),
  reload: () => { const t = activeTab(); if (t.notice?.kind === 'error') load(t, urlOf(t)); else t.view.webContents.reload(); },
  stop: () => activeTab().view.webContents.stop(),
  dragStart, dragEnd, toggleMaximize,
  home: () => load(activeTab(), homeUrl()),
  history: () => {
    const open = [...tabs.values()].find(t => urlOf(t) === HISTORY_URL);
    if (open) selectTab(open.id); else createTab({ url: HISTORY_URL });
  },
  lastSite: () => { const url = lastSiteFor(urlOf(activeTab())); if (url) load(activeTab(), url); },
  setHome: () => { const url = urlOf(activeTab()); if (isWeb(url)) setHome(url); },
  newTab: () => { createTab({ url: homeUrl() }); focusAddress(); },
  selectTab,
  closeTab,
  shieldMenu,
  openSettings,
  toggleTheme: () => {
    settings().theme = nativeTheme.shouldUseDarkColors ? 'light' : 'dark';
    nativeTheme.themeSource = settings().theme;
    store.save();
    pushState();
  },
  dismissNotice: () => { activeTab().notice = null; pushState(); },
  openBlocked: () => {
    const { notice } = activeTab();
    activeTab().notice = null;
    if (notice?.url && isWeb(notice.url)) createTab({ url: notice.url });
  },
  allowPopups: () => {
    const host = hostOf(urlOf(activeTab()));
    if (host && !inList(settings().popupAllow, host)) toggleIn('popupAllow', host);
    commands.openBlocked();
  },
  ready: pushState
};

// ---------- fullscreen ----------

// --windowed / --fullscreen on the command line beat the saved setting.
function wantsFullscreen() {
  if (process.argv.includes('--windowed')) return false;
  if (process.argv.includes('--fullscreen')) return true;
  return !!settings().startFullscreen;
}

function toggleFullscreen() {
  const tab = activeTab();
  // A video that is fullscreen has to leave that first, or the page and window disagree.
  if (fullscreenId !== null && tab) {
    return void tab.view.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {});
  }
  win.setFullScreen(!win.isFullScreen());
}

function focusAddress() {
  revealToolbar();
  toolbar.webContents.focus();
  toolbar.webContents.send('focus-address');
}

// ---------- top bar with the pad ----------
// The pad pushes the pointer against the top edge, the bar appears, and a highlight moves along
// its items. The page keeps focus the whole time (Chromium only gives the pad to the focused
// page); the highlight is drawn by the bar, and an address is typed on the page's keyboard.

let padBar = null; // { item, address } while the pad is using the top bar

function barItems() {
  const tab = activeTab();
  const wc = tab.view.webContents;
  const url = urlOf(tab);
  const items = [...tabs.keys()].map(id => 'tab:' + id);
  items.push('newTab');
  if (wc.navigationHistory.canGoBack()) items.push('back');
  if (wc.navigationHistory.canGoForward()) items.push('forward');
  items.push('reload', 'home');
  items.push('history', 'address');
  items.push('toggleTheme', 'openSettings');
  return items;
}

const barRow = item => (item.startsWith('tab:') || item === 'newTab' ? 0 : 1);
const tellPages = on => { for (const t of tabs.values()) if (!t.view.webContents.isDestroyed()) t.view.webContents.send('pad-bar', on); };
const showBarFocus = () => { if (!toolbar.webContents.isDestroyed()) toolbar.webContents.send('pad-focus', padBar ? padBar.item : null); };

function enterBar() {
  const tab = activeTab();
  if (!tab || padBar) return;
  // No bar over a fullscreen video.
  if (fullscreenId !== null && fullscreenId === activeId) return void tab.view.webContents.send('pad-bar', false);
  padBar = { item: 'address', address: false };
  if (toolbarHidden) setToolbarHidden(false, true);
  showBarFocus();
  tellPages(true);
}

function leaveBar() {
  if (!padBar) return;
  padBar = null;
  showBarFocus();
  tellPages(false);
  if (toolbarRevealed) setToolbarHidden(barDefault());
}

function moveBar(step) {
  const items = barItems();
  const index = items.indexOf(padBar.item);
  padBar.item = items[Math.min(Math.max((index < 0 ? items.indexOf('address') : index) + step, 0), items.length - 1)];
  showBarFocus();
}

function moveBarRow(direction) {
  const items = barItems();
  if (direction === 'down') {
    if (barRow(padBar.item) === 0) padBar.item = 'address';
    else return leaveBar(); // down from the lower row goes back to the page
  } else if (barRow(padBar.item) === 1) padBar.item = items.find(i => i === 'tab:' + activeId) || items[0];
  showBarFocus();
}

function pressBar() {
  const item = padBar.item;
  if (!barItems().includes(item)) return;
  if (item === 'address') {
    padBar.address = true;
    return void activeTab().view.webContents.send('osk-address');
  }
  leaveBar();
  if (item.startsWith('tab:')) selectTab(Number(item.slice(4)));
  else if (item === 'newTab') createTab({ url: homeUrl() });
  else if (Object.hasOwn(commands, item)) commands[item]();
}

// X (or View) on the bar closes the highlighted tab, or the current tab when another item is
// highlighted. The bar stays open so several tabs can be closed in a row.
function closeBarTab() {
  const id = padBar.item.startsWith('tab:') ? Number(padBar.item.slice(4)) : activeId;
  if (!tabs.has(id)) return;
  const index = [...tabs.keys()].indexOf(id);
  padBar.keep = true;
  closeTab(id);
  if (!padBar) return;
  padBar.keep = false;
  const rest = [...tabs.keys()];
  padBar.item = 'tab:' + rest[Math.min(index, rest.length - 1)];
  tellPages(true); // the tab on screen may be a different page now
  showBarFocus();
}

const barActions = {
  'bar-close-tab': closeBarTab,
  'bar-left': () => moveBar(-1), 'bar-right': () => moveBar(1),
  'bar-up': () => moveBarRow('up'), 'bar-down': () => moveBarRow('down'),
  'bar-press': pressBar, 'bar-close': leaveBar
};

// ---------- game controller ----------

function switchTab(step) {
  const order = [...tabs.keys()];
  selectTab(order[(order.indexOf(activeId) + step + order.length) % order.length]);
}

// On-screen keyboard: text goes to whichever frame has focus. Only the tab on screen may type.
const oskKeys = { Backspace: 'Backspace', Enter: 'Enter', Left: 'Left', Right: 'Right' };
function onKeyboard(event, message) {
  const tab = activeTab();
  if (!settings().keyboard || !tab || event.sender !== tab.view.webContents || !win.isFocused()) return;
  const wc = tab.view.webContents;
  const { text, key } = message || {};
  if (typeof text === 'string') {
    // A few printable characters at a time; never control characters.
    if (text.length && text.length <= 8 && !/[\u0000-\u001f\u007f]/.test(text)) wc.insertText(text);
  } else if (typeof key === 'string' && Object.hasOwn(oskKeys, key)) {
    const keyCode = oskKeys[key];
    tab.lastClick = Date.now();
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
}

const padKeys = { space: 'Space', fullscreen: 'F', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
const padCommands = {
  back: commands.back, forward: commands.forward, reload: commands.reload, home: commands.home,
  lastSite: commands.lastSite, closeTab: () => closeTab(activeId),
  prevTab: () => switchTab(-1), nextTab: () => switchTab(1)
};

// Cloudflare's "verify you are human" box checks that a click looks like a person's: a screen position that
// differs from the page position, the pointer arriving over the box first, and a press that lasts a moment.
// So pad clicks carry real screen coordinates, approach the target, pause, and hold the button briefly.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function mouseEvent(tab, type, at, extra) {
  const content = win.getContentBounds?.() ?? { x: 0, y: 0 };
  const view = tab.view.getBounds?.() ?? { x: 0, y: 0 };
  return { type, x: at.x, y: at.y, globalX: content.x + view.x + at.x, globalY: content.y + view.y + at.y, ...extra };
}

function moveBy(tab, at) {
  const last = tab.padAt;
  tab.padAt = at;
  return last ? { movementX: at.x - last.x, movementY: at.y - last.y } : {};
}

// Events sent with webContents.sendInputEvent reach only the page itself, not frames from another site, and
// Cloudflare's "verify you are human" box is such a frame. The browser's own debugging protocol routes a click
// to whatever frame is under the pointer, so pad clicks go through it (attached only for the click), and fall
// back to sendInputEvent if it cannot be used (for example while DevTools is open on the tab).
const CDP_TYPES = { mouseMove: 'mouseMoved', mouseDown: 'mousePressed', mouseUp: 'mouseReleased' };

async function padClick(tab, at, button, css) {
  if (tab.padClicking) return; // one click at a time
  tab.padClicking = true;
  const wc = tab.view.webContents;
  const live = () => tabs.get(tab.id) === tab && !wc.isDestroyed();
  let attached = false;
  try {
    if (wc.debugger && !wc.debugger.isAttached()) { wc.debugger.attach('1.3'); attached = true; }
  } catch { /* DevTools is using it: fall back */ }
  const viaCdp = !!wc.debugger?.isAttached?.();
  const send = async (type, point, extra) => {
    if (viaCdp) {
      try {
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type: CDP_TYPES[type], x: point.cx, y: point.cy, pointerType: 'mouse',
          button: type === 'mouseMove' ? 'none' : button,
          buttons: type === 'mouseDown' ? (button === 'right' ? 2 : 1) : 0,
          clickCount: type === 'mouseMove' ? 0 : 1
        });
        return;
      } catch { /* use sendInputEvent below */ }
    }
    wc.sendInputEvent(mouseEvent(tab, type, point.at, extra));
  };
  try {
    wc.focus();
    // Move first, in a few small steps, so hover-only controls (video player overlays, menus, the human check)
    // see the pointer arrive before the press.
    for (const [dx, dy] of [[-8, -5], [-4, -2], [0, 0]]) {
      const step = { x: Math.max(0, at.x + dx), y: Math.max(0, at.y + dy) };
      await send('mouseMove', { at: step, cx: Math.max(0, css.x + dx), cy: Math.max(0, css.y + dy) }, moveBy(tab, step));
      await sleep(18);
      if (!live()) return;
    }
    await sleep(70);
    if (!live()) return;
    const here = { at, cx: css.x, cy: css.y };
    await send('mouseDown', here, { button, clickCount: 1 });
    await sleep(70);
    if (!live()) return;
    await send('mouseUp', here, { button, clickCount: 1 });
  } finally {
    tab.padClicking = false;
    if (attached) { try { wc.debugger.detach(); } catch { /* already gone */ } }
  }
}

function onController(event, message) {
  // Pad messages can still arrive while the app is closing; the window is gone by then.
  if (closing || !win || win.isDestroyed()) return;
  const tab = activeTab();
  // Only the tab on screen, in a focused window, may be driven.
  if (!settings().controller || !tab || event.sender !== tab.view.webContents || !win.isFocused()) return;
  const wc = tab.view.webContents;
  const { action, x, y, dx, dy, text } = message || {};
  tab.lastPadMove = Date.now();
  if (action === 'quit') { closing = true; return app.quit(); } // Menu + RB
  if (action === 'bar-open') return enterBar();
  if (Object.hasOwn(barActions, action)) return padBar ? barActions[action]() : wc.send('pad-bar', false);
  if (action === 'address-go') {
    // The address was typed on the page's keyboard for the top bar.
    if (padBar?.address && typeof text === 'string' && text.length <= 2000) { leaveBar(); commands.navigate(text); }
    return;
  }
  if (action === 'address-cancel') { if (padBar) padBar.address = false; return; }
  if (Object.hasOwn(padCommands, action)) return padCommands[action]();
  if (Object.hasOwn(padKeys, action)) {
    const keyCode = padKeys[action];
    tab.lastClick = Date.now();
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    return wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const zoom = wc.getZoomFactor();
  const at = { x: Math.round(x * zoom), y: Math.round(y * zoom) };
  if (action === 'rightClick') {
    tab.padRightClick = Date.now(); // the context menu that follows is drawn in the page
    padClick(tab, at, 'right', { x, y });
  } else if (action === 'move') wc.sendInputEvent(mouseEvent(tab, 'mouseMove', at, moveBy(tab, at)));
  else if (action === 'scroll' && Number.isFinite(dx) && Number.isFinite(dy)) {
    wc.sendInputEvent({ type: 'mouseWheel', ...at, deltaX: -dx, deltaY: -dy, canScroll: true });
  } else if (action === 'click') {
    tab.lastClick = Date.now();
    padClick(tab, at, 'left', { x, y });
  }
}

// ---------- settings window ----------

function settingsSnapshot() {
  const { recent, ...rest } = settings();
  return {
    ...rest, lists: rest.lists.map(l => ({ ...l, ...lists.status(l.url) })), stats: engine.stats,
    steam: { launched: launchedFromSteam(), active: steamActive.value, wouldBeActive: wantsSteamOverlay({ setting: rest.steamOverlay }) }
  };
}

// Settings open in a tab, like History, so the controller pointer and on-screen keyboard work there.
function openSettings() {
  const open = [...tabs.values()].find(t => urlOf(t) === SETTINGS_URL);
  if (open) selectTab(open.id);
  else createTab({ url: SETTINGS_URL }).view.webContents.once('destroyed', () => googleAuth.cancel());
  activeTab()?.view.webContents.focus();
}

// Only our own Settings page, in the top frame of a tab, may read or change settings.
const fromSettings = event => tabs.has(event.sender.id) && event.senderFrame?.url === SETTINGS_URL && !event.senderFrame.parent;

const cleanHosts = value => [...new Set(String(value).split(/[\s,]+/)
  .map(v => hostOf(/^https?:/i.test(v) ? v : 'http://' + v)).filter(Boolean))];

async function saveSettings(next) {
  const s = settings();
  const home = String(next.homePage).trim();
  try { s.homePage = home ? new URL(/^https?:\/\//i.test(home) ? home : 'https://' + home).href : ''; } catch { /* keep the old one */ }
  if (/^https:\/\//.test(next.searchUrl)) s.searchUrl = next.searchUrl;
  s.adblock = !!next.adblock;
  s.youtubeAds = !!next.youtubeAds;
  if (['system', 'light', 'dark'].includes(next.theme)) s.theme = next.theme;
  nativeTheme.themeSource = s.theme;
  s.forceDark = !!next.forceDark;
  s.controller = !!next.controller;
  s.keyboard = !!next.keyboard;
  s.hideCursor = !!next.hideCursor;
  s.mouseEdgeBar = !!next.mouseEdgeBar;
  // Every frame of every tab (video players often live in frames).
  for (const t of tabs.values()) {
    const wc = t.view.webContents;
    if (wc.isDestroyed()) continue;
    for (const frame of wc.mainFrame?.framesInSubtree ?? []) { try { frame.send('cursor-hidden', s.hideCursor); } catch { /* frame gone */ } }
  }
  if (['auto', 'on', 'off'].includes(next.steamOverlay)) s.steamOverlay = next.steamOverlay;
  for (const t of tabs.values()) if (!t.view.webContents.isDestroyed()) t.view.webContents.send('osk-enabled', s.keyboard);
  s.startFullscreen = !!next.startFullscreen;
  s.blockedSites = cleanHosts(next.blockedSites);
  if (['smart', 'strict', 'off'].includes(next.popupMode)) s.popupMode = next.popupMode;
  s.popupAllow = cleanHosts(next.popupAllow);
  s.siteOff = cleanHosts(next.siteOff);
  s.myFilters = String(next.myFilters);
  s.lists = next.lists.filter(l => /^https:\/\//i.test(l.url))
    .map(l => ({ title: String(l.title || l.url), url: String(l.url), enabled: !!l.enabled }));
  store.save();
  setToolbarHidden(barDefault());
  rebuildEngine();
  await updateLists(false);
  return settingsSnapshot();
}

// ---------- Google account ----------

// Settings window only. Handlers take no arguments and return status, never tokens.
function setupGoogleIpc() {
  const handle = (channel, action) => ipcMain.handle(channel, async event => {
    if (!fromSettings(event)) throw new Error('forbidden');
    try {
      return { ok: true, status: await action() };
    } catch (error) {
      // Only our own messages reach the window.
      const message = error.name === 'OAuthError' ? error.message : 'Something went wrong with Google sign-in.';
      return { ok: false, error: message, status: await googleAuth.status() };
    }
  });
  handle('google:status', () => googleAuth.status());
  handle('google:sign-in', async () => {
    const status = await googleAuth.signIn();
    if (win && !win.isDestroyed()) { win.focus(); openSettings(); } // come back from the system browser
    return status;
  });
  handle('google:cancel', () => { googleAuth.cancel(); return googleAuth.status(); });
  handle('google:sign-out', () => googleAuth.signOut());
}

// Only our own UI pages may call into the main process.
const fromUi = (event, contents) => !!contents && !contents.isDestroyed() && event.sender === contents;

function setupIpc() {
  setupGoogleIpc();
  ipcMain.on('command', (event, name, arg) => {
    if (!fromUi(event, toolbar.webContents) || !Object.hasOwn(commands, name)) return;
    commands[name](arg);
    // Clicking a toolbar button leaves focus in the toolbar, and Chromium only hands
    // gamepad input to the focused page. Give focus back unless the command is about
    // typing an address or opening another window.
    if (!KEEP_TOOLBAR_FOCUS.has(name)) activeTab()?.view.webContents.focus();
  });
  ipcMain.on('controller', onController);
  ipcMain.on('pad-menu-choice', (event, index) => {
    const tab = activeTab();
    if (!tab || event.sender !== tab.view.webContents) return;
    const run = Number.isInteger(index) ? tab.padMenu?.[index] : null;
    tab.padMenu = null; // one choice per menu
    run?.();
  });
  ipcMain.on('youtube-adblock', (event, host) => {
    const s = settings();
    event.returnValue = tabs.has(event.sender.id) && s.adblock && s.youtubeAds && !inList(s.siteOff, String(host));
  });
  // The real mouse touching the top edge shows the bar; leaving it hides the bar again.
  ipcMain.on('mouse-edge', (event, kind) => {
    const tab = activeTab();
    if (!settings().mouseEdgeBar || !tab || event.sender !== tab.view.webContents || padBar) return;
    if (Date.now() - (tab.lastPadMove || 0) < 500) return; // that was the pad's pointer
    if (kind === 'edge' && toolbarHidden) {
      setToolbarHidden(false, true);
      mouseBar = true;
    } else if (kind === 'away' && mouseBar) {
      if (toolbar.webContents.isFocused?.()) return; // an address is being typed
      setToolbarHidden(barDefault());
    }
  });
  ipcMain.on('osk', onKeyboard);
  // Frames tell the top frame (which draws the keyboard) when one of their text boxes has focus.
  ipcMain.on('osk-field', (event, message) => {
    const tab = activeTab();
    if (!tab || event.sender !== tab.view.webContents || typeof message?.id !== 'string') return;
    tab.view.webContents.send('osk-field', { id: message.id.slice(0, 32), active: !!message.active });
  });
  ipcMain.handle('osk-enabled', () => settings().keyboard);
  // A page load takes the last answer; opening the keyboard asks Windows again.
  ipcMain.handle('osk-layouts', async (_event, fresh) => {
    if (fresh || !keyboardLayouts.length) keyboardLayouts = await readKeyboardLayouts();
    return { layouts: keyboardLayouts, current: settings().keyboardLayout };
  });
  ipcMain.on('osk-layout', (_event, id) => {
    if (typeof id !== 'string' || id.length > 20 || id === settings().keyboardLayout) return;
    settings().keyboardLayout = id;
    store.save();
  });
  // The pad took over (the real cursor hides) or the real mouse did (it comes back): every frame of that tab hears it.
  // Middle-click on a link (sent by the page's own listener): the link opens in a new tab behind this one.
  ipcMain.on('open-link-tab', (event, url) => {
    const tab = tabs.get(event.sender.id);
    if (!tab || typeof url !== 'string' || url.length > 8000 || !isWeb(url)) return;
    if (isBlockedSite(url)) return void leaveBlocked(tab, url);
    createTab({ url, background: true });
  });
  ipcMain.on('pad-active', (event, active) => {
    const tab = tabs.get(event.sender.id);
    if (!tab || typeof active !== 'boolean') return;
    tab.padActive = active;
    for (const frame of tab.view.webContents.mainFrame?.framesInSubtree ?? []) { try { frame.send('pad-active', active); } catch { /* frame gone */ } }
  });
  ipcMain.handle('pad-active', event => !!tabs.get(event.sender.id)?.padActive);
  ipcMain.handle('cursor-hidden', event => (tabs.has(event.sender.id) ? settings().hideCursor : false));
  ipcMain.handle('controller-enabled', () => settings().controller);
  ipcMain.handle('toolbar-hidden', () => toolbarHidden);
  // Only our own home screen may read or change its sites.
  ipcMain.handle('home-sites', (event, action, arg) => {
    if (event.senderFrame?.url.split(/[?#]/)[0] !== BUILTIN_HOME || event.senderFrame.parent) throw new Error('forbidden');
    if (action === 'background' || action === 'set-background') {
      const file = path.join(app.getPath('userData'), 'background.txt');
      if (action === 'set-background') writeBackground(file, arg);
      return readBackground(file);
    }
    if (action === 'shortcut') {
      makeShortcut(settings().homeSites[arg]);
    } else if (action !== 'get') {
      settings().homeSites = changeSites(settings().homeSites, action, arg);
      store.save();
    }
    return settings().homeSites;
  });
  // Only our own History page (never a website) may read or change the history.
  ipcMain.handle('history', (event, action, arg) => {
    if (event.senderFrame?.url !== HISTORY_URL || event.senderFrame.parent) throw new Error('forbidden');
    if (action === 'remove') history.remove([].concat(arg).map(String));
    else if (action === 'removeSite') history.removeSite(String(arg));
    else if (action === 'clear') history.clear();
    return history.groups();
  });
  ipcMain.handle('settings', async (event, action, payload) => {
    if (!fromSettings(event)) throw new Error('forbidden');
    if (action === 'save') return saveSettings(payload);
    if (action === 'update') await updateLists(true);
    return settingsSnapshot();
  });
}

// ---------- window ----------

function buildMenu() {
  const item = (accelerator, click) => ({ label: accelerator, accelerator, click });
  const zoom = delta => () => {
    const wc = activeTab().view.webContents;
    wc.setZoomLevel(delta === 0 ? 0 : wc.getZoomLevel() + delta);
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Browser', submenu: [
      item('CmdOrCtrl+T', commands.newTab),
      item('CmdOrCtrl+W', () => closeTab(activeId)),
      item('CmdOrCtrl+L', focusAddress),
      item('CmdOrCtrl+R', commands.reload),
      item('F5', commands.reload),
      item('F11', toggleFullscreen),
      item('CmdOrCtrl+Shift+B', () => setToolbarHidden(!toolbarHidden)),
      item('Alt+Left', commands.back),
      item('Alt+Right', commands.forward),
      item('Alt+Home', commands.home),
      item('CmdOrCtrl+Shift+T', commands.lastSite),
      item('CmdOrCtrl+H', commands.history),
      item('CmdOrCtrl+=', zoom(0.5)),
      item('CmdOrCtrl+-', zoom(-0.5)),
      item('CmdOrCtrl+0', zoom(0)),
      { role: 'quit' }
    ] },
    { role: 'editMenu' }
  ]));
}

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { color: dark ? '#17191d' : '#dfe3e8', symbolColor: dark ? '#e6e8eb' : '#1b1f24', height: 36 };
}

function hideMenuBar() {
  if (!win || win.isDestroyed()) return;
  win.setAutoHideMenuBar?.(false);
  win.setMenuBarVisibility(false);
}

// The tab strip is not a native drag area (tools that act on a title bar, such as a middle-click that
// moves windows between monitors, would react to it), so the window is dragged from here.
let dragTimer = null;

function dragEnd() {
  if (dragTimer) clearInterval(dragTimer);
  dragTimer = null;
}

function dragStart() {
  dragEnd();
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  const start = screen.getCursorScreenPoint();
  let b = win.getBounds();
  if (win.isMaximized()) {
    const ratio = (start.x - b.x) / b.width;
    win.unmaximize();
    const n = win.getBounds();
    b = { ...n, x: Math.round(start.x - ratio * n.width), y: start.y - 16 };
    win.setBounds(b);
  }
  const began = Date.now();
  dragTimer = setInterval(() => {
    if (!win || win.isDestroyed() || Date.now() - began > 60000) return dragEnd();
    const p = screen.getCursorScreenPoint();
    win.setBounds({ x: b.x + p.x - start.x, y: b.y + p.y - start.y, width: b.width, height: b.height });
  }, 8);
}

function toggleMaximize() {
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
}

function createWindow() {
  win = new BaseWindow({ icon: appIcon(), width: 1200, height: 800, minWidth: 640, minHeight: 400, title: 'CouchBrowse', fullscreen: wantsFullscreen(),
    // No title bar: the top bar's tab strip is the drag area, and Windows keeps its min/max/close buttons over it.
    titleBarStyle: 'hidden', titleBarOverlay: overlayColors() });
  toolbar = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true } });
  win.contentView.addChildView(toolbar);
  toolbar.webContents.loadFile(ui('toolbar.html'));
  buildMenu();
  toolbarHidden = barDefault();
  // The menu only carries the keyboard shortcuts; its bar (Browser, Edit) is never shown.
  hideMenuBar();
  setImmediate(hideMenuBar);
  win.on('show', hideMenuBar);
  // A bar shown only for typing an address goes away when focus leaves it.
  toolbar.webContents.on('blur', () => { if (toolbarRevealed) setToolbarHidden(barDefault()); });
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) win.setTitleBarOverlay?.(overlayColors()); });
  // Focus is lost to the Steam overlay.
  win.on('blur', () => setTimeout(() => {
    if (!win.isDestroyed() && !win.isFocused()) setOverlay(true);
  }, 150));
  win.on('focus', () => setOverlay(false));
  win.on('resize', () => layout());
  win.on('enter-full-screen', () => { setToolbarHidden(barDefault(), false, false); hideMenuBar(); });
  win.on('leave-full-screen', () => { setToolbarHidden(barDefault(), false, false); hideMenuBar(); });
  win.on('closed', () => { closing = true; app.quit(); });
  app.on('before-quit', () => {
    closing = true;
    history.flush();
    // Write cookies and storage to disk now, so a login survives the next start.
    webSession.flushStorageData();
    webSession.cookies.flushStore().catch(() => {});
  });
  createTab({ url: process.argv.includes('--self-check') ? SELFCHECK_URL : urlFromArgs(process.argv) || homeUrl() });
}

// Read before it is replaced below: Google's sign-in hosts get the app's real identity.
const SIGN_IN_USER_AGENT = electronUserAgent(app.userAgentFallback);
// A clean Chrome User-Agent for every session that does not set its own.
app.userAgentFallback = chromeUserAgent();

// Settings, logins and history live in %APPDATA%\CouchBrowse.

// A shortcut clicked while the browser is open hands its site to the running window.
if (!app.requestSingleInstanceLock({ openUrl: urlFromArgs(process.argv) })) app.quit();
else {
  // Chromium switches must be set before the app is ready.
  // Not automated: keeps navigator.webdriver false.
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
  const early = createStore(app.getPath('userData')).data;
  if (early.forceDark) app.commandLine.appendSwitch('enable-features', 'WebContentsForceDark');
  steamActive.value = applySteamSwitches(app.commandLine, { setting: early.steamOverlay });
  app.on('second-instance', (_event, argv, _cwd, data) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const url = urlFromArgs([`--open-url=${data?.openUrl || ''}`]) || urlFromArgs(argv || []);
    if (url) createTab({ url });
  });
  app.whenReady().then(() => {
    const dir = app.getPath('userData');
    store = createStore(dir);
    lists = createLists(path.join(dir, 'lists'), (url, options) => net.fetch(url, options));
    engine = lists.build(settings());
    history = createHistory(dir);
    googleAuth = createGoogleAuth({
      dir, safeStorage,
      fetch: (url, options) => net.fetch(url, options),
      openExternal: url => shell.openExternal(url)
    });
    nativeTheme.themeSource = settings().theme;
    nativeTheme.on('updated', pushState);
    setupSession();
    setupIpc();
    createWindow();
    updateLists(false);
  });
  app.on('window-all-closed', () => app.quit());
}
