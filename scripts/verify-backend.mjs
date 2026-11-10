import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require=createRequire(import.meta.url);
const { HubStore }=require('../desktop/store.cjs');
const { startControl }=require('../desktop/control.cjs');
const marker='AXHub fixture memory';
const cases=[
  {id:'responses',protocol:'responses',kernel:'codex',endpoint:'/v1/responses'},
  {id:'chat',protocol:'chat_completions',kernel:'dsh',endpoint:'/v1/chat/completions'},
  {id:'messages',protocol:'anthropic_messages',kernel:'claude',endpoint:'/v1/messages'},
  {id:'gemini',protocol:'gemini_native',kernel:'dsh',endpoint:'/v1/models/mock-gemini:streamGenerateContent?alt=sse'},
];

function fixtureStream(kind,text,ordinal) {
  const event=(type,fields)=>({type,...fields});
  if(kind==='responses') {
    const item={type:'message',id:`msg_${ordinal}`,role:'assistant',content:[{type:'output_text',text}]};
    return [
      event('response.created',{response:{id:`resp_${ordinal}`}}),
      event('response.output_item.added',{item:{...item,content:[]},output_index:0}),
      event('response.output_text.delta',{delta:text,item_id:item.id,output_index:0,content_index:0}),
      event('response.output_item.done',{item,output_index:0}),
      event('response.completed',{response:{id:`resp_${ordinal}`,status:'completed',usage:{input_tokens:3,output_tokens:2,total_tokens:5}}}),
    ];
  }
  if(kind==='chat')return [{id:`chatcmpl_${ordinal}`,choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:'stop'}]},'[DONE]'];
  if(kind==='messages')return [
    event('message_start',{message:{id:`msg_${ordinal}`,usage:{input_tokens:3,output_tokens:0}}}),
    event('content_block_start',{index:0,content_block:{type:'text',text:''}}),
    event('content_block_delta',{index:0,delta:{type:'text_delta',text}}),
    event('content_block_stop',{index:0}),
    event('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:2}}),
    event('message_stop',{}),
  ];
  return [{responseId:`r_${ordinal}`,candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:2}}];
}

class Rpc {
  constructor(binary,env,workspace,stderrFile) {
    this.child=spawn(binary,['app-server','--listen','stdio://'],{cwd:workspace,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.seq=0;
    this.pending=new Map();
    this.events=[];
    this.log=fs.createWriteStream(stderrFile);
    this.child.stderr.pipe(this.log);
    this.child.stdin.on('error',()=>{});
    const lines=createInterface({input:this.child.stdout});
    lines.on('line',line=>{
      let msg;
      try{msg=JSON.parse(line);}catch{return;}
      if(msg.method) {
        this.events.push(msg);
        // Do not answer approval prompts with an approval during verification.
        if(msg.id!==undefined)this.send({id:msg.id,error:{code:-32601,message:'Verifier does not execute unplanned requests'}});
      } else {
        const task=this.pending.get(msg.id);
        if(task) {
          this.pending.delete(msg.id);clearTimeout(task.timer);
          if(msg.error)task.reject(new Error(`${task.method}: ${msg.error.message}`));else task.resolve(msg.result);
        }
      }
    });
    this.child.once('exit',(code,signal)=>this.fail(new Error(`Backend exited (${code ?? signal}); see ${stderrFile}`)));
    this.child.once('error',error=>this.fail(error));
  }
  fail(error){this.error=error;for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(error);}this.pending.clear();}
  send(msg){this.child.stdin.write(`${JSON.stringify(msg)}\n`);}
  async call(method,params={}){
    if(this.error)throw this.error;
    const id=++this.seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`${method} timed out`));},22_000);
      this.pending.set(id,{method,timer,resolve,reject});
      this.send({id,method,params});
    });
  }
  async wait(method,predicate) {
    const stop=Date.now()+25_000;
    while(Date.now()<stop) {
      const value=this.events.find(event=>event.method===method&&predicate(event.params));
      if(value)return value.params;
      if(this.error)throw this.error;
      await delay(75);
    }
    throw new Error(`${method} not observed; recent methods: ${this.events.slice(-12).map(e=>e.method).join(', ')}`);
  }
  async init(){
    const result=await this.call('initialize',{clientInfo:{name:'axhub_verifier',title:'AXHub Verifier',version:'0.1.0'},capabilities:{experimentalApi:true}});
    this.send({method:'initialized'});
    return result;
  }
  async stop(){
    if(this.child.exitCode!==null)return;
    const exited=new Promise(resolve=>this.child.once('exit',resolve));
    this.child.stdin.end();
    await Promise.race([exited,delay(2500)]);
    if(this.child.exitCode===null)this.child.kill();
  }
}

