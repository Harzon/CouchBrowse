'use strict';
// Desktop shortcuts that open one site in CouchBrowse. Windows (.lnk) and Linux (.desktop).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { cleanSite } = require('./home-sites');

const FLAG = '--open-url=';

// The site a shortcut or another program asked for, or '' (only web addresses are accepted).
// Two forms work: `--open-url=https://site` (our shortcuts) and a plain `https://site`
// argument (what other programs, such as TV Home, pass when they open a link in this browser).
function urlFromArgs(argv) {
  const list = argv.filter(a => typeof a === 'string');
  const flagged = list.find(a => a.startsWith(FLAG));
  const arg = flagged ? flagged.slice(FLAG.length) : list.find(a => /^https?:\/\//i.test(a));
  return (arg && cleanSite({ url: arg })?.url) || '';
}

function fileName(name) {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 60);
  if (!clean) return 'Website';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? clean + ' site' : clean;
}

// An .ico file may simply wrap a PNG of up to 256x256.
function pngToIco(png, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);                    // type: icon
  head.writeUInt16LE(1, 4);                    // one image
  head.writeUInt8(size >= 256 ? 0 : size, 6);  // width, 0 means 256
  head.writeUInt8(size >= 256 ? 0 : size, 7);  // height
  head.writeUInt16LE(1, 10);                   // planes
  head.writeUInt16LE(32, 12);                  // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);                  // offset of the image
  return Buffer.concat([head, png]);
}

// Quoting for the Exec line of a .desktop file.
const quoteExec = s => '"' + s.replace(/%/g, '%%').replace(/["`$\\]/g, '\\\\$&') + '"';

// Writes the shortcut and returns its path.
function createShortcut({ site, desktop, dataDir, platform, execPath, appPath, env, writeShortcutLink, nativeImage }) {
  const url = cleanSite(site)?.url;
  if (!url || url.includes('"')) throw new Error('This address cannot be made into a shortcut.');
  // A portable .exe unpacks to a temporary folder: point at the .exe the user actually has.
  const target = env.PORTABLE_EXECUTABLE_FILE || env.APPIMAGE || execPath;
  const args = [...(appPath ? [appPath] : []), FLAG + url];
  const name = fileName(site.name);
  const extension = platform === 'win32' ? '.lnk' : platform === 'linux' ? '.desktop' : '';
  if (!extension) throw new Error('Desktop shortcuts work on Windows and Linux only.');

  let icon = '';
  if (site.icon) {
    const png = nativeImage.createFromDataURL(site.icon).resize({ width: 256, height: 256 }).toPNG();
    const folder = path.join(dataDir, 'icons');
    fs.mkdirSync(folder, { recursive: true });
    // A new name per picture, because Windows caches icons by path.
    icon = path.join(folder, crypto.createHash('sha1').update(png).digest('hex') + (platform === 'win32' ? '.ico' : '.png'));
    fs.writeFileSync(icon, platform === 'win32' ? pngToIco(png, 256) : png);
  }

  const file = path.join(desktop, name + extension);
  if (platform === 'win32') {
    const options = {
      target, args: args.map(a => `"${a}"`).join(' '), description: url, cwd: path.dirname(target),
      icon: icon || target, iconIndex: 0
    };
    if (!writeShortcutLink(file, fs.existsSync(file) ? 'replace' : 'create', options)) throw new Error('Windows did not create the shortcut.');
  } else {
    fs.writeFileSync(file, ['[Desktop Entry]', 'Type=Application', 'Name=' + name,
      'Exec=' + [target, ...args].map(quoteExec).join(' '), ...(icon ? ['Icon=' + icon] : []), 'Terminal=false', ''].join('\n'));
    fs.chmodSync(file, 0o755);
  }
  return file;
}

module.exports = { urlFromArgs, fileName, pngToIco, createShortcut };
