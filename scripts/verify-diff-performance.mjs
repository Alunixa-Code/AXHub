import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { Rpc } from './verify-backend.mjs';

const require=createRequire(import.meta.url);
const { HubStore }=require('../desktop/store.cjs');
const root=path.resolve(import.meta.dirname,'..');
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json'),'utf8'));
const directory=fs.mkdtempSync(path.join(root,'.artifacts','diff-performance-'));
const workspace=path.join(directory,'workspace');
const home=path.join(directory,'home');
const profile=path.join(directory,'profile');
fs.mkdirSync(workspace,{recursive:true});
fs.mkdirSync(home,{recursive:true});
const mode=process.argv.includes('--baseline')?'baseline':'verify';
const cases=[
  {id:'single-large',files:1,linesPerFile:12000},
  {id:'multi-large',files:20,linesPerFile:1000},
];
const git=args=>execFileSync('git',['-C',workspace,...args],{encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024});
git(['init','--quiet']);
git(['config','core.autocrlf','false']);
git(['config','core.safecrlf','false']);
git(['config','commit.gpgsign','false']);
for(const fixture of cases) {
  for(let file=0;file<fixture.files;file++) {
    const name=`axhub-perf-${fixture.id}-${String(file).padStart(3,'0')}.ts`;
    const contents=Array.from({length:fixture.linesPerFile},(_,line)=>`export const line_${file}_${String(line).padStart(5,'0')} = { value: "old_${fixture.id}_${file}_${line}", enabled: false };`).join('\n')+'\n';
    fs.writeFileSync(path.join(workspace,name),contents);
  }
}
git(['add','--all']);
git(['-c','user.name=AXHub Verifier','-c','user.email=verification@axhub.invalid','commit','--quiet','-m','Fixture baseline']);
for(const fixture of cases) {
  const files=[];
  for(let file=0;file<fixture.files;file++) {
    const name=`axhub-perf-${fixture.id}-${String(file).padStart(3,'0')}.ts`;
    const contents=Array.from({length:fixture.linesPerFile},(_,line)=>`export const line_${file}_${String(line).padStart(5,'0')} = { value: "new_${fixture.id}_${file}_${line}", enabled: true };`).join('\n')+'\n';
    fs.writeFileSync(path.join(workspace,name),contents);
    files.push(name);
  }
  const diff=git(['diff','--no-ext-diff','--no-color','--unified=3','--',...files]);
  fixture.diffFile=path.join(directory,`${fixture.id}.diff`);
  fs.writeFileSync(fixture.diffFile,diff);
  fixture.workspace=workspace;
  fixture.changedLines=fixture.files*fixture.linesPerFile*2;
  fixture.sha256=createHash('sha256').update(diff).digest('hex');
  fixture.firstFile=files[0];
  fixture.markers=files.map((name,index)=>({name,prefix:`new_${fixture.id}_${index}_`}));
  fixture.lastMarker=`new_${fixture.id}_${fixture.files-1}_${fixture.linesPerFile-1}`;
}
const store=new HubStore(home,{isEncryptionAvailable:()=>false});
store.saveProvider({id:'fixture',name:'Local non-network performance fixture',base_url:'http://127.0.0.1:1/v1',protocol:'responses'});
store.saveModel({id:'benchmark',name:'Diff benchmark',provider_id:'fixture',model:'fixture-model',kernel:'codex'});
const backend=path.join(stage.resources,'bin',process.platform==='win32'?'codex.exe':'codex');
const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1'};
for(const key of ['AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN','OPENAI_API_KEY','CODEX_API_KEY'])delete env[key];
const rpc=new Rpc(backend,env,workspace,path.join(directory,'fixture.stderr.log'));
let threadId;
try {
  await rpc.init();
  const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'benchmark',ephemeral:false,sandbox:'read-only',approvalPolicy:'never'});
  threadId=thread.id;
} finally { await rpc.stop(); }
const fixtureFile=path.join(directory,'fixtures.json');
fs.writeFileSync(fixtureFile,JSON.stringify({mode,threadId,cases,profile:process.argv.includes('--profile')},null,2)+'\n');
const reportFile=path.join(directory,'desktop.json');
const stdout=fs.createWriteStream(path.join(directory,'desktop.stdout.log'));
const stderr=fs.createWriteStream(path.join(directory,'desktop.stderr.log'));
const childEnv={...process.env,AXHUB_HOME:home,AXHUB_USER_DATA:profile,
  AXHUB_DIFF_BENCHMARK_REPORT:reportFile,AXHUB_DIFF_BENCHMARK_FIXTURES:fixtureFile};
for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','OPENAI_API_KEY','CODEX_API_KEY','AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN'])delete childEnv[key];
const child=spawn(stage.executable,['--axhub-diff-benchmark',`--user-data-dir=${profile}`],{
  cwd:stage.stage,env:childEnv,windowsHide:true,stdio:['ignore','pipe','pipe'],
});
child.stdout.pipe(stdout);
child.stderr.pipe(stderr);
let spawnError;
child.once('error',error=>{spawnError=error;});
try {
  const deadline=Date.now()+180_000;
  while(!spawnError&&child.exitCode===null&&Date.now()<deadline)await delay(200);
  if(spawnError)throw spawnError;
  assert.notEqual(child.exitCode,null,`The isolated performance probe timed out: ${directory}`);
  assert.equal(child.exitCode,0,`The native performance probe crashed: ${directory}`);
  assert(fs.existsSync(reportFile),`The native performance probe produced no report: ${directory}`);
  const report=JSON.parse(fs.readFileSync(reportFile,'utf8'));
  const evidence={...report,directory,stage:stage.stage,sourceRevision:stage.sourceRevision,
    patchedArchiveSha256:stage.patchedArchiveSha256,backendSha256:stage.backendSha256};
  fs.writeFileSync(path.join(directory,'verification.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log(JSON.stringify({ok:report.ok,error:report.error?.slice(0,350),directory,
    cases:report.cases.map(item=>({id:item.id,routeReadyMs:item.routeReadyMs,expandReadyMs:item.expandReadyMs,
      scroll:item.scroll,budgets:item.budgets,coverage:item.fileCoverage}))},null,2));
  assert(report.ok,`Large diff rendering/performance failed: ${report.error?.slice(0,350)??'budget violation'}; ${directory}`);
  for(const pid of report.backend??[])assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH',`Owned backend ${pid} survived the probe`);
  if(mode!=='baseline')fs.writeFileSync(path.join(root,'.artifacts/diff-performance-report.json'),JSON.stringify(evidence,null,2)+'\n');
} finally {
  if(child.exitCode===null)child.kill();
  child.stdout?.destroy();child.stderr?.destroy();
  stdout.end();stderr.end();
}
