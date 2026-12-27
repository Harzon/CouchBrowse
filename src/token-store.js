'use strict';
// Keeps the Google tokens on disk, encrypted by Electron safeStorage (Keychain, DPAPI, or the
// Linux secret service). Without real OS encryption nothing is written.
const fs = require('node:fs');
const path = require('node:path');

function createTokenStore({ dir, safeStorage, platform = process.platform }) {
  const file = path.join(dir, 'google-tokens.bin');

  async function secure() {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      // On Linux "basic_text" means a hard-coded password: not real protection.
      return platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
    } catch {
      return false;
    }
  }

  const remove = () => {
    fs.rmSync(file, { force: true });
    fs.rmSync(file + '.tmp', { force: true });
  };

  // Resolves true if saved, false if this computer has no safe way to store it.
  async function save(value) {
    if (!(await secure())) { remove(); return false; }
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
    fs.mkdirSync(dir, { recursive: true });
    fs.rmSync(file + '.tmp', { force: true });
    fs.writeFileSync(file + '.tmp', encrypted, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    return true;
  }

  async function load() {
    if (!fs.existsSync(file) || !(await secure())) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(fs.readFileSync(file));
      const value = JSON.parse(result);
      if (shouldReEncrypt) await save(value);
      return value;
    } catch {
      return null; // locked keychain or damaged file: keep it, a later start may read it
    }
  }

  return { load, save, remove, file };
}

module.exports = { createTokenStore };
