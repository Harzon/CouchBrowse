'use strict';
// Turns address-bar text into a URL (or a search).
function toUrl(text, searchUrl) {
  const t = String(text).trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t) || t === 'about:blank') return t;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(t)) return 'http://' + t;
  if (!/\s/.test(t) && /^[^/?#:]+\.[^/?#:.]{2,}(:\d+)?([/?#]|$)|^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/|$)/.test(t)) return 'https://' + t;
  return searchUrl + encodeURIComponent(t);
}
module.exports = { toUrl };
