'use strict';
// Client hints (the Sec-CH-UA headers) list the browser's brands. Electron's list does not look like
// Chrome's, so the headers are rewritten to what the same Chrome version sends. The brand order and
// the "Not A Brand" entry follow Chromium's own rule, which depends on the major version.

const { chromeVersion } = require('./useragent');

const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASE_VERSIONS = ['8', '99', '24'];
const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

// full = false: major versions ("140"), full = true: the whole version ("140.0.7339.82").
function brandList(version = chromeVersion(), full = false) {
  const major = Number(String(version).split('.')[0]);
  const grease = `Not${GREASE_CHARS[major % GREASE_CHARS.length]}A${GREASE_CHARS[(major + 1) % GREASE_CHARS.length]}Brand`;
  const greaseVersion = GREASE_VERSIONS[major % 3] + (full ? '.0.0.0' : '');
  const real = full ? String(version) : String(major);
  const slots = [null, null, null];
  const order = ORDERS[major % 6];
  slots[order[0]] = [grease, greaseVersion];
  slots[order[1]] = ['Chromium', real];
  slots[order[2]] = ['Google Chrome', real];
  return slots.map(([brand, v]) => `"${brand}";v="${v}"`).join(', ');
}

// Returns the request headers to send (a copy). Only headers that are already there are replaced.
function alignClientHints(headers, version = chromeVersion()) {
  const out = { ...headers };
  for (const name of Object.keys(out)) {
    const lower = name.toLowerCase();
    if (lower === 'sec-ch-ua') out[name] = brandList(version, false);
    else if (lower === 'sec-ch-ua-full-version-list') out[name] = brandList(version, true);
  }
  return out;
}

module.exports = { alignClientHints, brandList };
