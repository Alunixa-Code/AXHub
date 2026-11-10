import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as asar from '@electron/asar';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '.build/upstream');
let source = process.env.AXHUB_UPSTREAM_APP;
if (!source && process.platform === 'win32') {
  source = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-AppxPackage '*Codex*' | Select-Object -First 1 -ExpandProperty InstallLocation)"], { encoding: 'utf8' }).trim();
  source = path.join(source, 'app');
}
if (!source) throw new Error('Set AXHUB_UPSTREAM_APP to the installed desktop application directory');
const archive = path.join(source, 'resources/app.asar');
if (!fs.existsSync(archive)) throw new Error(`Desktop archive does not exist: ${archive}`);
const originalPackage = JSON.parse(asar.extractFile(archive, 'package.json').toString());
const lock = JSON.parse(fs.readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
if (originalPackage.version !== lock.desktop.version) throw new Error(`Unsupported upstream ${originalPackage.version}; inspect and update the static patch queue before building`);
fs.mkdirSync(output, { recursive: true });
const provenance = {
  version: originalPackage.version,
  source,
  archiveSha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
};
fs.writeFileSync(path.join(output, 'provenance.json'), JSON.stringify(provenance, null, 2));
const unpacked = path.join(output, 'asar');
if (!fs.existsSync(path.join(unpacked, 'package.json'))) {
  asar.extractAll(archive, unpacked);
}
fs.writeFileSync(path.join(output, 'source-path.txt'), source);
console.log(JSON.stringify({ ...provenance, unpacked }, null, 2));
