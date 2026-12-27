'use strict';
// Filter engine for a practical subset of Adblock Plus / uBlock Origin syntax.

const TYPE_ALIASES = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', css: 'stylesheet',
  xmlhttprequest: 'xhr', xhr: 'xhr', subdocument: 'subFrame', frame: 'subFrame',
  font: 'font', media: 'media', websocket: 'webSocket', ping: 'ping', beacon: 'ping',
  object: 'object', other: 'other', document: 'mainFrame', doc: 'mainFrame', popup: 'popup'
};
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac']);

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

// Approximation of the registrable domain (no Public Suffix List).
function baseDomain(host) {
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const p = host.split('.');
  const n = p.length > 2 && p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}

const domainMatches = (host, domain) => host === domain || host.endsWith('.' + domain);

function parseDomains(list, sep) {
  const include = [], exclude = [];
  for (const d of list.split(sep)) {
    const v = d.trim().toLowerCase();
    if (!v) continue;
    (v[0] === '~' ? exclude : include).push(v.replace(/^~/, ''));
  }
  return { include, exclude };
}

function domainsAllow(rule, host) {
  if (rule.exclude.some(d => domainMatches(host, d))) return false;
  return !rule.include.length || rule.include.some(d => domainMatches(host, d));
}

function patternToRegex(p, matchCase) {
  const flags = matchCase ? '' : 'i';
  if (p.length > 2 && p[0] === '/' && p[p.length - 1] === '/') return new RegExp(p.slice(1, -1), flags);
  let start = '', end = '';
  if (p.startsWith('||')) { start = '^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?'; p = p.slice(2); }
  else if (p.startsWith('|')) { start = '^'; p = p.slice(1); }
  if (p.endsWith('|')) { end = '$'; p = p.slice(0, -1); }
  const body = p.replace(/\*+/g, '*')
    .replace(/[.+?${}()|[\]\\]/g, '\\$&')
    .replace(/\^/g, '(?:[^a-z0-9_.%-]|$)')   // ABP "separator" (escaped ^ handled here)
    .replace(/\*/g, '.*');
  return new RegExp(start + body + end, flags);
}

// Tokens that must appear whole in any URL the pattern matches; used as an index.
function patternTokens(p) {
  if (p.length > 2 && p[0] === '/' && p[p.length - 1] === '/') return [];
  const out = [];
  const lower = p.toLowerCase();
  const re = /[a-z0-9%]+/g;
  let m;
  while ((m = re.exec(lower))) {
    const before = lower[m.index - 1], after = lower[m.index + m[0].length];
    if (m[0].length < 3 || m[0] === 'http' || m[0] === 'https' || m[0] === 'www') continue;
    if (before === undefined || before === '*' || after === undefined || after === '*') continue;
    out.push(m[0]);
  }
  return out;
}

function parseNetworkRule(line) {
  let text = line, exception = false;
  if (text.startsWith('@@')) { exception = true; text = text.slice(2); }
  const rule = { exception, important: false, matchCase: false, party: 0, types: null, notTypes: null, include: [], exclude: [], pattern: '', regex: null };

  const dollar = text.lastIndexOf('$');
  const isRegex = text.startsWith('/') && text.endsWith('/');
  if (dollar !== -1 && !isRegex && /^[~a-z0-9_-]+(=[^,]*)?(,[~a-z0-9_-]+(=[^,]*)?)*$/i.test(text.slice(dollar + 1))) {
    for (const raw of text.slice(dollar + 1).split(',')) {
      const negated = raw[0] === '~';
      const [name, value] = (negated ? raw.slice(1) : raw).split('=');
      const key = name.toLowerCase();
      if (TYPE_ALIASES[key]) {
        const field = negated ? 'notTypes' : 'types';
        (rule[field] ||= new Set()).add(TYPE_ALIASES[key]);
      } else if (key === 'third-party' || key === '3p') rule.party = negated ? 1 : 3;
      else if (key === 'first-party' || key === '1p') rule.party = negated ? 3 : 1;
      else if ((key === 'domain' || key === 'from') && value) Object.assign(rule, parseDomains(value, '|'));
      else if (key === 'important') rule.important = true;
      else if (key === 'match-case') rule.matchCase = true;
      else if (key === 'all' && !negated) rule.types = new Set(Object.values(TYPE_ALIASES));
      else return null; // unsupported option: skipping is safer than over-blocking
    }
    text = text.slice(0, dollar);
  }
  // Entity domains (example.*) are not supported.
  if ([...rule.include, ...rule.exclude].some(d => d.includes('*'))) return null;
  if (!text || text === '*') {
    if (!rule.include.length) return null; // would match the whole web
    text = '*';
  }
  rule.pattern = text;
  return rule;
}

class NetworkIndex {
  constructor() { this.byToken = new Map(); this.untokenized = []; }
  add(rule) {
    let best = null, size = Infinity;
    for (const t of patternTokens(rule.pattern)) {
      const n = this.byToken.get(t)?.length ?? 0;
      if (n < size) { best = t; size = n; }
    }
    if (best === null) this.untokenized.push(rule);
    else if (size === 0) this.byToken.set(best, [rule]);
    else this.byToken.get(best).push(rule);
  }
  find(url, tokens, test) {
    for (const t of tokens) {
      const hit = this.byToken.get(t)?.find(test);
      if (hit) return hit;
    }
    return this.untokenized.find(test);
  }
}

// Evaluates uBO "!#if" conditions. Only the Chromium flag is true.
function evalCondition(expr) {
  return expr.split('||').some(part => part.split('&&').every(term => {
    let t = term.trim().replace(/[()]/g, ''), neg = false;
    while (t.startsWith('!')) { neg = !neg; t = t.slice(1); }
    return (t === 'env_chromium') !== neg;
  }));
}

