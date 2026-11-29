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
const native=path.join(build,'unix-native'); fs.mkdirSync(native,{recursive:true});
const packages={'better-sqlite3':'12.11.1','node-pty':'1.1.0','node-hid':'3.4.0','@serialport/bindings-cpp':'12.0.1','node-gyp-build':'4.8.4','@electron/rebuild':'4.2.1'};
if(process.platform==='darwin') packages['objc-js']='1.5.0';
fs.writeFileSync(path.join(native,'package.json'),JSON.stringify({name:'axhub-native-build-inputs',version:'1.0.0',private:true,dependencies:packages}));
execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund'],{cwd:native,stdio:'inherit'});
const { rebuild }=await import(pathToFileURL(createRequire(path.join(native,'package.json')).resolve('@electron/rebuild')));
await rebuild({buildPath:native,electronVersion:lock.desktop.electron,arch:process.arch,force:true,onlyModules:Object.keys(packages).filter(name=>name!=='@electron/rebuild')});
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
  fs.cpSync(path.join(native,'node_modules',name),destination,{recursive:true});
}
function removeBuildCommands(directory){
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name);
    if(entry.name==='.bin'&&entry.isDirectory())fs.rmSync(file,{recursive:true,force:true});
    else if(entry.isDirectory())removeBuildCommands(file);
  }
}
removeBuildCommands(path.join(unpacked,'node_modules'));
const downloads=path.join(build,'electron-runtime'); fs.mkdirSync(downloads,{recursive:true});
const filename=`electron-v${lock.desktop.electron}-${process.platform}-${process.arch}.zip`;
execFileSync('gh',['release','download',`v${lock.desktop.electron}`,'--repo','electron/electron','--pattern',filename,'--pattern','SHASUMS256.txt','--dir',downloads],{stdio:'inherit'});
const checksums=fs.readFileSync(path.join(downloads,'SHASUMS256.txt'),'utf8');
const expected=checksums.split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(([,name])=>name?.replace(/^\*/, '')===filename)?.[0];
if(!expected||await sha256(path.join(downloads,filename))!==expected)throw Error('Electron runtime checksum mismatch');
const runtime=path.join(build,'unix-electron'); fs.mkdirSync(runtime,{recursive:true});
if(process.platform==='darwin')execFileSync('ditto',['-x','-k',path.join(downloads,filename),runtime],{stdio:'inherit'});
else execFileSync('unzip',['-q',path.join(downloads,filename),'-d',runtime],{stdio:'inherit'});
const source=process.platform==='darwin'?path.join(runtime,'Electron.app'):runtime;
const resources=path.join(source,process.platform==='darwin'?'Contents/Resources':'resources');
await asar.createPackageWithOptions(unpacked,path.join(resources,'app.asar'),{unpack:'**/*.{node,dylib,so,dll,exe}',unpackDir:'**/build/Release'});
const hash=await sha256(path.join(resources,'app.asar'));
fs.writeFileSync(path.join(build,'upstream/provenance.json'),JSON.stringify({platform:process.platform,arch:process.arch,version:lock.desktop.version,source,archive:path.join(resources,'app.asar'),archiveSha256:hash,patchedBaseline:true,electronVersion:lock.desktop.electron,electronSha256:expected},null,2));
// The downloaded Windows directory is never a fallback runtime on Unix.
// Its immutable ASAR remains available for source-oriented regression fixtures.
const report={source,archiveSha256:hash,electronSha256:expected,modules:packages};
fs.writeFileSync(path.join(build,'unix-runtime.json'),JSON.stringify(report,null,2));
for(const directory of [unpacked,native,downloads]){
  if(path.dirname(directory)!==build)throw Error('Unexpected temporary directory');
  fs.rmSync(directory,{recursive:true,force:true});
}
console.log(JSON.stringify(report,null,2));
