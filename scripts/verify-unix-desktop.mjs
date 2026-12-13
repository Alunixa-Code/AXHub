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
async function verifyConfiguration(configuration){
const directory=fs.mkdtempSync(path.join(root,'.artifacts/unix-startup-'));
const started=Date.now();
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
const store=new HubStore(path.join(home,'.codex'),{isEncryptionAvailable:()=>false});
store.setGatewayPort(gatewayPort);
if(configuration==='existing'){
  store.saveProvider({id:'existing',name:'Existing provider',protocol:'responses',base_url:'http://127.0.0.1:1/v1'});
  store.saveModel({id:'existing-model',name:'Claude 5.5 中文模型',model:'claude-opus-5-5',provider_id:'existing',kernel:'claude'});
  store.data.ui_preferences.reasoning_labels_english=true;store.save();
  fs.writeFileSync(path.join(home,'.codex','axhub.desktop-state.json'),JSON.stringify({'electron-persisted-atom-state':{'locale-override':'zh-CN'}}));
}
const env={...process.env,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:path.join(home,'.config'),
  XDG_CACHE_HOME:path.join(home,'.cache'),AXHUB_HOME:path.join(home,'.codex'),CODEX_HOME:path.join(home,'.codex'),
  APPDATA:path.join(home,'AppData/Roaming'),LOCALAPPDATA:path.join(home,'AppData/Local'),
  CODEX_ELECTRON_USER_DATA_PATH:userData,AXHUB_DISABLE_USAGE:'1',AXHUB_USER_DATA:userData,AXHUB_UNIX_SMOKE_REPORT:report,AXHUB_SMOKE_CONFIGURATION:configuration};
if(process.platform==='win32'){
  // The fresh fixture is offline; the existing fixture also covers live startup flags.
  if(configuration==='fresh')Object.assign(env,{HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'});
  env.USERPROFILE=process.env.USERPROFILE;
}
if(process.platform==='darwin')env.NODE_USE_SYSTEM_CA='0';
fs.mkdirSync(path.join(userData,'Chromium'),{recursive:true});
for(const key of Object.keys(env))if(/(?:TOKEN|PASSWORD|SECRET|API_KEY|ACCESS_KEY)$/.test(key)||['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','AXHUB_CONTROL_URL'].includes(key))delete env[key];
const child=spawn(executable,['--axhub-unix-smoke',`--user-data-dir=${userData}`,'--enable-logging=stderr',
  ...(process.platform==='win32'&&configuration==='fresh'?['--proxy-server=http://127.0.0.1:1']:[]),
  ...(process.platform==='darwin'?['--use-mock-keychain']:[]),
  ...(process.platform==='linux'?['--no-sandbox','--password-store=basic']:[])],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let stderr='',failure;
child.stderr.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.stdout.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.once('error',error=>{failure=error;});
try{
  const deadline=started+55000;
  while(!fs.existsSync(report)&&child.exitCode===null&&child.signalCode===null&&!failure&&Date.now()<deadline)await delay(200);
  if(failure)throw failure;
  if(!fs.existsSync(report)){
    const phases=fs.existsSync(`${report}.phases`)?fs.readFileSync(`${report}.phases`,'utf8'):'none';
    console.error(JSON.stringify({phases,resources:fs.readdirSync(stage.resources)}));
    fs.writeFileSync(path.join(directory,'stderr.log'),stderr);
    throw Error(`Native desktop produced no report (exit ${child.exitCode}, signal ${child.signalCode})`);
  }
  const result=JSON.parse(fs.readFileSync(report));
  if(!result.pastSplash||!result.renderer?.react||result.renderer.splash||result.rendererFailures?.length)throw Error('Renderer did not pass the main interface startup gate');
  if(!result.ok)throw Error(JSON.stringify(result));
  console.log(JSON.stringify(result));
  return result;
}catch(error){
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:false,configuration,error:error.message},null,2));
  throw error;
}finally{
  fs.writeFileSync(path.join(directory,'stderr.log'),stderr);
  if(child.exitCode===null){
    await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(1800)]);
    if(child.exitCode===null){
      if(process.platform==='win32'){try{execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true,timeout:2500});}catch{child.kill();}}
      else child.kill('SIGKILL');
    }
  }
}


}
const configurations=[];
for(const configuration of ['fresh','existing'])configurations.push(await verifyConfiguration(configuration));
fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({...configurations[0],configurations,ok:configurations.every(value=>value.ok)},null,2));