// A selector must not be able to break out of its CSS rule.
function safeSelector(s) {
  if (!s || /[{}]|\/\*/.test(s)) return false;
  if (/:(has-text|contains|xpath|matches-css|matches-path|matches-attr|matches-media|min-text-length|upward|nth-ancestor|watch-attr|remove|remove-attr|remove-class|style|others|if|if-not|-abp-[a-z-]+)\(/i.test(s)) return false;
  const bare = s.replace(/\\./g, '').replace(/"[^"]*"|'[^']*'/g, '');
  if (/["']/.test(bare)) return false;
  let round = 0, square = 0;
  for (const c of bare) {
    if (c === '(') round++; else if (c === ')') round--;
    else if (c === '[') square++; else if (c === ']') square--;
    if (round < 0 || square < 0) return false;
  }
  return round === 0 && square === 0;
}

class FilterEngine {
  constructor() { this.clear(); }

  clear() {
    this.block = new NetworkIndex();
    this.important = new NetworkIndex();
    this.allow = new NetworkIndex();
    this.cosmetic = [];
    this.cosmeticExceptions = [];
    this.stats = { network: 0, cosmetic: 0, skipped: 0 };
  }

  addList(text) {
    const stack = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith('!#if ')) { stack.push(evalCondition(line.slice(5))); continue; }
      if (line === '!#else') { if (stack.length) stack[stack.length - 1] = !stack[stack.length - 1]; continue; }
      if (line === '!#endif') { stack.pop(); continue; }
      if (stack.includes(false)) continue;
      this.addLine(line);
    }
  }

  addLine(line) {
    if (!line || line[0] === '!' || line[0] === '[') return;
    if (line[0] === '#' && !/^#[@?$]?#/.test(line)) return; // hosts-file comment

    const cos = line.match(/^([^/|@"]*?)(#@?[?$]?#)(.+)$/);
    if (cos) {
      const [, domains, marker, selector] = cos;
      const d = parseDomains(domains, ',');
      if (/[?$]/.test(marker) || selector.startsWith('+js(') || selector.startsWith('^') ||
          !safeSelector(selector) || [...d.include, ...d.exclude].some(x => x.includes('*'))) {
        this.stats.skipped++;
        return;
      }
      (marker === '#@#' ? this.cosmeticExceptions : this.cosmetic).push({ selector, ...d });
      this.stats.cosmetic++;
      return;
    }

    // Hosts-file lines and bare hostnames.
    const hosts = line.match(/^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([a-z0-9_.-]+)(?:\s*#.*)?$/i);
    if (hosts) {
      if (!hosts[1].includes('.') || hosts[1] === 'localhost.localdomain' || /^[\d.]+$/.test(hosts[1])) return;
      line = `||${hosts[1]}^`;
    } else if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(line)) {
      line = `||${line}^`;
    } else if (/\s/.test(line)) { this.stats.skipped++; return; }

    const rule = parseNetworkRule(line);
    if (!rule) { this.stats.skipped++; return; }
    try {
      if (rule.pattern[0] === '/' && rule.pattern.endsWith('/') && rule.pattern.length > 2) rule.regex = patternToRegex(rule.pattern, rule.matchCase);
    } catch { this.stats.skipped++; return; }
    (rule.exception ? this.allow : rule.important ? this.important : this.block).add(rule);
    this.stats.network++;
  }

  // type: Electron resourceType, or 'popup'. Returns true if the request should be blocked.
  shouldBlock(url, type, sourceUrl) {
    const host = hostOf(url);
    const source = hostOf(sourceUrl) || host;
    const third = baseDomain(host) !== baseDomain(source);
    const tokens = url.toLowerCase().match(/[a-z0-9%]{3,}/g) || [];
    const test = rule => {
      if (rule.types) { if (!rule.types.has(type)) return false; }
      // Untyped rules never block page navigations; they do apply to popups.
      else if (type === 'mainFrame') return false;
      if (rule.notTypes?.has(type)) return false;
      if (rule.party === 3 && !third) return false;
      if (rule.party === 1 && third) return false;
      if (!domainsAllow(rule, source)) return false;
      rule.regex ||= patternToRegex(rule.pattern, rule.matchCase);
      return rule.regex.test(url);
    };
    if (this.important.find(url, tokens, test)) return true;
    if (!this.block.find(url, tokens, test)) return false;
    if (this.allow.find(url, tokens, test)) return false;
    // "@@||site^$document" switches blocking off for a whole page.
    return !this.isPageAllowed(sourceUrl);
  }

  isPageAllowed(pageUrl) {
    if (!pageUrl) return false;
    const tokens = pageUrl.toLowerCase().match(/[a-z0-9%]{3,}/g) || [];
    const host = hostOf(pageUrl);
    return !!this.allow.find(pageUrl, tokens, r => {
      if (!r.types?.has('mainFrame') || !domainsAllow(r, host)) return false;
      r.regex ||= patternToRegex(r.pattern, r.matchCase);
      return r.regex.test(pageUrl);
    });
  }

  cosmeticCss(pageUrl) {
    const host = hostOf(pageUrl);
    if (!host || this.isPageAllowed(pageUrl)) return '';
    const off = new Set(this.cosmeticExceptions.filter(r => domainsAllow(r, host)).map(r => r.selector));
    const out = new Set();
    for (const r of this.cosmetic) if (!off.has(r.selector) && domainsAllow(r, host)) out.add(r.selector);
    // One rule per selector, so a single invalid selector cannot disable the others.
    return [...out].map(s => `${s}{display:none!important}`).join('\n');
  }
}

module.exports = { FilterEngine, hostOf, baseDomain, domainMatches };
