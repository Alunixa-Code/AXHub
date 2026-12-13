import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {sha256} from './lib/build-inputs.mjs';

if(!['darwin','linux'].includes(process.platform))throw Error('Installer verification requires a native Unix runner');
const root=process.cwd(),stage=JSON.parse(fs.readFileSync('.artifacts/stage-manifest.json'));
const releases=path.resolve('.artifacts/releases');
const temporary=fs.mkdtempSync(path.resolve('.artifacts/installer-verification-'));
async function verifyResources(resources){
  for(const [name,hash]of [['app.asar',stage.patchedArchiveSha256],...(stage.patchedWebviewArchiveSha256?[['webview.asar',stage.patchedWebviewArchiveSha256]]:[]),['bin/codex',stage.backendSha256],['bin/CLIProxyAPI',stage.proxySha256]])
    if(await sha256(path.join(resources,name))!==hash)throw Error('Packaged installer differs from tested stage');
}
try{if(process.platform==='darwin'){
  const image=fs.readdirSync(releases).find(file=>file.endsWith('-arm64.dmg'));
  const mount=path.join(temporary,'mounted');fs.mkdirSync(mount);
  let mounted=false;
  try{
    execFileSync('hdiutil',['attach','-nobrowse','-readonly','-mountpoint',mount,path.join(releases,image)],{stdio:'pipe'});mounted=true;
    const bundle=path.join(mount,'AXHub.app');
    execFileSync('codesign',['--verify','--deep','--strict',bundle],{stdio:'inherit'});
    const plist=path.join(bundle,'Contents/Info.plist');
    const field=name=>execFileSync('plutil',['-extract',name,'raw','-o','-',plist],{encoding:'utf8'}).trim();
    if(field('CFBundleIdentifier')!=='org.axhub.desktop'||field('CFBundleIconFile')!=='axhub.icns')throw Error('Packaged macOS identity mismatch');
    await verifyResources(path.join(bundle,'Contents/Resources'));
  }finally{if(mounted)execFileSync('hdiutil',['detach',mount],{stdio:'pipe'});}
}else{
  const image=fs.readdirSync(releases).find(file=>file.endsWith('-x64.AppImage'));
  fs.chmodSync(path.join(releases,image),0o755);
  execFileSync(path.join(releases,image),['--appimage-extract'],{cwd:temporary,stdio:'pipe',maxBuffer:32*1024*1024});
  await verifyResources(path.join(temporary,'squashfs-root/resources'));
  const appDir=path.join(temporary,'squashfs-root');
  execFileSync(process.execPath,['scripts/verify-unix-desktop.mjs','--executable',path.join(appDir,'AppRun')],
    {cwd:root,stdio:'inherit',env:{...process.env,APPDIR:appDir}});
  const deb=fs.readdirSync(releases).find(file=>file.endsWith('-x64.deb'));
  const extracted=path.join(temporary,'deb');
  execFileSync('dpkg-deb',['-x',path.join(releases,deb),extracted],{stdio:'pipe'});
  function find(directory){
    if(fs.existsSync(path.join(directory,'resources/app.asar')))return directory;
    for(const entry of fs.readdirSync(directory,{withFileTypes:true}))if(entry.isDirectory()){
      const found=find(path.join(directory,entry.name));if(found)return found;
    }
  }
  const app=find(extracted);
  if(!app)throw Error('DEB app payload is missing');
  await verifyResources(path.join(app,'resources'));
}}finally{
  if(path.dirname(temporary)!==path.resolve('.artifacts'))throw Error('Unsafe verification cleanup');
  fs.rmSync(temporary,{recursive:true,force:true});
}
console.log(JSON.stringify({platform:process.platform,installersVerified:true}));
