'use strict';
// Steam overlay support. The overlay hooks the process that draws the window. Chromium normally
// draws in a separate GPU process (and through DirectComposition on Windows), which the overlay
// cannot hook, so it never shows. Drawing inside the main process fixes that.
// Steam sets SteamGameId / SteamAppId for everything it starts, including "Non-Steam Games".

const SWITCHES = [['in-process-gpu'], ['disable-direct-composition']];

const launchedFromSteam = (env = process.env) => !!(env.SteamGameId || env.SteamAppId);

// Command line beats the saved setting ('auto', 'on' or 'off').
function wantsSteamOverlay({ argv = process.argv, env = process.env, setting = 'auto' } = {}) {
  if (argv.includes('--no-steam-overlay')) return false;
  if (argv.includes('--steam-overlay')) return true;
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return launchedFromSteam(env);
}

// Chromium switches must be set before the app is ready.
function applySteamSwitches(commandLine, options) {
  if (!wantsSteamOverlay(options)) return false;
  for (const [name, value] of SWITCHES) commandLine.appendSwitch(name, value);
  return true;
}

module.exports = { SWITCHES, launchedFromSteam, wantsSteamOverlay, applySteamSwitches };
