import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { sha256 } from './lib/build-inputs.mjs';
import {writePublicManifest} from './lib/release-assets.mjs';

if(!['darwin','linux'].includes(process.platform))throw Error('Unix release requires a native runner');
const root=path.resolve(import.meta.dirname,'..'), require=createRequire(import.meta.url);
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version;
if(stage.platform!==process.platform||stage.arch!==process.arch)throw Error('Stage architecture mismatch');
for(const [name,expected] of [['app.asar',stage.patchedArchiveSha256],...(stage.patchedWebviewArchiveSha256?[['webview.asar',stage.patchedWebviewArchiveSha256]]:[]),['bin/codex',stage.backendSha256],['bin/CLIProxyAPI',stage.proxySha256]])
  if(await sha256(path.join(stage.resources,name))!==expected)throw Error(`Staged payload changed: ${name}`);
const builder=require('electron-builder');
const platform=process.platform==='darwin'?builder.Platform.MAC:builder.Platform.LINUX;
const targets=process.platform==='darwin'?['dmg','zip']:['AppImage','deb'];
const files=await builder.build({projectDir:root,prepackaged:process.platform==='darwin'?stage.bundle:stage.stage,
  config:{extends:path.join(root,'packaging/electron-builder.yml')},
  targets:platform.createTarget(targets,process.arch==='arm64'?builder.Arch.arm64:builder.Arch.x64),publish:'never'});
const {artifacts}=await writePublicManifest(root,stage,files);
if(process.platform==='darwin')execFileSync('codesign',['--verify','--deep','--strict',stage.bundle],{stdio:'inherit'});
console.log(JSON.stringify(artifacts,null,2));
