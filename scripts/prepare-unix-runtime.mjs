import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as asar from '@electron/asar';
import { sha256 } from './lib/build-inputs.mjs';

if (!['darwin','linux'].includes(process.platform)) throw Error('Run on a native macOS or Linux GitHub runner');
const root=path.resolve(import.meta.dirname,'..'), build=path.join(root,'.build');
const lock=JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json')));
const input=JSON.parse(fs.readFileSync(path.join(build,'input-manifest.json')));
const baseline=path.join(build,'upstream/runtime/resources/app.asar');
if (await sha256(baseline)!==input.hashes['upstream/runtime/resources/app.asar']) throw Error('Desktop baseline checksum mismatch');
// The host requires OpenAI's Owl shell APIs, which stock Electron does not ship.
const downloads=path.join(build,'electron-runtime'); fs.mkdirSync(downloads,{recursive:true});
const runtime=path.join(build,'unix-electron'); fs.mkdirSync(runtime,{recursive:true});
const hostVersion='26.1120.50957';
let source, runtimeDigest;
if(process.platform==='darwin'){
  const archive=path.join(downloads,'official-macos.zip');
  execFileSync('curl',['-fL','--retry','3','-o',archive,`https://persistent.oaistatic.com/codex-app-prod/ChatGPT-darwin-arm64-${hostVersion}.zip`],{stdio:'inherit'});
  if(fs.statSync(archive).size!==662370089)throw Error('Official macOS archive size changed');
  execFileSync('ditto',['-x','-k',archive,runtime],{stdio:'inherit'});
  source=path.join(runtime,fs.readdirSync(runtime).find(name=>name.endsWith('.app'))??'missing.app');
  execFileSync('codesign',['--verify','--deep','--strict',source],{stdio:'inherit'});
  // codesign prints identity on stderr; inspect it without weakening validation.
  const identity=execFileSync('sh',['-c','codesign -d --verbose=4 "$1" 2>&1','sh',source],{encoding:'utf8'});
  if(!/Authority=Developer ID Application: OpenAI/.test(identity))throw Error('Unexpected official macOS signer');
  runtimeDigest=await sha256(archive);
  if(runtimeDigest!=='2c16671fcaad5291a2f6be135e1282961d5342639c3db55514a1af1a881dde6f')throw Error('Official macOS package checksum mismatch');
}else{
  const archive=path.join(downloads,'official-linux.deb');
  execFileSync('curl',['-fL','--retry','3','-o',archive,`https://persistent.oaistatic.com/codex-app-prod/linux/deb/pool/main/c/chatgpt/chatgpt_${hostVersion}_amd64.deb`],{stdio:'inherit'});
  runtimeDigest=await sha256(archive);
  if(runtimeDigest!=='e8ab38df96d6070fd5d4582a606490637728243bb529e9edae19b3f0a6e664d2')throw Error('Official Linux package checksum mismatch');
  execFileSync('dpkg-deb',['-x',archive,runtime],{stdio:'inherit'});
  function findApplication(directory,depth=0){
    if(depth>5)return;
    if(fs.existsSync(path.join(directory,'resources/app.asar')))return directory;
    for(const entry of fs.readdirSync(directory,{withFileTypes:true}))if(entry.isDirectory()){
      const found=findApplication(path.join(directory,entry.name),depth+1);if(found)return found;
    }
  }
  source=findApplication(runtime);
  if(!source)throw Error('Official Linux application layout changed');
}
const executable=process.platform==='darwin'
  ?path.join(source,'Contents/MacOS',execFileSync('plutil',['-extract','CFBundleExecutable','raw','-o','-',path.join(source,'Contents/Info.plist')],{encoding:'utf8'}).trim())
  :['chatgpt','ChatGPT','codex','electron'].map(name=>path.join(source,name)).find(file=>fs.existsSync(file));
