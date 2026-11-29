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
  app.on('console',message=>console.log('Electron:',message.text()));
  const modules=await app.evaluate(({app})=>{
    const {createRequire}=process.getBuiltinModule('module');
    const nativeRequire=createRequire(app.getAppPath()+'/package.json');
    const Database=nativeRequire('better-sqlite3'), db=new Database(':memory:');
    const value=db.prepare('select 42 as value').get().value; db.close();
    const pty=nativeRequire('node-pty');
    if(value!==42||typeof pty.spawn!=='function')throw Error('Native addon verification failed');
    return {name:app.getName(),electron:process.versions.electron,arch:process.arch,sqlite:value,pty:true};
  });
  console.log(JSON.stringify({nativeModules:modules}));
  const startup=await app.evaluate(async ({app,BrowserWindow,dialog})=>{
    const messages=[];
    const originalExit=app.exit.bind(app);
    app.exit=code=>{
      const fs=process.getBuiltinModule('fs'),path=process.getBuiltinModule('path');
      const files=[];
      function scan(directory,depth=0){
        if(depth>5||!fs.existsSync(directory))return;
        for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
          const file=path.join(directory,entry.name);
          if(entry.isDirectory())scan(file,depth+1);
          else if(/\.log$/.test(entry.name)&&files.length<10)files.push({file,text:fs.readFileSync(file).subarray(-16000).toString()});
        }
      }
      scan(app.getPath('logs'));scan(app.getPath('userData'));
      process.stderr.write(JSON.stringify({exit:code,stack:new Error().stack,files})+'\n');
      originalExit(code);
    };
    dialog.showErrorBox=(title,content)=>{messages.push({title,content});console.error('Startup dialog',title,content);};
    dialog.showMessageBox=async options=>{messages.push(options);console.error('Startup dialog',JSON.stringify(options));return {response:options.cancelId??0};};
    const state=await Promise.race([
      Promise.resolve(globalThis[Symbol.for('org.axhub.desktop.startup')]).then(()=> 'ready',error=>error.message),
      new Promise(resolve=>setTimeout(()=>resolve('pending'),30000))]);
    return {state,ready:app.isReady(),windows:BrowserWindow.getAllWindows().length,messages};
  });
  console.log(JSON.stringify({startup}));
  const window=await app.firstWindow({timeout:90000});
  await window.waitForFunction(()=>Boolean(document.getElementById('root')?.textContent.trim()&&window.axhubBridge),{},{timeout:90000});
  await window.screenshot({path:path.join(directory,'desktop.png')});
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:true,...modules,url:window.url()},null,2));
  console.log(JSON.stringify({ok:true,...modules}));
} catch(error) {
  if(app){
    try {
      const logs=await app.evaluate(({app})=>{
        const fs=process.getBuiltinModule('fs'),path=process.getBuiltinModule('path');
        const result={ready:app.isReady(),logs:[]};
        function read(directory,depth=0){
          if(depth>4||!fs.existsSync(directory))return;
          for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
            const file=path.join(directory,entry.name);
            if(entry.isDirectory())read(file,depth+1);
            else if(/\.log$/.test(entry.name)&&result.logs.length<8){
              const bytes=fs.readFileSync(file);result.logs.push({file,text:bytes.subarray(-16000).toString()});
            }
          }
        }
        read(app.getPath('userData'));return result;
      });
      stderr+='\n'+JSON.stringify(logs); console.error(JSON.stringify(logs));
    } catch { /* Preserve the original startup failure if the process exited. */ }
  }
  fs.writeFileSync(path.join(root,'.artifacts/unix-startup.json'),JSON.stringify({ok:false,error:error.message,stderr},null,2));
  console.error(error.message,stderr);
  throw error;
} finally {
  if(app){
    const timer=setTimeout(()=>app.process().kill('SIGKILL'),5000);
    try { await app.close(); } finally { clearTimeout(timer); }
  }
}
