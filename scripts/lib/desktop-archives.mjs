import fs from 'node:fs';
import path from 'node:path';
import * as asar from '@electron/asar';
import { sha256 } from './build-inputs.mjs';

export async function verifyDesktopArchives(resources, { version, appSha256, webviewSha256 }) {
  const archive = path.join(resources, 'app.asar');
  const webviewArchive = path.join(resources, 'webview.asar');
  const hasWebview = fs.existsSync(webviewArchive);
  if (hasWebview !== Boolean(webviewSha256)) {
    throw new Error('Desktop archive layout does not match the pinned archive set');
  }
  const [actualApp, actualWebview] = await Promise.all([
    sha256(archive),
    hasWebview ? sha256(webviewArchive) : null,
  ]);
  if (actualApp !== appSha256) throw new Error('Desktop app.asar checksum mismatch');
  if (hasWebview && actualWebview !== webviewSha256) throw new Error('Desktop webview.asar checksum mismatch');
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json'));
  if (metadata.version !== version) throw new Error('Desktop version does not match the pinned archive set');
  const entry = path.join('webview', 'index.html');
  if(hasWebview&&asar.listPackage(webviewArchive).length<1000)
    throw new Error('Split renderer archive is incomplete');
  try {
    if (asar.statFile(hasWebview ? webviewArchive : archive, entry).size <= 0) throw new Error('Empty webview entry point');
  } catch (cause) {
    throw new Error('Desktop webview entry point is missing or invalid', { cause });
  }
  return {
    version, archive, archiveSha256: actualApp,
    ...(hasWebview ? { webviewArchive, webviewSha256: actualWebview,
      webviewEntry:entry,
      webviewAssetCount:asar.listPackage(webviewArchive).length } : {}),
  };
}
