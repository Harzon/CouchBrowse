'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { FilterEngine } = require('./engine');

const MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;
const BUILTIN = path.join(__dirname, '..', 'lists', 'builtin.txt');

function createLists(dir, fetchFn) {
  const fileFor = url => path.join(dir, crypto.createHash('sha1').update(url).digest('hex') + '.txt');
  const errors = new Map();

  async function fetchText(url) {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (text.trimStart().startsWith('<')) throw new Error('not a filter list (got a web page)');
    return text;
  }

  // Resolves one level of "!#include", same server only.
  async function download(url) {
    const lines = (await fetchText(url)).split(/\r?\n/);
    const parts = await Promise.all(lines.map(line => {
      if (!line.startsWith('!#include ')) return line;
      const sub = new URL(line.slice(10).trim(), url);
      return sub.origin === new URL(url).origin ? fetchText(sub.href) : '';
    }));
    return parts.join('\n');
  }

  return {
    async update(lists, force) {
      fs.mkdirSync(dir, { recursive: true });
      await Promise.all(lists.filter(l => l.enabled).map(async ({ url }) => {
        const file = fileFor(url);
        try {
          if (!force && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < MAX_AGE_MS) return;
          fs.writeFileSync(file, await download(url));
          errors.delete(url);
        } catch (e) {
          errors.set(url, String(e.message || e));
        }
      }));
    },
    build(settings) {
      const engine = new FilterEngine();
      engine.addList(fs.readFileSync(BUILTIN, 'utf8'));
      for (const l of settings.lists) {
        if (!l.enabled) continue;
        try { engine.addList(fs.readFileSync(fileFor(l.url), 'utf8')); } catch { /* not downloaded yet */ }
      }
      engine.addList(settings.myFilters);
      return engine;
    },
    status(url) {
      let updated = null;
      try { updated = fs.statSync(fileFor(url)).mtimeMs; } catch { /* none */ }
      return { updated, error: errors.get(url) || '' };
    }
  };
}

module.exports = { createLists };
