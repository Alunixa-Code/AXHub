import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const root=path.resolve(import.meta.dirname,'..');
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const directory=fs.mkdtempSync(path.join(root,'.artifacts/unix-startup-'));
const report=path.join(directory,'report.json');
const env={...process.env,AXHUB_HOME:path.join(directory,'home'),CODEX_HOME:path.join(directory,'home'),
  AXHUB_USER_DATA:path.join(directory,'userdata'),AXHUB_UNIX_SMOKE_REPORT:report};
for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','OPENAI_API_KEY','CODEX_API_KEY','AXHUB_CONTROL_TOKEN','AXHUB_CONTROL_URL'])delete env[key];
const child=spawn(stage.executable,['--axhub-unix-smoke',...(process.platform==='linux'?['--no-sandbox']:[])],{env,stdio:['ignore','pipe','pipe']});
let stderr='',failure;
child.stderr.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.stdout.on('data',data=>{stderr=(stderr+data.toString()).slice(-24000);});
child.once('error',error=>{failure=error;});
try{
  const deadline=Date.now()+110000;
  while(!fs.existsSync(report)&&child.exitCode===null&&!failure&&Date.now()<deadline)await delay(200);
  if(failure)throw failure;
  if(!fs.existsSync(report)){
    const diagnostics=[];
    function inspect(folder,depth=0){
      if(depth>5||!fs.existsSync(folder))return;
      for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
        const file=path.join(folder,entry.name);
        if(entry.isDirectory())inspect(file,depth+1);
        else if(/\.(?:log|ini|plist)$/.test(entry.name)&&diagnostics.length<20)diagnostics.push({file,text:fs.readFileSync(file).subarray(-16000).toString()});
      }
    }
    inspect(directory);inspect(stage.resources,0);
    console.error(JSON.stringify({diagnostics,resources:fs.readdirSync(stage.resources)}));
    throw Error(`Native desktop produced no report (exit ${child.exitCode}): ${stderr}`);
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
