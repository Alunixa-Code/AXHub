import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { applyWindowsIcon } from './lib/windows-icon.mjs';

if (process.platform !== 'win32') throw new Error('This staging entry point requires Windows');
const root = path.resolve(import.meta.dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
execFileSync(process.execPath, [path.join(root, 'scripts/package.mjs'), '--stage-only'], {
  cwd: root, windowsHide: true, stdio: 'inherit',
});
const manifest = path.join(root, '.artifacts/stage-manifest.json');
const stage = JSON.parse(fs.readFileSync(manifest, 'utf8'));
if (stage.platform !== 'win32' || path.dirname(fs.realpathSync(stage.stage)) !== fs.realpathSync(path.join(root, '.artifacts/stage')))
  throw new Error('The Windows stage is outside the managed directory');
applyWindowsIcon(root, stage.executable, stage.resources, version);
stage.windowsIconSha256 = createHash('sha256').update(fs.readFileSync(path.join(stage.resources, 'axhub.ico'))).digest('hex');
fs.writeFileSync(manifest, JSON.stringify(stage, null, 2) + '\n');
console.log(JSON.stringify({ version, executable: stage.executable, windowsIconSha256: stage.windowsIconSha256 }));