if(!executable)throw Error('Official shell executable missing');
const officialMetadata=JSON.parse(asar.extractFile(path.join(source,process.platform==='darwin'?'Contents/Resources/app.asar':'resources/app.asar'),'package.json'));
const officialResources=path.join(source,process.platform==='darwin'?'Contents/Resources':'resources');
const officialSqlite=path.join(build,'owl-sqlite');
// Owl has a custom V8 ABI, in addition to NODE_MODULE_VERSION. Retain its
// vendor-built SQLite module and matching JS rather than load stock V8 symbols.
asar.extractAll(path.join(officialResources,'app.asar'),path.join(build,'official-desktop-source'));
const sqliteSource=path.join(build,'official-desktop-source/node_modules/better-sqlite3');
if(!fs.existsSync(sqliteSource))throw Error('Pinned Owl SQLite module is unavailable');
fs.cpSync(sqliteSource,officialSqlite,{recursive:true});
fs.rmSync(path.join(build,'official-desktop-source'),{recursive:true,force:true});
console.log(JSON.stringify({hostVersion,main:officialMetadata.main}));
// Production Owl packages omit development dependency/framework metadata.
// Use the pinned desktop ABI and verify real addon loading in the staged shell.
// The pinned Owl 158 shell embeds Node ABI 143 (Electron 40), not the ABI
// of the Windows desktop baseline. Real staged addon loading verifies this.
const electronVersion=officialMetadata.devDependencies?.electron?.match(/\d+\.\d+\.\d+/)?.[0]??'40.0.0';
if(!/^\d+\.\d+\.\d+$/.test(electronVersion))throw Error('Official shell Electron version unavailable');
const native=path.join(build,'unix-native'); fs.mkdirSync(native,{recursive:true});
const packages={'better-sqlite3':'12.11.1','node-pty':'1.1.0','node-hid':'3.4.0','@serialport/bindings-cpp':'12.0.1','node-gyp-build':'4.8.4','@electron/rebuild':'4.2.1'};
if(process.platform==='darwin') packages['objc-js']='1.5.0';
fs.writeFileSync(path.join(native,'package.json'),JSON.stringify({name:'axhub-native-build-inputs',version:'1.0.0',private:true,dependencies:packages}));
execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund'],{cwd:native,stdio:'inherit'});
const { rebuild }=await import(pathToFileURL(createRequire(path.join(native,'package.json')).resolve('@electron/rebuild')));
await rebuild({buildPath:native,electronVersion,arch:process.arch,force:true,onlyModules:Object.keys(packages).filter(name=>name!=='@electron/rebuild')});
// Carry support packages used by rebuilt addons (bindings/file-uri-to-path and
// the serialport base interfaces), without replacing bundled app dependencies.

const unpacked=path.join(build,'unix-desktop-source'); fs.mkdirSync(unpacked,{recursive:true});
asar.extractAll(baseline,unpacked);
for(const name of ['bindings','file-uri-to-path','node-addon-api','node-gyp-build','@serialport/bindings-interface','@serialport/parser-readline','@serialport/parser-delimiter']){
  const from=path.join(native,'node_modules',name),to=path.join(unpacked,'node_modules',name);
  if(fs.existsSync(from)&&!fs.existsSync(to))fs.cpSync(from,to,{recursive:true});
}
for(const [name,target] of [
  ['better-sqlite3','node_modules/better-sqlite3'],['node-pty','node_modules/node-pty'],
  ['node-hid','node_modules/@worklouder/device-kit-oai/node_modules/node-hid'],
  ['@serialport/bindings-cpp','node_modules/@worklouder/device-kit-oai/node_modules/@serialport/bindings-cpp'],
  ...(process.platform==='darwin'?[['objc-js','node_modules/objc-js']]:[]),
]) {
  const destination=path.join(unpacked,target);
  if(!destination.startsWith(unpacked+path.sep)) throw Error('Invalid module destination');
  fs.rmSync(destination,{recursive:true,force:true});
  fs.cpSync(name==='better-sqlite3'?officialSqlite:path.join(native,'node_modules',name),destination,{recursive:true});
}
function removeBuildCommands(directory){
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name);
    if(entry.name==='.bin'&&entry.isDirectory())fs.rmSync(file,{recursive:true,force:true});
    else if(entry.isDirectory())removeBuildCommands(file);
    else if(/\.(?:exe|dll)$/i.test(entry.name))fs.unlinkSync(file);
  }
}
removeBuildCommands(path.join(unpacked,'node_modules'));
const resources=path.join(source,process.platform==='darwin'?'Contents/Resources':'resources');
// Build provenance is not runtime configuration; omit upstream workstation paths.
const hostMetadata=path.join(resources,'owl-electron-app.json');
if(fs.existsSync(hostMetadata))fs.writeFileSync(hostMetadata,JSON.stringify({runtimeName:'owl',hostVersion}));
fs.rmSync(path.join(resources,'app.asar.unpacked'),{recursive:true,force:true});
await asar.createPackageWithOptions(unpacked,path.join(resources,'app.asar'),{unpack:'**/*.{node,dylib,so,dll,exe}',unpackDir:'**/build/Release'});
const hash=await sha256(path.join(resources,'app.asar'));
fs.writeFileSync(path.join(build,'upstream/provenance.json'),JSON.stringify({platform:process.platform,arch:process.arch,version:lock.desktop.legacyVersion,source,archive:path.join(resources,'app.asar'),archiveSha256:hash,patchedBaseline:true,electronVersion,electronSha256:runtimeDigest,hostVersion},null,2));
// The downloaded Windows directory is never a fallback runtime on Unix.
// Its immutable ASAR remains available for source-oriented regression fixtures.
const report={source,archiveSha256:hash,electronSha256:runtimeDigest,electronVersion,hostVersion,modules:packages,
  sqliteRuntime:'pinned official Owl vendor ABI; matching JS and binary'};
fs.writeFileSync(path.join(build,'unix-runtime.json'),JSON.stringify(report,null,2));
for(const directory of [unpacked,native,downloads,officialSqlite]){
  if(path.dirname(directory)!==build)throw Error('Unexpected temporary directory');
  fs.rmSync(directory,{recursive:true,force:true});
}
console.log(JSON.stringify(report,null,2));
