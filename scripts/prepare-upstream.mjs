import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as asar from '@electron/asar';
import { verifyDesktopArchives } from './lib/desktop-archives.mjs';
import { prepareSplitDesktopRenderer } from './lib/split-desktop-patches.mjs';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '.build/upstream');
let source = process.env.AXHUB_UPSTREAM_APP;
if (!source && process.platform === 'win32') {
  source = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation)"], { encoding: 'utf8' }).trim();
  if (!source) throw new Error('No installed OpenAI.Codex desktop package');
  source = path.join(source, 'app');
}
if (!source) throw new Error('Set AXHUB_UPSTREAM_APP to the upstream application directory (the .app bundle on macOS)');
source = fs.realpathSync(source);
const lock = JSON.parse(fs.readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
const expected = lock.desktop;
const winX64 = process.platform === 'win32' && process.arch === 'x64';
const resources = path.join(source, process.platform === 'darwin' ? 'Contents/Resources' : 'resources');
const archives = await verifyDesktopArchives(resources, {
  version: expected.version,
  appSha256: winX64 ? expected.windowsX64Sha256 : process.env.AXHUB_UPSTREAM_SHA256,
  webviewSha256: winX64 ? expected.windowsX64WebviewSha256 : process.env.AXHUB_UPSTREAM_WEBVIEW_SHA256,
});
const provenance = {
  platform: process.platform,
  arch: process.arch,
  source,
  ...archives,
};
const checkedRendererChunks = archives.webviewArchive ? prepareSplitDesktopRenderer(file =>
  asar.extractFile(archives.webviewArchive, file.split('/').join(path.sep)).toString('utf8')).length : 0;
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'provenance.json'), JSON.stringify(provenance, null, 2));
fs.writeFileSync(path.join(output, 'source-path.txt'), source);
console.log(JSON.stringify({ version: archives.version, archiveSha256: archives.archiveSha256,
  webviewSha256: archives.webviewSha256, checkedRendererChunks }, null, 2));
