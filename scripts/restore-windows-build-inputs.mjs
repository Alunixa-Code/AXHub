import fs from 'node:fs';
import path from 'node:path';
import { backendFingerprint, sha256 } from './lib/build-inputs.mjs';
const root=path.resolve(import.meta.dirname,'..');
const build=path.join(root,'.build');
const manifest=JSON.parse(fs.readFileSync(path.join(build,'input-manifest.json'),'utf8'));
const runtimeOnly=process.argv.includes('--runtime-only');
if(!runtimeOnly&&manifest.backendFingerprint!==backendFingerprint(root))throw new Error('Cached backend does not match the checked-out Rust source. Compile and upload fresh Windows build inputs.');
for(const [name,expected]of Object.entries(manifest.hashes)) {
  const file=path.resolve(build,name);
  if(!file.startsWith(build+path.sep)||await sha256(file)!==expected)throw new Error(`Build input checksum mismatch: ${name}`);
}
if(runtimeOnly){
  const binaries=path.resolve(build,'bin');
  if(path.dirname(binaries)!==build)throw new Error('Unsafe baseline binary directory');
  fs.rmSync(binaries,{recursive:true,force:true});
}
const previous=JSON.parse(fs.readFileSync(path.join(build,'upstream/provenance.json'),'utf8'));
const runtime=path.join(build,'upstream/runtime');
fs.writeFileSync(path.join(build,'upstream/provenance.json'),JSON.stringify({
  ...previous,source:runtime,archive:path.join(runtime,'resources/app.asar'),
  archiveSha256:manifest.hashes['upstream/runtime/resources/app.asar'],
},null,2)+'\n');
console.log(runtimeOnly?'Verified desktop runtime restored; baseline backend discarded':'Windows runtime and source-matched precompiled backend restored');
