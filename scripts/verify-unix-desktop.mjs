import fs from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root=path.resolve(import.meta.dirname,'..');
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const directory=fs.mkdtempSync(path.join(root,'.artifacts/unix-startup-'));
let app;
let stderr='';
try {
  app=await electron.launch({executablePath:stage.executable,args:process.platform==='linux'?['--no-sandbox']:[],
    env:{...process.env,AXHUB_HOME:path.join(directory,'home'),CODEX_HOME:path.join(directory,'home'),AXHUB_USER_DATA:path.join(directory,'userdata')},timeout:90000});
  app.process().stderr?.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
  const modules=await app.evaluate(({app})=>{
    const {createRequire}=process.getBuiltinModule('module');
    const nativeRequire=createRequire(app.getAppPath()+'/package.json');
    const Database=nativeRequire('better-sqlite3'), db=new Database(':memory:');
    const value=db.prepare('select 42 as value').get().value; db.close();
    const pty=nativeRequire('node-pty');
    if(value!==42||typeof pty.spawn!=='function')throw Error('Native addon verification failed');
    return {name:app.getName(),electron:process.versions.electron,arch:process.arch,sqlite:value,pty:true};
  });
  const window=await app.firstWindow({timeout:90000});
  await window.waitForFunction(()=>Boolean(document.getElementById('root')?.textContent.trim()&&window.axhubBridge),{},{timeout:90000});
  await window.screenshot({path:path.join(directory,'desktop.png')});
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:true,...modules,url:window.url()},null,2));
  console.log(JSON.stringify({ok:true,...modules}));
} catch(error) {
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:false,error:error.message,stderr},null,2));
  console.error(error.message,stderr);
  throw error;
} finally {
  if(app){
    const timer=setTimeout(()=>app.process().kill('SIGKILL'),5000);
    try { await app.close(); } finally { clearTimeout(timer); }
  }
}
