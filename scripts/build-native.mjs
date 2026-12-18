import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const root=path.resolve(import.meta.dirname,'..');
const lock=JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8'));
const appVersion=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
const windows=process.platform==='win32';
const options={cwd:root,stdio:'inherit'};
const node=file=>execFileSync(process.execPath,[path.join(root,'scripts',file)],options);
const powershell=file=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts',file)],options);
const rust=process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':null;
if(!rust||!['darwin','linux','win32'].includes(process.platform))throw new Error(`Unsupported build host ${process.platform}/${process.arch}`);

node('prepare-sources.mjs');
if(windows) {
  if(process.arch!=='x64')throw new Error('The Windows build uses the pinned x64 upstream application');
  powershell('build-vault.ps1');
  powershell('build-proxy.ps1');
  powershell('build-backend.ps1');
} else {
  node('patch-backend.mjs');
  const bin=path.join(root,'.build/bin');
  fs.mkdirSync(bin,{recursive:true});
  const source=path.join(root,'.references/codex');
  const target=`${rust}-${process.platform==='darwin'?'apple-darwin':'unknown-linux-gnu'}`;
  const {version,profile}=lock.v8;
  const prefix=`rusty_v8_${profile}_${target}`;
  const archive=`lib${prefix}.a.gz`, binding=`src_binding_${profile}_${target}.rs`, manifest=`${prefix}.sha256`;
  const releases=`https://github.com/openai/codex/releases/download/rusty-v8-v${version}`;
  const pinned=fs.readFileSync(path.join(source,'third_party/v8',`rusty_v8_${version.replaceAll('.','_')}_release_manifests.sha256`),'utf8');
  const hashLine=(data,name)=>data.split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(([hash,file])=>/^[0-9a-f]{64}$/.test(hash)&&file?.replace(/^\*/, '')===name)?.[0];
  const directory=path.join(root,'.build/v8',target);
  fs.mkdirSync(directory,{recursive:true});
  async function fetchVerified(name,expected){
    if(!expected)throw new Error(`Upstream does not pin ${name} for ${target}`);
    const file=path.join(directory,name);
    const digest=async input=>{
      const hash=createHash('sha256');
      await pipeline(fs.createReadStream(input),hash);
      return hash.digest('hex');
    };
    if(fs.existsSync(file)&&await digest(file)===expected)return file;
    const response=await fetch(`${releases}/${name}`,{signal:AbortSignal.timeout(600_000)});
    if(!response.ok||!response.body)throw new Error(`V8 download failed for ${name}: HTTP ${response.status}`);
    const temporary=`${file}.${process.pid}.tmp`;
    try {
      await pipeline(Readable.fromWeb(response.body),fs.createWriteStream(temporary,{flags:'wx'}));
      if(await digest(temporary)!==expected)throw new Error(`V8 checksum mismatch: ${name}`);
      fs.renameSync(temporary,file);
    } finally { if(fs.existsSync(temporary))fs.unlinkSync(temporary); }
    return file;
  }
  const manifestFile=await fetchVerified(manifest,hashLine(pinned,manifest));
  const manifestData=fs.readFileSync(manifestFile,'utf8');
  const env={
    ...process.env, RUSTY_V8_ARCHIVE:await fetchVerified(archive,hashLine(manifestData,archive)),
    RUSTY_V8_SRC_BINDING_PATH:await fetchVerified(binding,hashLine(manifestData,binding)),
    CARGO_NET_GIT_FETCH_WITH_CLI:'true',CARGO_TARGET_DIR:path.join(root,'.build/cargo-target'),
    CARGO_PROFILE_RELEASE_DEBUG:'0',CARGO_PROFILE_RELEASE_STRIP:'symbols',
    CARGO_PROFILE_RELEASE_LTO:'off',CARGO_PROFILE_RELEASE_CODEGEN_UNITS:'16',
    CARGO_PROFILE_RELEASE_OPT_LEVEL:'2',CARGO_PROFILE_RELEASE_PANIC:'abort',
    CARGO_BUILD_JOBS:process.env.AXHUB_BUILD_JOBS??'4',
  };
  execFileSync('cargo',[`+${lock.codex.rust}`,'build','--release','-p','codex-cli','--bin','codex','--target',target],{cwd:path.join(source,'codex-rs'),env,stdio:'inherit'});
  fs.copyFileSync(path.join(env.CARGO_TARGET_DIR,target,'release/codex'),path.join(bin,'codex'));
  const overlay=execFileSync(process.execPath,[path.join(root,'scripts/proxy-overlay.mjs'),'create'],{cwd:root,encoding:'utf8'}).trim();
  try {
    execFileSync('go',['test','-p','4','-overlay',overlay,'./internal/registry','./internal/runtime/executor','-run','^TestAXHubClaude','-count=1'],{
      cwd:path.join(root,'.references/proxy'),env:{...process.env,CGO_ENABLED:'0'},stdio:'inherit',
    });
    execFileSync('go',['build','-trimpath','-overlay',overlay,'-ldflags',`-s -w -X main.Version=axhub-${appVersion}`,'-o',path.join(bin,'CLIProxyAPI'),'./cmd/server'],{
      cwd:path.join(root,'.references/proxy'),env:{...process.env,CGO_ENABLED:'0'},stdio:'inherit',
    });
  } finally { execFileSync(process.execPath,[path.join(root,'scripts/proxy-overlay.mjs'),'clean',overlay],options); }
  for(const file of ['codex','CLIProxyAPI'])fs.chmodSync(path.join(bin,file),0o755);
}
