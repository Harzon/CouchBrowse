'use strict';
const $ = id => document.getElementById(id);
const send = window.shield.command;
let state = { tabs: [], activeId: null, loading: false };
let shownTab = null;
let padFocus = null; // the item the gamepad has highlighted

function applyPadFocus() {
  for (const el of document.querySelectorAll('.padfocus')) el.classList.remove('padfocus');
  if (!padFocus) return;
  const el = padFocus.startsWith('tab:') ? document.querySelector('[data-tab="' + padFocus.slice(4) + '"]') : $(padFocus);
  if (!el) return;
  el.classList.add('padfocus');
  el.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
}


for (const id of ['newTab', 'back', 'forward', 'home', 'history', 'shieldMenu', 'toggleTheme', 'openSettings', 'dismissNotice', 'openBlocked', 'allowPopups']) {
  $(id).addEventListener('click', () => send(id));
}
$('reload').addEventListener('click', () => send(state.loading ? 'stop' : 'reload'));
$('form').addEventListener('submit', e => { e.preventDefault(); send('navigate', $('address').value); $('address').blur(); });
$('address').addEventListener('focus', () => $('address').select());

window.shield.onPadFocus(id => { padFocus = typeof id === 'string' ? id : null; applyPadFocus(); });
window.shield.onFocusAddress(() => { $('address').focus(); $('address').select(); });
window.shield.onState(next => {
  state = next;
  $('tabs').replaceChildren(...state.tabs.map(tab => {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeId ? ' active' : '');
    el.dataset.tab = tab.id;
    const title = document.createElement('span');
    title.textContent = (tab.loading ? '… ' : '') + tab.title;
    const close = document.createElement('button');
    close.textContent = '✕';
    close.title = 'Close tab';
    close.addEventListener('click', e => { e.stopPropagation(); send('closeTab', tab.id); });
    el.append(title, close);
    el.addEventListener('mousedown', e => {
      if (e.target === close) return;
      if (e.button === 1) send('closeTab', tab.id); else send('selectTab', tab.id);
    });
    return el;
  }));
  if (document.activeElement !== $('address') || shownTab !== state.activeId) $('address').value = state.url;
  shownTab = state.activeId;
  $('back').disabled = !state.canBack;
  $('forward').disabled = !state.canForward;
  $('reload').textContent = state.loading ? '✕' : '⟳';
  $('count').textContent = state.blocked;
  $('toggleTheme').textContent = state.dark ? '☀' : '☾';
  $('shieldMenu').classList.toggle('off', !state.shieldOn);
  applyPadFocus();
  $('notice').hidden = !state.notice;
  if (state.notice) {
    $('noticeText').textContent = state.notice.text;
    $('openBlocked').hidden = $('allowPopups').hidden = state.notice.kind !== 'popup';
  }
});
send('ready');

// Middle-click on the bar does nothing (no auto-scroll, no window moves).
document.addEventListener('mousedown', e => { if (e.button === 1 && !e.target.closest('.tab')) e.preventDefault(); });
document.addEventListener('auxclick', e => { if (e.button === 1 && !e.target.closest('.tab')) e.preventDefault(); });

// Dragging the window by the empty part of the tab strip (the strip is not a native drag area).
$('tabbar').addEventListener('mousedown', e => {
  if (e.button !== 0 || e.target.closest('.tab, button')) return;
  send('dragStart');
  const stop = () => { send('dragEnd'); removeEventListener('mouseup', stop); removeEventListener('blur', stop); };
  addEventListener('mouseup', stop);
  addEventListener('blur', stop);
});
$('tabbar').addEventListener('dblclick', e => { if (!e.target.closest('.tab, button')) send('toggleMaximize'); });
