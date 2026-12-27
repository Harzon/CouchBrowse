'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAX_ENTRIES = 3000;
// Second-level labels used under two-letter country domains (bbc.co.uk, example.com.au).
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne']);

// The common name of a site: the main word of its domain, without subdomains
// (web112812x., www., en.) or the ending (.life, .com, .co.uk). Mirrors of one
// site, such as web1.example.life and web2.example.com, share one name.
function siteName(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return 'other';
  if (h.includes(':') || /^[\d.]+$/.test(h)) return h; // IP address
  const parts = h.split('.');
  if (parts.length === 1) return h; // localhost
  const [tld, sld] = [parts.at(-1), parts.at(-2)];
  if (parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(sld)) return parts.at(-3);
  return sld;
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

const decode = text => { try { return decodeURIComponent(text); } catch { return text; } };

// Splits a page address into its subdirectory (first folder of the path, such as
// "seasons") and slug (last part, such as "the-walking-dead"). Query and #fragment
// are ignored. A page at the top of a site has no subdirectory.
function pathParts(url) {
  let segments = [];
  try { segments = new URL(url).pathname.split('/').filter(Boolean).map(decode); } catch { /* keep empty */ }
  if (!segments.length) return { dir: '/', slug: '(home page)' };
  if (segments.length === 1) return { dir: '/', slug: segments[0] };
  return { dir: '/' + segments[0], slug: segments.at(-1) };
}

// Groups one site's entries (newest first) by subdirectory, then by slug. The same
// slug seen on several mirrors or with different queries becomes one item.
function folderize(entries) {
  const folders = new Map();
  for (const entry of entries) {
    const { dir, slug } = pathParts(entry.url);
    let folder = folders.get(dir);
    if (!folder) folders.set(dir, folder = { name: dir, last: entry.time, items: new Map() });
    folder.last = Math.max(folder.last, entry.time);
    let item = folder.items.get(slug);
    if (!item) folder.items.set(slug, item = { slug, title: entry.title, url: entry.url, time: entry.time, urls: [] });
    item.urls.push(entry.url);
  }
  return [...folders.values()]
    .map(f => ({ ...f, items: [...f.items.values()] }))
    .sort((a, b) => b.last - a.last);
}

// Groups entries (newest first) by site name. Groups are ordered by most recent visit.
function groupBySite(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const host = hostOf(entry.url);
    const name = siteName(host);
    let group = groups.get(name);
    if (!group) groups.set(name, group = { name, hosts: [], last: entry.time, entries: [] });
    if (host && !group.hosts.includes(host)) group.hosts.push(host);
    group.last = Math.max(group.last, entry.time);
    group.entries.push(entry);
  }
  return [...groups.values()].map(g => ({ ...g, folders: folderize(g.entries) })).sort((a, b) => b.last - a.last);
}

function createHistory(dir) {
  const file = path.join(dir, 'history.json');
  let entries = [];
  let timer = null;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(saved)) entries = saved.filter(e => e && typeof e.url === 'string' && Number.isFinite(e.time));
  } catch { /* first run */ }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(entries));
      fs.renameSync(file + '.tmp', file);
    } catch { /* history is best effort */ }
  }
  function changed() {
    if (timer) return;
    timer = setTimeout(flush, 1500);
    timer.unref?.();
  }

  return {
    flush,
    get size() { return entries.length; },
    add(url, title) {
      if (!/^https?:\/\//i.test(url)) return;
      const old = entries.find(e => e.url === url);
      entries = [{ url, title: title || old?.title || '', time: Date.now() }, ...entries.filter(e => e !== old)].slice(0, MAX_ENTRIES);
      changed();
    },
    setTitle(url, title) {
      const entry = entries.find(e => e.url === url);
      if (entry && title && entry.title !== title) { entry.title = title; changed(); }
    },
    remove(urls) { const gone = new Set([].concat(urls)); entries = entries.filter(e => !gone.has(e.url)); changed(); },
    removeSite(name) { entries = entries.filter(e => siteName(hostOf(e.url)) !== name); changed(); },
    clear() { entries = []; changed(); },
    groups: () => groupBySite(entries)
  };
}

module.exports = { createHistory, groupBySite, siteName, pathParts };
