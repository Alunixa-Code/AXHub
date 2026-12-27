import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

export async function sha256(file) {
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file),hash);
  return hash.digest('hex');
}
export function backendFingerprint(root, revision) {
  const scopes=['backend/native','backend/overlay','backend/vault','backend/proxy','scripts/patch-backend.mjs',
    'scripts/build-backend.ps1','scripts/build-native.mjs','scripts/prepare-v8.ps1','scripts/build-proxy.ps1','scripts/proxy-overlay.mjs',
    'scripts/lib/proxy-patch.mjs','scripts/lib/context-budget-patches.mjs','scripts/lib/shared-history-patches.mjs',
    'scripts/lib/windows-sandbox-patches.mjs','upstream.lock.json'];
  const names=execFileSync('git',revision?['ls-tree','-r','--name-only','-z',revision,'--',...scopes]:['ls-files','-z','--',...scopes],{cwd:root}).toString().split('\0').filter(Boolean).sort();
  const digest=createHash('sha256');
  for(const name of names) {
    // Git canonical line endings make the fingerprint portable between Windows
    // worktrees with different core.autocrlf settings.
    const content=revision?execFileSync('git',['show',`${revision}:${name}`],{cwd:root,maxBuffer:32*1024*1024}).toString():fs.readFileSync(path.join(root,name),'utf8');
    digest.update(name).update('\0').update(content.replaceAll('\r\n','\n')).update('\0');
  }
  return digest.digest('hex');
}
