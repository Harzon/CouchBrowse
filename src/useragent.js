'use strict';
// A clean Google Chrome User-Agent for the Chromium inside this Electron build. Chrome "reduces"
// its User-Agent: only the major version is real, the rest is 0.0.0, and the platform part is fixed.

const FALLBACK_VERSION = '140.0.0.0'; // only used outside Electron (tests)

const chromeVersion = () => process.versions.chrome || FALLBACK_VERSION;

function platformToken(platform = process.platform) {
  if (platform === 'win32') return 'Windows NT 10.0; Win64; x64';
  if (platform === 'darwin') return 'Macintosh; Intel Mac OS X 10_15_7';
  return 'X11; Linux x86_64';
}

function chromeUserAgent(version = chromeVersion(), platform = process.platform) {
  const major = String(version).split('.')[0];
  return `Mozilla/5.0 (${platformToken(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Electron's own User-Agent with only the app's name removed. It still says "Electron".
const electronUserAgent = original => original.replace(/(like Gecko\) ).*?(?=Chrome\/)/, '$1');

module.exports = { electronUserAgent, chromeUserAgent, chromeVersion, platformToken };
