'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const prefix = Buffer.from('AXHUB-DPAPI\0');

function windowsVault(directory) {
  const executable = path.join(directory, 'axhub-vault.exe');
  const invoke = (operation, input) => {
    const env = { ...process.env };
    for (const name of ['AXHUB_CONTROL_TOKEN','AXHUB_CONTROL_URL','OPENAI_API_KEY','CODEX_API_KEY']) delete env[name];
    const child = spawnSync(executable, [operation], {
      input, env, windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
      stdio: ['pipe','pipe','ignore'],
    });
    if (child.status !== 0 || child.error || !child.stdout?.length) throw new Error('Windows credential storage could not complete the request');
    return child.stdout;
  };
  return {
    isEncryptionAvailable: () => fs.existsSync(executable),
    getSelectedStorageBackend: () => 'windows_dpapi',
    encryptString: text => {
      const input = Buffer.from(text, 'utf8');
      try { return Buffer.concat([prefix, invoke('protect', input)]); }
      finally { input.fill(0); }
    },
    decryptString: bytes => {
      if (!bytes.subarray(0,prefix.length).equals(prefix)) throw new Error('Unknown Windows credential vault format');
      const output = invoke('unprotect',bytes.subarray(prefix.length));
      try { return output.toString('utf8'); }
      finally { output.fill(0); }
    },
  };
}

function selectEncryption(electron, bin) {
  if (process.platform === 'win32') {
    const vault = windowsVault(bin);
    const nativeDecrypt = vault.decryptString;
    vault.decryptString = bytes => {
      if (bytes.subarray(0, prefix.length).equals(prefix)) return nativeDecrypt(bytes);
      // Older AXHub versions wrote Electron safeStorage blobs directly.
      if (typeof electron.safeStorage?.decryptString === 'function') return electron.safeStorage.decryptString(bytes);
      return nativeDecrypt(bytes);
    };
    return vault;
  }
  try {
    const encryption = electron.safeStorage;
    if (encryption?.isEncryptionAvailable() && encryption.getSelectedStorageBackend?.() !== 'basic_text') return encryption;
  } catch { /* Runtime may not link safeStorage. */ }
  return { isEncryptionAvailable: () => false };
}
module.exports={ selectEncryption, windowsVault };