export async function verifyBackend(binary,directory) {
  const workspace=path.join(directory,'workspace');
  const home=path.join(directory,'home');
  fs.mkdirSync(workspace,{recursive:true});
  const sentinel=path.join(home,'config.toml');
  fs.mkdirSync(home,{recursive:true});
  fs.writeFileSync(sentinel,'# untouched official configuration fixture\n');
  const log=[];
  const server=http.createServer(async(req,res)=>{
    const scenario=cases.find(c=>c.endpoint===req.url);
    if(req.method!=='POST'||!scenario){res.writeHead(404).end();return;}
    try {
      let content='';
      for await(const chunk of req) content+=chunk.toString();
      const body=JSON.parse(content);
      log.push({id:scenario.id,url:req.url,body});
      const responseText=`AXHub ${scenario.id} fixture`;
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      for(const event of fixtureStream(scenario.id,responseText,log.length))res.write(`data: ${typeof event==='string'?event:JSON.stringify(event)}\n\n`);
      res.end();
    } catch {res.writeHead(500).end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let rpc,control;
  const result={ok:false,protocols:[],persistence:false,isolatedConfig:false};
  try {
    const base=`http://127.0.0.1:${server.address().port}/v1`;
    const store=new HubStore(home,{ isEncryptionAvailable:()=>false });
    for(const scenario of cases) {
      store.saveProvider({id:`p-${scenario.id}`,name:scenario.id,base_url:base,protocol:scenario.protocol});
      store.saveModel({id:scenario.id,name:`Mock ${scenario.id}`,provider_id:`p-${scenario.id}`,model:`mock-${scenario.id}`,kernel:scenario.kernel});
    }
    control=await startControl(store);
    const env={...process.env,CODEX_HOME:home,AXHUB_MODE:'1',AXHUB_CONFIG:store.file,AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
    delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
    rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.stderr.log'));
    const init=await rpc.init();
    assert.equal(path.normalize(init.codexHome).toLowerCase(),path.normalize(home).toLowerCase());
    const account=await rpc.call('account/read',{refreshToken:false});
    assert.equal(account.requiresOpenaiAuth,false);
    result.accountFree=true;
    const list=await rpc.call('model/list',{});
    for(const scenario of cases)assert(list.data.some(model=>model.model===scenario.id),`Missing model ${scenario.id}`);
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'responses',ephemeral:false});
    assert(thread?.id);
    for(const [index,scenario] of cases.entries()) {
      store.select({thread_id:thread.id,model_id:scenario.id,kernel:scenario.kernel});
      const {turn}=await rpc.call('turn/start',{threadId:thread.id,input:[{type:'text',text:index===0?marker:`Switch fixture to ${scenario.id}.`,textElements:[]}]});
      const completed=await rpc.wait('turn/completed',params=>params.threadId===thread.id&&params.turn?.id===turn.id);
      assert.equal(completed.turn.status,'completed',`${scenario.id}: ${JSON.stringify(completed.turn.error)}`);
      const request=log.find(entry=>entry.id===scenario.id);
      assert(request,`No native request to ${scenario.endpoint}`);
      assert(JSON.stringify(request.body).includes(marker),`Transcript not carried into ${scenario.id}`);
      assert(rpc.events.some(e=>e.method==='item/agentMessage/delta'&&e.params?.turnId===turn.id&&e.params.delta.includes(`AXHub ${scenario.id} fixture`)),`No streamed ${scenario.id} delta`);
      result.protocols.push({protocol:scenario.protocol,kernel:scenario.kernel,endpoint:request.url,continuedTranscript:true});
    }
    await rpc.stop();
    rpc=new Rpc(binary,env,workspace,path.join(directory,'resume.stderr.log'));
    await rpc.init();
    const restored=await rpc.call('thread/resume',{threadId:thread.id,cwd:workspace});
    assert.equal(restored.thread.id,thread.id);
    assert(JSON.stringify(restored.thread).includes(marker),'Resumed transcript does not contain original marker');
    result.persistence=true;
    assert.equal(fs.readFileSync(sentinel,'utf8'),'# untouched official configuration fixture\n');
    result.isolatedConfig=true;
    result.ok=true;
    fs.writeFileSync(path.join(directory,'backend-report.json'),JSON.stringify(result,null,2)+'\n');
    return result;
  } finally {
    await rpc?.stop();
    await control?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }
}
