import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const require=createRequire(import.meta.url);
const {flipFuses,FuseV1Options,FuseVersion}=require('@electron/fuses');
const builder=require('electron-builder');
const root=path.resolve(import.meta.dirname,'..');
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const provenance=readJson(path.join(root,'.build/upstream/provenance.json'));
const source=provenance.source;
const patched=path.join(root,'.build/AXHub-patched.app.asar');
const backend=path.join(root,'.build/bin/codex.exe');
const proxy=path.join(root,'.build/bin/CLIProxyAPI.exe');
for(const file of [patched,backend,proxy])if(!fs.existsSync(file))throw new Error(`Missing build input: ${file}`);
if(process.platform!=='win32')throw new Error('The current build host is not Windows; provide platform-specific upstream runtime inputs for macOS/Linux packaging');
const stage=path.join(root,'.artifacts/stage/win32-x64');
fs.rmSync(stage,{recursive:true,force:true});
fs.cpSync(source,stage,{recursive:true});
const resources=path.join(stage,'resources');
fs.copyFileSync(patched,path.join(resources,'app.asar'));
const binDir=path.join(resources,'bin');
fs.rmSync(binDir,{recursive:true,force:true});fs.mkdirSync(binDir,{recursive:true});
fs.copyFileSync(backend,path.join(binDir,'codex.exe'));
fs.copyFileSync(proxy,path.join(binDir,'CLIProxyAPI.exe'));
const appIni=path.join(resources,'owl-app.ini');
if(fs.existsSync(appIni))fs.writeFileSync(appIni,'[Owl]\nUserDataDirectoryName=AXHub\nAppVersion=0.1.0\n');
const owlJson=path.join(resources,'owl-electron-app.json');
if(fs.existsSync(owlJson))fs.writeFileSync(owlJson,JSON.stringify({packagedFrom:'AXHub',runtimeArchiveSha:hash(path.join(resources,'app.asar')),runtimeName:'owl'},null,2)+'\n');
const originalExe=path.join(stage,'ChatGPT.exe');
const executable=path.join(stage,'AXHub.exe');
if(fs.existsSync(originalExe)){fs.renameSync(originalExe,executable);}
if(!fs.existsSync(executable))throw new Error('Upstream Electron executable was not found');
await flipFuses(executable,{
  version:FuseVersion.V1,
  [FuseV1Options.RunAsNode]:false,
  [FuseV1Options.EnableCookieEncryption]:false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]:true,
  [FuseV1Options.EnableNodeCliInspectArguments]:true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]:false,
  [FuseV1Options.OnlyLoadAppFromAsar]:false,
});
const report={source,sourceArchiveSha256:provenance.archiveSha256,patchedArchiveSha256:hash(path.join(resources,'app.asar')),backendSha256:hash(backend),proxySha256:hash(proxy),stage,executable};
fs.mkdirSync(path.join(root,'.artifacts'),{recursive:true});
fs.writeFileSync(path.join(root,'.artifacts/stage-manifest.json'),JSON.stringify(report,null,2));
const config=readJson(path.join(root,'package.json'));
const artifacts=await builder.build({
  prepackaged:stage,
  config:{
    appId:'org.axhub.desktop',
    productName:'AXHub',
    version:config.version,
    executableName:'AXHub',
    directories:{output:path.join(root,'.artifacts/releases')},
    asar:false,
    compression:'store',
    win:{target:[{target:'nsis',arch:['x64']},{target:'portable',arch:['x64']}],signAndEditExecutable:false,publisherName:'AXHub contributors'},
    nsis:{oneClick:false,allowToChangeInstallationDirectory:true,perMachine:false},
    portable:{artifactName:'AXHub-${version}-portable-${arch}.${ext}'},
    publish:null,
  },
});
console.log(JSON.stringify({report,artifacts},null,2));
