import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyCompaction } from './verify-compaction.mjs';

const require=createRequire(import.meta.url);
const { HubStore }=require('../desktop/store.cjs');
const { startControl }=require('../desktop/control.cjs');
const marker='AXHub fixture memory';
const cases=[
  {id:'responses',protocol:'responses',kernel:'codex',endpoint:'/v1/responses',edit:{name:'apply_patch',from:'base',to:'codex'}},
  {id:'chat',protocol:'chat_completions',kernel:'dsh',endpoint:'/v1/chat/completions',edit:{name:'search_replace',from:'codex',to:'dsh'}},
  {id:'messages',protocol:'anthropic_messages',kernel:'claude',endpoint:'/v1/messages',edit:{name:'Edit',from:'dsh',to:'claude'}},
  {id:'claude-ls',protocol:'anthropic_messages',kernel:'claude',endpoint:'/v1/messages',edit:{name:'LS',arguments:{path:'.',recursive:true},verify:'ls'}},
  {id:'notebook-read',protocol:'anthropic_messages',kernel:'claude',endpoint:'/v1/messages',edit:{name:'NotebookRead',arguments:{notebook_path:'analysis.ipynb',cell_id:'fixture-cell'},verify:'notebook-read'}},
  {id:'notebook-edit',protocol:'anthropic_messages',kernel:'claude',endpoint:'/v1/messages',edit:{name:'NotebookEdit',arguments:{notebook_path:'analysis.ipynb',edit_mode:'replace',cell_id:'fixture-cell',new_source:"print('notebook-edited')\n"},verify:'notebook-edit'}},
  {id:'gemini',protocol:'gemini_native',kernel:'dsh',endpoint:'/v1/models/mock-gemini:streamGenerateContent?alt=sse'},
];
const fixtureFile='axhub-verification.txt';
const notebookFixture='analysis.ipynb';
const fixtureApiKey=id=>`axhub-test-${id}-api-key`;
function hasFixtureAuthorization(protocol,headers,id,apiKey) {
  apiKey??=fixtureApiKey(id);
  const name=protocol==='anthropic_messages'?'x-api-key'
    :protocol==='gemini_native'?'x-goog-api-key':'authorization';
  const expected=protocol==='anthropic_messages'||protocol==='gemini_native'
    ?apiKey:`Bearer ${apiKey}`;
  return headers[name]===expected;
}

