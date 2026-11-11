import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {callbackSource, patchCallbackBind} from './lib/proxy-patch.mjs';

const root = path.resolve(import.meta.dirname, '..');
const proxy = path.join(root, '.references', 'proxy');
const buildRoot = fs.realpathSync(path.join(root, '.build'));
const pin = JSON.parse(fs.readFileSync(path.join(root, 'upstream.lock.json'), 'utf8')).proxy.commit;

function create() {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:proxy, encoding:'utf8'}).trim();
  if (revision !== pin) throw new Error(`CLIProxyAPI source is not at its pinned revision (${revision})`);
  const tracked = execFileSync('git', ['status', '--porcelain', '--', callbackSource], {cwd:proxy, encoding:'utf8'}).trim();
  if (tracked) throw new Error('Refusing to overlay a modified pinned callback source');
  const original = path.join(proxy, callbackSource);
  const contents = patchCallbackBind(fs.readFileSync(original, 'utf8'));
  const directory = fs.mkdtempSync(path.join(buildRoot, 'proxy-overlay-'));
  try {
    const replacement = path.join(directory, path.basename(callbackSource));
    fs.writeFileSync(replacement, contents);
    const overlay = path.join(directory, 'overlay.json');
    fs.writeFileSync(overlay, JSON.stringify({Replace:{[original]:replacement}}));
    return overlay;
  } catch (error) {
    fs.rmSync(directory, {recursive:true,force:true});
    throw error;
  }
}

function clean(overlayPath) {
  const overlay = path.resolve(overlayPath ?? '');
  const directory = path.dirname(overlay);
  const realDirectory = fs.realpathSync(directory);
  if (path.dirname(realDirectory) !== buildRoot || !path.basename(realDirectory).startsWith('proxy-overlay-')
    || path.basename(overlay) !== 'overlay.json') {
    throw new Error('Refusing to clean an unmanaged CLIProxyAPI build overlay');
  }
  fs.rmSync(realDirectory, {recursive:true,force:true});
}

const [command, argument] = process.argv.slice(2);
if (command === 'create') process.stdout.write(`${create()}\n`);
else if (command === 'clean') clean(argument);
else throw new Error('Expected create or clean');
