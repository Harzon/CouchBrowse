'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { cleanSite } = require('./home-sites');

const DEFAULTS = {
  homePage: '',
  homeSites: [], // tiles on the home screen
  homeScreen: true,
  searchUrl: 'https://www.google.com/search?q=',
  googleDefault: true,
  adblock: true,
  youtubeAds: true,
  theme: 'dark',
  forceDark: false,
  controller: true,
  keyboard: true,
  keyboardLayout: '',
  hideCursor: true,
  mouseEdgeBar: true,
  steamOverlay: 'auto',
  startFullscreen: true,
  blockedSites: [],
  popupMode: 'smart',
  popupAllow: [],
  siteOff: [],
  myFilters: '',
  recent: [],
  lists: [
    { title: 'EasyList (ads)', url: 'https://easylist.to/easylist/easylist.txt', enabled: true },
    { title: 'EasyPrivacy (trackers)', url: 'https://easylist.to/easylist/easyprivacy.txt', enabled: true },
    { title: 'uBlock filters', url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt', enabled: true },
    { title: "Peter Lowe's ad servers", url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext', enabled: true }
  ]
};

function createStore(dir) {
  const file = path.join(dir, 'settings.json');
  let data = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.assign(data, saved);
    // The default search engine changed to Google: move settings still on the old default, once.
    if (!saved.googleDefault && saved.searchUrl === 'https://duckduckgo.com/?q=') data.searchUrl = DEFAULTS.searchUrl;
    // This address opens Google's front page without searching.
    if (saved.searchUrl === 'https://www.google.com/?q=') data.searchUrl = DEFAULTS.searchUrl;
    // First start with the home screen: a custom home page becomes its first tile.
    if (!saved.homeScreen && saved.homePage) {
      const site = cleanSite({ url: saved.homePage });
      if (site) { data.homeSites = [site]; data.homePage = ''; }
    }
  } catch { /* first run */ }
  return {
    data,
    save() {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
      fs.renameSync(file + '.tmp', file);
    }
  };
}

module.exports = { createStore };