function fixtureEdit(scenario,body,ordinal) {
  const {name,from,to}=scenario.edit;
  const callId=`call_axhub_${ordinal}`;
  const event=(type,fields)=>({type,...fields});
  const args=scenario.edit.arguments??{file_path:fixtureFile,old_string:from,new_string:to};
  if(scenario.id==='responses') {
    const tools=(body.tools??[]).flatMap(tool=>tool.type==='namespace'?(tool.tools??[]).map(child=>({...child,namespace:tool.name})): [tool]);
    const patchTool=tools.find(tool=>tool.name===name);
    assert(patchTool,'Codex did not advertise apply_patch');
    const patch=`*** Begin Patch\n*** Update File: ${fixtureFile}\n@@\n-${from}\n+${to}\n*** End Patch\n`;
    const common={id:`item_${ordinal}`,call_id:callId,name,...(patchTool.namespace?{namespace:patchTool.namespace}:{})};
    const item=patchTool.type==='custom'?{...common,type:'custom_tool_call',input:patch}:{...common,type:'function_call',arguments:JSON.stringify({patch})};
    return [
      event('response.created',{response:{id:`resp_${ordinal}`}}),
      event('response.output_item.added',{item,output_index:0}),
      event('response.output_item.done',{item,output_index:0}),
      event('response.completed',{response:{id:`resp_${ordinal}`,status:'completed',usage:{input_tokens:6,output_tokens:5,total_tokens:11}}}),
    ];
  }
  if(scenario.id==='chat') {
    assert(body.tools?.some(tool=>tool.function?.name===name),'DSH did not advertise search_replace');
    return [
      {id:`chatcmpl_${ordinal}`,choices:[{index:0,delta:{tool_calls:[{index:0,id:callId,type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]},
      '[DONE]',
    ];
  }
  assert(body.tools?.some(tool=>tool.name===name),`Claude-compatible kernel did not advertise ${name}`);
  return [
    event('message_start',{message:{id:`msg_${ordinal}`,usage:{input_tokens:6,output_tokens:0}}}),
    event('content_block_start',{index:0,content_block:{type:'tool_use',id:callId,name,input:{}}}),
    event('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(args)}}),
    event('content_block_stop',{index:0}),
    event('message_delta',{delta:{stop_reason:'tool_use'},usage:{output_tokens:5}}),
    event('message_stop',{}),
  ];
}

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
  if(kind==='chat'||kind==='chat_completions')return [{id:`chatcmpl_${ordinal}`,choices:[{index:0,delta:{role:'assistant',reasoning_content:'AXHub fixture thought',content:text},finish_reason:'stop'}]},'[DONE]'];
  if(kind==='messages'||kind==='anthropic_messages')return [
    event('message_start',{message:{id:`msg_${ordinal}`,usage:{input_tokens:3,output_tokens:0}}}),
    event('content_block_start',{index:0,content_block:{type:'thinking',thinking:''}}),
    event('content_block_delta',{index:0,delta:{type:'thinking_delta',thinking:'AXHub fixture thought'}}),
    event('content_block_delta',{index:0,delta:{type:'signature_delta',signature:'opaque-fixture-signature'}}),
    event('content_block_stop',{index:0}),
    event('content_block_start',{index:1,content_block:{type:'text',text:''}}),
    event('content_block_delta',{index:1,delta:{type:'text_delta',text}}),
    event('content_block_stop',{index:1}),
    event('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:2}}),
    event('message_stop',{}),
  ];
  return [{responseId:`r_${ordinal}`,candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:2}}];
}

export class Rpc {
  constructor(binary,env,workspace,stderrFile,approvalResponder=null,startupOverrides=[]) {
    // These local fixtures must not start the curated marketplace's git sync.
    this.child=spawn(binary,['app-server','--listen','stdio://','-c','features.plugins=false',...startupOverrides],{cwd:workspace,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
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
        // Refuse requests unless an isolated fixture supplies an explicit responder.
        if(msg.id!==undefined)this.send(approvalResponder?.(msg)??{id:msg.id,error:{code:-32601,message:'Verifier does not execute unplanned requests'}});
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
  async wait(method,predicate,after=0) {
    const stop=Date.now()+25_000;
    while(Date.now()<stop) {
      const value=this.events.slice(after).find(event=>event.method===method&&predicate(event.params));
      if(value)return value.params;
      if(this.error)throw this.error;
      await delay(75);
    }
    throw new Error(`${method} not observed; recent methods: ${this.events.slice(-12).map(e=>e.method).join(', ')}`);
  }
  async init(){
    const result=await this.call('initialize',{clientInfo:{name:'axhub_verifier',title:'AXHub Verifier',version:require('../package.json').version},capabilities:{experimentalApi:true}});
    this.send({method:'initialized'});
    return result;
  }
  async stop(){
    if(this.child.exitCode===null&&this.child.signalCode===null&&this.child.pid){
      const exited=new Promise(resolve=>this.child.once('exit',resolve));
      this.child.stdin.end();
      const timer=setTimeout(()=>this.child.kill(),2500);
      try { await exited; } finally { clearTimeout(timer); }
    }
    // A plugin sync subprocess may inherit the pipe handles on Windows. Once
    // app-server has exited, drain queued writes without waiting on its children.
    this.child.stdout.destroy();
    this.child.stderr.unpipe(this.log);
    this.child.stderr.destroy();
    if(!this.log.closed){
      const closed=new Promise(resolve=>this.log.once('close',resolve));
      this.log.end();
      await closed;
    }
  }
}

export async function verifyBackend(binary,directory,officialBinary=null) {
  const workspace=path.join(directory,'workspace');
  const home=path.join(directory,'home');
  fs.mkdirSync(workspace,{recursive:true});
  const file=path.join(workspace,fixtureFile);
  fs.writeFileSync(file,'base\n');
  const notebookPath=path.join(workspace,notebookFixture);
  fs.writeFileSync(path.join(workspace,'notebook-listing-sentinel.txt'),'visible in LS fixture\n');
  fs.writeFileSync(notebookPath,JSON.stringify({
    cells:[{
      cell_type:'code',execution_count:3,id:'fixture-cell',metadata:{fixture:'retain'},
      outputs:[{output_type:'stream',name:'stdout',text:['stale\n']}],
      source:["print('notebook-before')\n"],
    }],
    metadata:{kernelspec:{name:'python3'}},nbformat:4,nbformat_minor:5,
  },null,2)+'\n');
  const sentinel=path.join(home,'config.toml');
  const officialInstructions=path.join(home,'AGENTS.md');
  const officialConfig='model = "official-config-must-not-be-used"\n';
  const officialInstructionMarker='AXHUB_OFFICIAL_GLOBAL_INSTRUCTIONS_SENTINEL';
  const providerKeys=new Map();
  fs.mkdirSync(home,{recursive:true});
  fs.writeFileSync(sentinel,officialConfig);
  fs.writeFileSync(officialInstructions,officialInstructionMarker);
  const log=[];
  const server=http.createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(404).end();return;}
    let scenario;
    try {
      let content='';
      for await(const chunk of req) content+=chunk.toString();
      const body=JSON.parse(content);
      const requestPath=new URL(req.url,'http://localhost').pathname;
      scenario=cases.find(c=>new URL(c.endpoint,'http://localhost').pathname===requestPath
        &&(c.protocol==='gemini_native'||body.model===`mock-${c.id}`));
      if(!scenario){res.writeHead(404).end();return;}
      const first=!log.some(entry=>entry.id===scenario.id);
      const authorized=hasFixtureAuthorization(scenario.protocol,req.headers,scenario.id,providerKeys.get(scenario.id));
      log.push({id:scenario.id,url:req.url,body,authorized});
      if(!authorized){res.writeHead(401,{'Content-Type':'application/json'}).end('{"error":{"message":"Missing API key"}}');return;}
      const responseText=`AXHub ${scenario.id} fixture`;
      const events=first&&scenario.edit?fixtureEdit(scenario,body,log.length):fixtureStream(scenario.protocol,responseText,log.length);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      for(const event of events)res.write(`data: ${typeof event==='string'?event:JSON.stringify(event)}\n\n`);
      res.end();
    } catch(error) {log.push({id:scenario.id,error:error.message});res.writeHead(500).end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let rpc,control;
  const result={ok:false,protocols:[],persistence:false,isolatedConfig:false,
    authorizationHeaders:[],claudeLocalTools:{ls:false,notebookRead:false,notebookEdit:false}};
  try {
    const base=`http://127.0.0.1:${server.address().port}/v1`;
    const store=new HubStore(home,{ isEncryptionAvailable:()=>false });
    store.data.proxy.enabled=true;
    store.data.proxy.port=server.address().port;
    store.gatewayProcessConfig();
    const gatewayClientKey=store.keys['proxy-client'];
    store.gatewayReady=true;
    for(const scenario of cases)providerKeys.set(scenario.id,gatewayClientKey);
    for(const scenario of cases) {
      store.saveProvider({id:`p-${scenario.id}`,name:scenario.id,base_url:base,protocol:scenario.protocol});
      store.saveModel({id:scenario.id,name:`Mock ${scenario.id}`,provider_id:`p-${scenario.id}`,model:`mock-${scenario.id}`,kernel:scenario.kernel});
    }
    store.gatewayProcessConfig();
    store.gatewayReady=true;
    control=await startControl(store);
    const env={...process.env,CODEX_HOME:home,AXHUB_MODE:'1',AXHUB_CONFIG:store.file,AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
    for(const provider of store.data.providers)env[provider.key_env]=store.providerKey(provider);
    delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
    rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.stderr.log'));
    const init=await rpc.init();
    assert.equal(fs.realpathSync.native(init.codexHome).toLowerCase(),fs.realpathSync.native(home).toLowerCase());
    const account=await rpc.call('account/read',{refreshToken:false});
    assert.equal(account.requiresOpenaiAuth,false);
    result.accountFree=true;
    const environmentProbe=process.platform==='win32'
      ? ['powershell.exe','-NoProfile','-NonInteractive','-Command',`if ($env:AXHUB_CONTROL_URL -or $env:AXHUB_CONTROL_TOKEN -or (Get-ChildItem Env: | Where-Object Name -like 'AXHUB_PROVIDER_KEY_*')) { Write-Output 'unexpected-control'; exit 1 }; Write-Output 'isolated-control'`]
      : ['/bin/sh','-c','if [ -n "${AXHUB_CONTROL_URL:-}${AXHUB_CONTROL_TOKEN:-}" ] || env | grep -q "^AXHUB_PROVIDER_KEY_"; then printf unexpected-control; exit 1; fi; printf isolated-control'];
    const execution=await rpc.call('command/exec',{command:environmentProbe,cwd:workspace,timeoutMs:10000,sandboxPolicy:{type:'dangerFullAccess'}});
    assert.equal(execution.exitCode,0,'A child command inherited the AXHub control capability');
    assert.equal(execution.stdout.trim(),'isolated-control');
    result.controlCapabilityIsolated=true;
    const list=await rpc.call('model/list',{});
    for(const scenario of cases)assert(list.data.some(model=>model.model===scenario.id),`Missing model ${scenario.id}`);
    // This disposable fixture authorizes edits only to the file created above.
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'responses',ephemeral:false,sandbox:'danger-full-access',approvalPolicy:'never'});
    assert(thread?.id);
    result.threadId=thread.id;
    for(const [index,scenario] of cases.entries()) {
      store.select({thread_id:thread.id,model_id:scenario.id,kernel:scenario.kernel});
      const {turn}=await rpc.call('turn/start',{threadId:thread.id,model:'responses',input:[{type:'text',text:index===0?marker:`Switch fixture to ${scenario.id}.`,textElements:[]}]});
      const completed=await rpc.wait('turn/completed',params=>params.threadId===thread.id&&params.turn?.id===turn.id);
      const fixtureFailure=log.find(entry=>entry.error);
      assert(!fixtureFailure,fixtureFailure?.error);
      assert.equal(completed.turn.status,'completed',`${scenario.id}: ${JSON.stringify(completed.turn.error)}`);
      const request=log.find(entry=>entry.id===scenario.id);
      assert(request,`No native request to ${scenario.endpoint}`);
      assert.equal(request.authorized,true,`${scenario.endpoint} did not carry its provider credential`);
      result.authorizationHeaders.push({
        protocol:scenario.protocol,
        header:scenario.protocol==='anthropic_messages'?'x-api-key'
          :scenario.protocol==='gemini_native'?'x-goog-api-key':'authorization',
        valid:true,
      });
      assert(JSON.stringify(request.body).includes(marker),`Transcript not carried into ${scenario.id}`);
      assert(!JSON.stringify(request.body).includes(officialInstructionMarker),'Official global instructions leaked into the AXHub request');
      assert(rpc.events.some(e=>e.method==='item/agentMessage/delta'&&e.params?.turnId===turn.id&&e.params.delta.includes(`AXHub ${scenario.id} fixture`)),`No streamed ${scenario.id} delta`);
      if(scenario.edit) {
        if(scenario.edit.verify==='ls') {
          const toolResult=log.filter(entry=>entry.id===scenario.id).map(entry=>JSON.stringify(entry.body)).join('\n');
          assert(toolResult.includes(fixtureFile),'Claude LS output did not contain workspace text file');
          assert(toolResult.includes(notebookFixture),'Claude LS output did not contain notebook');
          assert(toolResult.includes('notebook-listing-sentinel.txt'),'Claude LS output did not contain the listing sentinel');
          result.claudeLocalTools.ls=true;
        } else if(scenario.edit.verify==='notebook-read') {
          const toolResult=log.filter(entry=>entry.id===scenario.id).map(entry=>JSON.stringify(entry.body)).join('\n');
          assert(toolResult.includes('notebook-before'),'NotebookRead did not return selected cell source');
          assert(!toolResult.includes('stale output'),'NotebookRead exposed saved execution output');
          result.claudeLocalTools.notebookRead=true;
        } else if(scenario.edit.verify==='notebook-edit') {
          const notebook=JSON.parse(fs.readFileSync(notebookPath,'utf8'));
          assert.equal(notebook.cells[0].source.join(''),"print('notebook-edited')\n");
          assert.deepEqual(notebook.cells[0].outputs,[]);
          assert.equal(notebook.cells[0].execution_count,null);
          assert.equal(notebook.cells[0].metadata.fixture,'retain');
          result.claudeLocalTools.notebookEdit=true;
        } else {
          assert.equal(fs.readFileSync(file,'utf8').trim(),scenario.edit.to,`Edit from ${scenario.kernel} did not reach the file`);
        }
        assert(log.filter(entry=>entry.id===scenario.id).some(entry=>/function_call_output|custom_tool_call_output|tool_result|"role":"tool"/.test(JSON.stringify(entry.body))),`No native tool output sent for ${scenario.id}`);
      }
      result.protocols.push({protocol:scenario.protocol,kernel:scenario.kernel,endpoint:request.url,continuedTranscript:true,...(scenario.edit?{edit:scenario.edit.name,...(scenario.edit.verify?{toolVerified:scenario.edit.verify}:{})}:{})});
    }
    store.select({thread_id:thread.id,model_id:'responses'});
    const {turn:roundtripTurn}=await rpc.call('turn/start',{threadId:thread.id,input:[{type:'text',text:'Return to Responses after the other native protocols.',textElements:[]}]});
    const roundtripCompleted=await rpc.wait('turn/completed',params=>params.threadId===thread.id&&params.turn?.id===roundtripTurn.id);
    assert.equal(roundtripCompleted.turn.status,'completed');
    const roundtrip=log.at(-1);
    assert.equal(roundtrip?.id,'responses');
    assert(!JSON.stringify(roundtrip.body).includes('axhub-native:'),'Responses received foreign signature metadata as OpenAI ciphertext');
    assert(JSON.stringify(roundtrip.body).includes(marker),'The roundtrip lost its conversation context');
    result.crossProtocolRoundtrip=true;
    store.select({thread_id:thread.id,model_id:null});
    const {turn:unboundTurn}=await rpc.call('turn/start',{threadId:thread.id,model:'chat',input:[{type:'text',text:'Continue with the host model after clearing the AXHub binding.',textElements:[]}]});
    const unboundCompleted=await rpc.wait('turn/completed',params=>params.threadId===thread.id&&params.turn?.id===unboundTurn.id);
    assert.equal(unboundCompleted.turn.status,'completed');
    assert.equal(log.at(-1)?.id,'chat','Clearing the saved binding did not restore live host model selection');
    assert.equal(store.data.default_model,'responses','A conversation switch changed the global model default');
    result.bindingPrecedence=true;
    await rpc.stop();
    rpc=new Rpc(binary,env,workspace,path.join(directory,'resume.stderr.log'));
    await rpc.init();
    const restored=await rpc.call('thread/resume',{threadId:thread.id,cwd:workspace});
    assert.equal(restored.thread.id,thread.id);
    assert(JSON.stringify(restored.thread).includes(marker),'Resumed transcript does not contain original marker');
    result.persistence=true;
    assert.equal(fs.readFileSync(sentinel,'utf8'),officialConfig);
    assert.equal(fs.readFileSync(officialInstructions,'utf8'),officialInstructionMarker);
    result.isolatedConfig=true;
    result.isolatedInstructions=true;
    if(officialBinary) {
      await rpc.stop();
      const officialEnv={...env};
      for(const key of ['AXHUB_MODE','AXHUB_CONFIG','AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN'])delete officialEnv[key];
      rpc=new Rpc(officialBinary,officialEnv,workspace,path.join(directory,'official-read.stderr.log'));
      await rpc.init();
      const original=await rpc.call('thread/read',{threadId:thread.id,includeTurns:true});
      assert.equal(original.thread.id,thread.id);
      assert(JSON.stringify(original.thread).includes(marker),'Official app-server could not read the AXHub transcript');
      result.officialReadBack=true;
    }
    await rpc.stop();
    result.compaction=await verifyCompaction(binary,path.join(directory,'compaction'),Rpc,officialBinary);
    result.ok=true;
    fs.writeFileSync(path.join(directory,'backend-report.json'),JSON.stringify(result,null,2)+'\n');
    return result;
  } finally {
    await rpc?.stop();
    await control?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }
}

export async function startDesktopProvider(home) {
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    try {
      let content='';
      for await(const chunk of req)content+=chunk.toString();
      const body=JSON.parse(content);
      const scenario=cases.find(entry=>entry.endpoint===req.url);
      if(req.method!=='POST'||!scenario){res.writeHead(404).end();return;}
      const authorized=hasFixtureAuthorization(scenario.protocol,req.headers,scenario.id);
      requests.push({protocol:scenario.protocol,body,authorized});
      if(!authorized){res.writeHead(401,{'Content-Type':'application/json'}).end('{"error":{"message":"Missing API key"}}');return;}
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      for(const event of fixtureStream(scenario.id,'AXHub desktop streaming verified',requests.length)){
        res.write(`data: ${typeof event==='string'?event:JSON.stringify(event)}\n\n`);
      }
      res.end();
    } catch { res.writeHead(500).end(); }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  for(const provider of store.data.providers)store.saveProvider({
    ...provider,base_url:`http://127.0.0.1:${server.address().port}/v1`,api_key:fixtureApiKey(provider.id),
  });
  // Only this disposable fixture opts in to unrestricted local file execution.
  store.document.sandbox_mode='danger-full-access';
  store.document.approval_policy='never';
  // save() re-reads the existing document, so write the fixture permissions first.
  const config=fs.readFileSync(store.file,'utf8')
    .replace(/^sandbox_mode\s*=.*$/m,'sandbox_mode = "danger-full-access"')
    .replace(/^approval_policy\s*=.*$/m,'approval_policy = "never"');
  fs.writeFileSync(store.file,config);
  store.save();
  return {requests,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
