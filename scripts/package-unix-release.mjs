import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { sha256 } from './lib/build-inputs.mjs';

if(!['darwin','linux'].includes(process.platform))throw Error('Unix release requires a native runner');
const root=path.resolve(import.meta.dirname,'..'), require=createRequire(import.meta.url);
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version;
if(stage.platform!==process.platform||stage.arch!==process.arch)throw Error('Stage architecture mismatch');
for(const [name,expected] of [['app.asar',stage.patchedArchiveSha256],['bin/codex',stage.backendSha256],['bin/CLIProxyAPI',stage.proxySha256]])
  if(await sha256(path.join(stage.resources,name))!==expected)throw Error(`Staged payload changed: ${name}`);
const builder=require('electron-builder');
const platform=process.platform==='darwin'?builder.Platform.MAC:builder.Platform.LINUX;
const targets=process.platform==='darwin'?['dmg','zip']:['AppImage','deb'];
const files=await builder.build({projectDir:root,prepackaged:process.platform==='darwin'?stage.bundle:stage.stage,
  config:{extends:path.join(root,'packaging/electron-builder.yml'),...(process.platform==='darwin'?{mac:{identity:null,icon:'desktop/assets/axhub.png'}}:{linux:{icon:'desktop/assets/axhub.png'}})},
  targets:platform.createTarget(targets,process.arch==='arm64'?builder.Arch.arm64:builder.Arch.x64),publish:'never'});
const artifacts=await Promise.all(files.map(async file=>({name:path.basename(file),bytes:fs.statSync(file).size,sha256:await sha256(file)})));
const prefix=`AXHub-${version}-${process.platform}-${process.arch}`;
fs.writeFileSync(path.join(root,'.artifacts/releases',`${prefix}-manifest.json`),JSON.stringify({version,...stage,artifacts},null,2));
fs.writeFileSync(path.join(root,'.artifacts/releases',`${prefix}-SHA256SUMS.txt`),artifacts.map(a=>`${a.sha256}  ${a.name}`).join('\n')+'\n');
if(process.platform==='darwin')execFileSync('codesign',['--verify','--deep','--strict',stage.bundle],{stdio:'inherit'});
console.log(JSON.stringify(artifacts,null,2));
