import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {createRequire} from 'node:module';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const root=path.resolve(import.meta.dirname,'..');
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const executableIndex=process.argv.indexOf('--executable');
const executable=executableIndex<0?stage.executable:path.resolve(process.argv[executableIndex+1]);
const directory=fs.mkdtempSync(path.join(root,'.artifacts/unix-startup-'));
const report=path.join(directory,'report.json');
const home=path.join(directory,'home');
fs.mkdirSync(home);
const userData=path.join(home,process.platform==='darwin'?'Library/Application Support':process.platform==='win32'?'AppData/Roaming':'.config','AXHub');
fs.mkdirSync(userData,{recursive:true});
// Pick a disposable loopback port without touching the running user's gateway.
const probe=net.createServer();
await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
const gatewayPort=probe.address().port;
await new Promise(resolve=>probe.close(resolve));
const {HubStore}=createRequire(import.meta.url)('../desktop/store.cjs');
new HubStore(path.join(home,'.codex'),{isEncryptionAvailable:()=>false}).setGatewayPort(gatewayPort);
const env={...process.env,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.join(home,'.config'),
  XDG_CACHE_HOME:path.join(home,'.cache'),AXHUB_HOME:path.join(home,'.codex'),CODEX_HOME:path.join(home,'.codex'),
  APPDATA:path.join(home,'AppData/Roaming'),LOCALAPPDATA:path.join(home,'AppData/Local'),
  CODEX_ELECTRON_USER_DATA_PATH:userData,AXHUB_DISABLE_USAGE:'1',AXHUB_USER_DATA:userData,AXHUB_UNIX_SMOKE_REPORT:report};
if(process.platform==='win32'){
  // Restrict just this smoke process tree to a dead outbound proxy; local IPC stays available.
  Object.assign(env,{HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'});
  for(const name of ['USERPROFILE','APPDATA','LOCALAPPDATA'])env[name]=process.env[name];
}
if(process.platform==='darwin')env.NODE_USE_SYSTEM_CA='0';
fs.mkdirSync(path.join(userData,'Chromium'),{recursive:true});
for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','OPENAI_API_KEY','CODEX_API_KEY','AXHUB_CONTROL_TOKEN','AXHUB_CONTROL_URL'])delete env[key];
const child=spawn(executable,['--axhub-unix-smoke',`--user-data-dir=${userData}`,'--enable-logging=stderr',
  ...(process.platform==='win32'?['--proxy-server=http://127.0.0.1:1']:[]),
  ...(process.platform==='darwin'?['--use-mock-keychain']:[]),
  ...(process.platform==='linux'?['--no-sandbox','--password-store=basic']:[])],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let stderr='',failure;
child.stderr.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.stdout.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.once('error',error=>{failure=error;});
try{
  const deadline=Date.now()+110000;
  while(!fs.existsSync(report)&&child.exitCode===null&&child.signalCode===null&&!failure&&Date.now()<deadline)await delay(200);
  if(failure)throw failure;
  if(!fs.existsSync(report)){
    const phases=fs.existsSync(`${report}.phases`)?fs.readFileSync(`${report}.phases`,'utf8'):'none';
    console.error(JSON.stringify({phases,resources:fs.readdirSync(stage.resources)}));
    if(process.platform==='darwin'&&child.pid&&child.exitCode===null&&child.signalCode===null){
      try{
        const sample=execFileSync('/usr/bin/sample',[String(child.pid),'1','1'],{encoding:'utf8',timeout:10000,maxBuffer:2*1024*1024});
        fs.writeFileSync(path.join(root,'.artifacts/macos-native-sample.txt'),sample);
        console.error(sample.slice(0,14000));
      }catch{ /* Keep the original startup failure. */ }
    }
    throw Error(`Native desktop produced no report (exit ${child.exitCode}, signal ${child.signalCode}): ${stderr}`);
  }
  const result=JSON.parse(fs.readFileSync(report));
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify(result,null,2));
  if(!result.ok)throw Error(JSON.stringify(result));
  console.log(JSON.stringify(result));
}catch(error){
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:false,error:error.message,stderr},null,2));
  throw error;
}finally{
  if(child.exitCode===null){
    child.kill();
    await Promise.race([new Promise(resolve=>child.once('close',resolve)),delay(5000)]);
    if(child.exitCode===null)child.kill('SIGKILL');
  }
}
