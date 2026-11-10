import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as asar from '@electron/asar';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '.build/upstream');
let source = process.env.AXHUB_UPSTREAM_APP;
if (!source && process.platform === 'win32') {
  source = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-AppxPackage '*Codex*' | Select-Object -First 1 -ExpandProperty InstallLocation)"], { encoding: 'utf8' }).trim();
  source = path.join(source, 'app');
}
if (!source) throw new Error('Set AXHUB_UPSTREAM_APP to the upstream application directory (the .app bundle on macOS)');
source = fs.realpathSync(source);
const archive = path.join(source, process.platform === 'darwin' ? 'Contents/Resources/app.asar' : 'resources/app.asar');
if (!fs.existsSync(archive)) throw new Error(`Desktop archive does not exist: ${archive}`);
const originalPackage = JSON.parse(asar.extractFile(archive, 'package.json').toString());
const lock = JSON.parse(fs.readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
if (originalPackage.version !== lock.desktop.version) throw new Error(`Unsupported upstream ${originalPackage.version}; inspect and update the static patch queue before building`);
fs.mkdirSync(output, { recursive: true });
const digest = createHash('sha256');
await pipeline(fs.createReadStream(archive), digest);
const archiveSha256 = digest.digest('hex');
if (process.platform === 'win32' && process.arch === 'x64' && lock.desktop.windowsX64Sha256 !== archiveSha256) {
  throw new Error('Windows source ASAR does not match the pinned SHA-256');
}
if (process.platform !== 'win32' && process.env.AXHUB_UPSTREAM_SHA256 !== archiveSha256) {
  throw new Error('Set AXHUB_UPSTREAM_SHA256 to the expected digest from the upstream artifact manifest');
}
const provenance = {
  platform: process.platform,
  arch: process.arch,
  version: originalPackage.version,
  source,
  archive,
  archiveSha256,
};
fs.writeFileSync(path.join(output, 'provenance.json'), JSON.stringify(provenance, null, 2));
fs.writeFileSync(path.join(output, 'source-path.txt'), source);
console.log(JSON.stringify(provenance, null, 2));
