import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as asar from '@electron/asar';

if(process.platform!=='win32')throw new Error('This delivery command packages Windows only');
const root=path.resolve(import.meta.dirname,'..');
const metadata=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const manifest=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json'),'utf8'));
const require=createRequire(import.meta.url);
async function digest(file){
  const hash=createHash('sha256');await pipeline(fs.createReadStream(file),hash);return hash.digest('hex');
}
const embedded=JSON.parse(asar.extractFile(path.join(manifest.resources,'app.asar'),'package.json'));
if(embedded.version!==metadata.version||embedded.main!=='desktop/bootstrap.cjs')throw new Error('Stage does not match the AXHub source version');
for(const [file,expected]of [
  ['app.asar',manifest.patchedArchiveSha256],['bin/codex.exe',manifest.backendSha256],
  ['bin/CLIProxyAPI.exe',manifest.proxySha256],['bin/axhub-vault.exe',manifest.vaultSha256],
])if(await digest(path.join(manifest.resources,file))!==expected)throw new Error(`Stage checksum mismatch: ${file}`);
const builder=require('electron-builder');
const artifacts=await builder.build({
  projectDir:root,prepackaged:manifest.stage,config:path.join(root,'packaging/electron-builder.yml'),
  targets:builder.Platform.WINDOWS.createTarget(['portable'],builder.Arch.x64),publish:'never',
});
const files=await Promise.all(artifacts.map(async file=>({file,bytes:fs.statSync(file).size,sha256:await digest(file)})));
const report={version:metadata.version,acceptance:'User requested manual desktop acceptance; npm/cargo tests only.',...manifest,artifacts:files};
fs.writeFileSync(path.join(root,'.artifacts/portable-manifest.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
