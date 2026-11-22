import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function applyWindowsIcon(root, executable, resources, version) {
  const icon = path.join(root, 'desktop/assets/axhub.ico');
  if (!fs.existsSync(icon)) throw new Error('Generate the AXHub Windows icon before staging');
  fs.copyFileSync(icon, path.join(resources, 'axhub.ico'));
  const candidates = [
    path.join(root, 'node_modules/electron-winstaller/vendor/rcedit.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'electron-builder/Cache/winCodeSign/winCodeSign-2.6.0/rcedit-x64.exe'),
  ];
  const editor = candidates.find(file => fs.existsSync(file));
  if (!editor) throw new Error('Windows executable resource editor is unavailable');
  execFileSync(editor, [
    executable, '--set-icon', icon,
    '--set-version-string', 'ProductName', 'AXHub',
    '--set-version-string', 'FileDescription', 'AXHub',
    '--set-version-string', 'OriginalFilename', 'AXHub.exe',
    '--set-file-version', version, '--set-product-version', version,
  ], { windowsHide: true, stdio: 'pipe' });
}
