'use strict';
const fs = require('node:fs');
const path = require('node:path');
// The sites shown on the home screen.
const MAX_SITES = 100;
const MAX_ICON_CHARS = 400000;
// Pictures are stored as small PNG data URLs, prepared by the home page.
const isIcon = icon => typeof icon === 'string' && icon.length <= MAX_ICON_CHARS && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(icon);

// Returns a clean { name, url }, or null if the address is not a web address.
function cleanSite(site) {
  const text = String(site?.url ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !(url.hostname.includes('.') || url.hostname === 'localhost')) return null;
  const name = String(site.name ?? '').trim() || url.hostname.replace(/^www\./, '');
  return { name: name.slice(0, 40), url: url.href };
}

// action: "get", "save" (arg: {name, url, index?, icon?}) or "remove" (arg: index). Returns the new list.
// icon: left out keeps the current picture, '' removes it.
function changeSites(sites, action, arg) {
  const next = [...sites];
  const valid = i => Number.isInteger(i) && i >= 0 && i < next.length;
  if (action === 'save') {
    const site = cleanSite(arg);
    if (!site) throw new Error('bad address');
    const old = valid(arg.index) ? next[arg.index] : null;
    const icon = arg.icon === undefined ? old?.icon : arg.icon;
    if (isIcon(icon)) site.icon = icon;
    else if (icon) throw new Error('bad picture');
    if (old) next[arg.index] = site;
    else if (next.length < MAX_SITES && !next.some(s => s.url === site.url)) next.push(site);
  } else if (action === 'remove' && valid(arg)) next.splice(arg, 1);
  return next;
}

// The home screen background: a JPEG data URL prepared by the home page, in its own file
// so that settings.json stays small. '' removes it.
const isBackground = data => typeof data === 'string' && data.length <= 4000000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(data);

function readBackground(file) {
  try {
    const data = fs.readFileSync(file, 'utf8');
    return isBackground(data) ? data : '';
  } catch { return ''; }
}

function writeBackground(file, data) {
  if (data === '') return fs.rmSync(file, { force: true });
  if (!isBackground(data)) throw new Error('bad picture');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

module.exports = { cleanSite, changeSites, readBackground, writeBackground };
