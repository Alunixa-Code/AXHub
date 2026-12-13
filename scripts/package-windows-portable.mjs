import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import * as asar from '@electron/asar';
import {writePublicManifest} from './lib/release-assets.mjs';

if(process.platform!=='win32')throw new Error('This delivery command packages Windows only');
const root=path.resolve(import.meta.dirname,'..');
const metadata=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const manifest=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json'),'utf8'));
const require=createRequire(import.meta.url);
const installerZip=process.argv.includes('--installer-zip');
const releaseDirectory=process.env.AXHUB_RELEASE_DIR?path.resolve(process.env.AXHUB_RELEASE_DIR):path.join(root,'.artifacts/releases');
async function digest(file){
  const hash=createHash('sha256');await pipeline(fs.createReadStream(file),hash);return hash.digest('hex');
}
const embedded=JSON.parse(asar.extractFile(path.join(manifest.resources,'app.asar'),'package.json'));
if(embedded.version!==metadata.version||embedded.main!=='desktop/bootstrap.cjs')throw new Error('Stage does not match the AXHub source version');
for(const [file,expected]of [
  ['app.asar',manifest.patchedArchiveSha256],['bin/codex.exe',manifest.backendSha256],
  ...(manifest.patchedWebviewArchiveSha256 ? [['webview.asar',manifest.patchedWebviewArchiveSha256]] : []),
  ['bin/CLIProxyAPI.exe',manifest.proxySha256],['bin/axhub-vault.exe',manifest.vaultSha256],
])if(await digest(path.join(manifest.resources,file))!==expected)throw new Error(`Stage checksum mismatch: ${file}`);
const builder=require('electron-builder');
const artifacts=await builder.build({
  projectDir:root,prepackaged:manifest.stage,config:{extends:path.join(root,'packaging/electron-builder.yml'),directories:{output:releaseDirectory}},
  targets:builder.Platform.WINDOWS.createTarget(installerZip?['nsis','portable','zip']:['portable'],builder.Arch.x64),publish:'never',
});
const files=await Promise.all(artifacts.map(async file=>({file,bytes:fs.statSync(file).size,sha256:await digest(file)})));
if(installerZip){
  for(const name of [`AXHub-${metadata.version}-Setup-x64.exe`,`AXHub-${metadata.version}-portable-x64.exe`])
    if(!files.some(artifact=>path.basename(artifact.file)===name&&artifact.bytes>0))throw new Error(`Missing release artifact: ${name}`);
  const archive=files.find(artifact=>artifact.file.endsWith('.zip'));
  if(!archive)throw new Error('Missing unpack-and-run ZIP release');
  const sevenZip=require('7zip-bin').path7za;
  execFileSync(sevenZip,['t','-bd',archive.file],{windowsHide:true,stdio:'pipe'});
  const listing=execFileSync(sevenZip,['l','-slt',archive.file],{windowsHide:true,encoding:'utf8',maxBuffer:8*1024*1024}).replaceAll('\\','/');
  for(const name of ['AXHub.exe','resources/app.asar','resources/bin/codex.exe','resources/bin/CLIProxyAPI.exe','resources/axhub.ico',...(manifest.patchedWebviewArchiveSha256?['resources/webview.asar']:[])])
    if(!listing.split(/\r?\n/).includes(`Path = ${name}`))throw new Error(`ZIP payload is missing ${name}`);
}
const report={version:metadata.version,acceptance:'User requested manual desktop acceptance; npm/cargo tests only.',...manifest,
  targets:installerZip?['nsis','portable','zip']:['portable'],zipIntegrityVerified:installerZip,artifacts:files};
fs.writeFileSync(path.join(root,installerZip?'.artifacts/windows-release-manifest.json':'.artifacts/portable-manifest.json'),JSON.stringify(report,null,2)+'\n');
await writePublicManifest(root,manifest,files.map(item=>item.file));
console.log(JSON.stringify(report,null,2));
