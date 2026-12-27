import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import * as asar from '@electron/asar';
import { sha256 } from './lib/build-inputs.mjs';

const stage=JSON.parse(fs.readFileSync('.artifacts/stage-manifest.json'));
if(stage.patchedWebviewArchiveSha256){
  const file=path.join(stage.resources,'webview.asar');
  if(!fs.existsSync(file))throw Error('Split renderer archive is missing');
  const hash=await sha256(file);
  if(hash!==stage.patchedWebviewArchiveSha256)throw Error('Split renderer checksum mismatch');
}
if(stage.platform!==process.platform||stage.arch!==process.arch)throw Error('Native stage architecture mismatch');
if(process.platform==='win32')for(const name of ['codex-command-runner.exe','codex-windows-sandbox-setup.exe']){
  const input=path.join('.build/bin',name),output=path.join(stage.resources,'bin',name);
  if(!fs.existsSync(output)||await sha256(input)!==await sha256(output))
    throw Error(`Packaged Windows sandbox helper is missing or stale: ${name}`);
}
if(process.platform!=='win32'){
  const foreign=asar.listPackage(path.join(stage.resources,'app.asar')).filter(name=>/\.(?:exe|dll)$/i.test(name));
  if(stage.patchedWebviewArchiveSha256&&asar.listPackage(path.join(stage.resources,'webview.asar')).some(name=>/\.(?:exe|dll)$/i.test(name)))
    throw Error('Windows executable was embedded in the split renderer archive');
  function check(directory){
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      const file=path.join(directory,entry.name);
      if(entry.isDirectory())check(file);
      else if(/\.(?:exe|dll)$/i.test(entry.name))foreign.push(path.relative(stage.bundle,file));
    }
  }
  check(stage.bundle);
  if(foreign.length)throw Error(`Windows binaries in Unix payload: ${foreign.join(', ')}`);
  for(const name of ['codex','CLIProxyAPI']){
    const file=path.join(stage.resources,'bin',name);
    if((fs.statSync(file).mode&0o111)!==0o111)throw Error('Embedded executable permissions lost');
    execFileSync(file,[name==='codex'?'--version':'--help'],{stdio:'pipe'});
  }
  if(process.platform==='darwin')execFileSync('codesign',['--verify','--deep','--strict',stage.bundle],{stdio:'inherit'});
}
console.log(JSON.stringify({platform:process.platform,arch:process.arch,payloadVerified:true}));
