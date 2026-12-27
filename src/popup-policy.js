'use strict';
const { hostOf, domainMatches } = require('./engine');

const CLICK_WINDOW_MS = 1000;

// Decides what happens to a window.open() / target=_blank request.
// "tab" opens a new tab, "block" drops it.
function decidePopup({ url, openerUrl, disposition, lastClick, now, settings, engine }) {
  if (url !== 'about:blank' && !/^https?:/i.test(url)) return 'block';
  const site = hostOf(openerUrl);
  if (site && settings.popupAllow.some(d => domainMatches(site, d))) return 'tab';
  const siteOff = site && settings.siteOff.some(d => domainMatches(site, d));
  if (!siteOff && settings.adblock && engine.shouldBlock(url, 'popup', openerUrl)) return 'block';
  if (settings.popupMode === 'off') return 'tab';
  if (settings.popupMode === 'strict') return 'block';
  // Smart: only link-style new tabs right after a real click. Sized windows are blocked.
  if (disposition !== 'foreground-tab' && disposition !== 'background-tab') return 'block';
  if (url === 'about:blank') return 'block';
  return lastClick && now - lastClick < CLICK_WINDOW_MS ? 'tab' : 'block';
}

module.exports = { decidePopup };
