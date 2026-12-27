import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {backendFingerprint,sha256} from './lib/build-inputs.mjs';

const root=process.cwd(),directory=path.resolve('.build/bin');
const names=['codex','CLIProxyAPI',...(process.platform==='win32'?['axhub-vault','codex-command-runner','codex-windows-sandbox-setup']:[])]
  .map(name=>name+(process.platform==='win32'?'.exe':''));
const fingerprint=backendFingerprint(root);
const file=path.join(directory,'native-backend.json');
if(fs.existsSync(file)){
  const value=JSON.parse(fs.readFileSync(file));
  if(value.fingerprint!==fingerprint||value.platform!==process.platform||value.arch!==process.arch)
    throw Error('Native backend source or architecture mismatch');
  for(const name of names)
    if(await sha256(path.join(directory,name))!==value.hashes[name])throw Error('Native backend digest mismatch');
}else if(process.env.BACKEND_RUN){
  const run=JSON.parse(execFileSync('gh',['api',`repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.BACKEND_RUN}`],{encoding:'utf8'}));
  if(!/^[a-f0-9]{40}$/.test(run.head_sha)||backendFingerprint(root,run.head_sha)!==fingerprint)
    throw Error('Legacy native artifact does not match the checked-out backend source');
}
const hashes={};
for(const name of names)hashes[name]=await sha256(path.join(directory,name));
fs.writeFileSync(file,JSON.stringify({fingerprint,platform:process.platform,arch:process.arch,hashes},null,2)+'\n');
console.log(JSON.stringify({platform:process.platform,arch:process.arch,fingerprint,verified:true}));
