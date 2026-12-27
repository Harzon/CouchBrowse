'use strict';
// Blocks YouTube video ads. The filter engine cannot: the ads come from the same servers as the
// video. Needs updating whenever YouTube changes its player.
const { contextBridge, ipcRenderer } = require('electron');

// Runs inside the page, before YouTube's own scripts. It must be self-contained.
function blockYouTubeAds() {
  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
  const prune = data => {
    for (const item of Array.isArray(data) ? data : [data]) {
      for (const target of [item, item?.playerResponse]) {
        if (target && typeof target === 'object') for (const key of AD_KEYS) delete target[key];
      }
    }
    return data;
  };

  // 1. Remove ad data from everything the player is given.
  const parse = JSON.parse;
  JSON.parse = function (...args) { return prune(parse.apply(this, args)); };
  const json = Response.prototype.json;
  Response.prototype.json = function (...args) { return json.apply(this, args).then(prune); };
  let initial;
  Object.defineProperty(window, 'ytInitialPlayerResponse', {
    configurable: true, enumerable: true, get: () => initial, set: value => { initial = prune(value); }
  });

  // 2. If an ad starts anyway: mute it, jump to its end and press Skip.
  let mutedBefore = null;
  setInterval(() => {
    const player = document.querySelector('.html5-video-player');
    const video = player?.querySelector('video');
    if (!video) return;
    if (!player.classList.contains('ad-showing')) {
      if (mutedBefore !== null) { video.muted = mutedBefore; mutedBefore = null; }
      return;
    }
    if (mutedBefore === null) mutedBefore = video.muted;
    video.muted = true;
    if (Number.isFinite(video.duration) && video.currentTime < video.duration - 0.2) video.currentTime = video.duration - 0.1;
    document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern')?.click();
  }, 250);
}

if (/(^|\.)(youtube|youtube-nocookie)\.com$/.test(location.hostname) && ipcRenderer.sendSync('youtube-adblock', location.hostname)) {
  contextBridge.executeInMainWorld({ func: blockYouTubeAds });
}
