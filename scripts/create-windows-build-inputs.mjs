import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { backendFingerprint, sha256 } from './lib/build-inputs.mjs';

if(process.platform!=='win32')throw new Error('Windows build inputs require a Windows host');
const root=path.resolve(import.meta.dirname,'..');
const build=path.join(root,'.build');
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
const files=['bin/codex.exe','bin/CLIProxyAPI.exe','bin/axhub-vault.exe','upstream/runtime/resources/app.asar'];
const webview='upstream/runtime/resources/webview.asar';
if(fs.existsSync(path.join(build,webview)))files.push(webview);
const hashes=Object.fromEntries(await Promise.all(files.map(async name=>[name,await sha256(path.join(build,name))])));
fs.writeFileSync(path.join(build,'input-manifest.json'),JSON.stringify({
  upstreamDesktopVersion:JSON.parse(fs.readFileSync(path.join(build,'upstream/provenance.json'),'utf8')).version,
  version,backendFingerprint:backendFingerprint(root),
  sourceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
  hashes,
},null,2)+'\n');
const output=path.join(root,'.artifacts',`AXHub-${version}-windows-build-inputs.zip`);
execFileSync('tar.exe',['-a','-cf',output,'--exclude=*.bak','--exclude=*.log','--exclude=upstream/runtime/resources/bin',
  '-C',build,'input-manifest.json','upstream/provenance.json','upstream/runtime','bin'],{stdio:'inherit'});
console.log(JSON.stringify({file:output,bytes:fs.statSync(output).size,sha256:await sha256(output)},null,2));
