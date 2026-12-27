import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {Rpc} from './verify-backend.mjs';

const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');
const {startControl}=require('../desktop/control.cjs');
const flatten=tools=>tools.flatMap(tool=>tool.type==='namespace'
  ?flatten(tool.tools??[]).map(child=>({...child,namespace:tool.name})):tool);
const command=String.raw`$files = @('first.txt','第二个 文件.txt'); foreach ($name in $files) { if (Test-Path -LiteralPath $name) { Write-Output ("文件: " + $name) } }; $quoted = 'single '' quote and "double"'; @($quoted, '中文管道') | ForEach-Object { Write-Output $_ }; Write-Output 'COMMAND_OK'`;

export async function verifySessionCommands(binary,directory){
  const home=path.join(directory,'home'),workspace=path.join(directory,'中文 命令目录');
  fs.mkdirSync(workspace,{recursive:true});
  for(const name of ['first.txt','第二个 文件.txt'])fs.writeFileSync(path.join(workspace,name),'fixture');
  const proof={sessions:[],commands:[],approvals:[],wire:[]};
  let scenario=null,releaseTarget=null,rpc,control;
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const bytes of req)raw+=bytes;
    const body=JSON.parse(raw),id=`fixture_${proof.wire.length}`;
    proof.wire.push({path:req.url,body});
    if(body.model==='fixture-target'&&scenario?.hold&&!scenario.started){
      scenario.started=true;await new Promise(resolve=>releaseTarget=resolve);
    }
    const tools=flatten([...(body.tools??[]),...(body.input??[])
      .filter(item=>item.type==='tool_search_output').flatMap(item=>item.tools??[])]);
    const reviewing=Boolean(body.text?.format?.schema?.properties?.outcome);
    let item;
    if(reviewing)item={type:'message',id,role:'assistant',content:[{type:'output_text',text:JSON.stringify({
      outcome:'allow',risk_level:'low',user_authorization:'high',rationale:'Explicit read-only fixture'})}]};
    else if(body.model==='fixture-source'&&scenario&&!scenario.issued){
      const name=scenario.tool,tool=tools.find(tool=>tool.name===name);
      if(!tool){
        assert(!scenario.searched,`Native tool discovery did not expose ${name}`);
        scenario.searched=true;
        item={type:'tool_search_call',id,call_id:id,execution:'client',arguments:{query:name,limit:8}};
      }else{
        scenario.issued=true;
        const args=name==='exec_command'?{cmd:command,workdir:workspace,login:false,tty:scenario.tty??false,
          yield_time_ms:10000,max_output_tokens:2000,
          ...(scenario.escalated?{sandbox_permissions:'require_escalated',justification:'Run the explicitly authorized read-only fixture'}:{})}
          :name==='wait_agent'?{targets:[scenario.target],timeout_ms:10000}
          :{target:scenario.target,message:'CROSS_SESSION_WAKEUP',interrupt:false};
        item={type:'function_call',id,call_id:id,name,arguments:JSON.stringify(args),
          ...(tool.namespace?{namespace:tool.namespace}:{})};
      }
    }else item={type:'message',id,role:'assistant',content:[{type:'output_text',
      text:body.model==='fixture-target'?'Target awake':'Fixture complete'}]};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const value of [{type:'response.created',response:{id}},
      {type:'response.output_item.done',item,output_index:0},
      {type:'response.completed',response:{id,status:'completed',usage:{input_tokens:6,output_tokens:4}}}])
      res.write(`data: ${JSON.stringify(value)}\n\n`);
    res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  store.data.proxy.enabled=false;
  store.saveProvider({id:'fixture',name:'Fixture',protocol:'responses',base_url:`http://127.0.0.1:${server.address().port}/v1`});
  for(const id of ['source','target'])store.saveModel({id,name:id,model:`fixture-${id}`,provider_id:'fixture',kernel:'codex'});
  const baseEnv={...process.env,CODEX_HOME:home,AXHUB_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',AXHUB_DISABLE_USAGE:'1'};
  delete baseEnv.OPENAI_API_KEY;delete baseEnv.CODEX_API_KEY;
  const startRpc=async()=>{
    rpc=new Rpc(binary,{...baseEnv,AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token},workspace,
      path.join(directory,`backend-${proof.sessions.length}.stderr.log`),message=>{
        const allowed=message.method==='item/commandExecution/requestApproval'
          &&JSON.stringify(message.params).includes('COMMAND_OK');
        proof.approvals.push({method:message.method,allowed});
        return allowed?{id:message.id,result:{decision:'accept'}}:null;
      },process.platform==='win32'?['-c','windows.sandbox="elevated"']:[]);
    await rpc.init();
  };
  const start=async(model,params={})=>(await rpc.call('thread/start',{cwd:workspace,model,ephemeral:false,
    sandbox:'danger-full-access',approvalPolicy:'never',config:{features:{multi_agent:true}},...params})).thread;
  const turn=async(thread,text,params={})=>{
    const after=rpc.events.length;
    const result=await rpc.call('turn/start',{threadId:thread.id,input:[{type:'text',text,textElements:[]}],...params});
    await rpc.wait('turn/completed',p=>p.turn.id===result.turn.id,after);
    return rpc.events.slice(after);
  };
  const collab=(events,tool)=>events.find(e=>e.method==='item/completed'
    &&e.params.item.type==='collabAgentToolCall'&&e.params.item.tool===tool)?.params.item;
  try{
    control=await startControl(store);await startRpc();
    for(const state of ['active','on-disk','resumed']){
      scenario=null;
      const target=await start('target',{sandbox:'workspace-write',approvalPolicy:'on-request'});
      await rpc.call('thread/settings/update',{threadId:target.id,effort:'high',serviceTier:'ultrafast'});
      await turn(target,'TARGET_HISTORY_SEED');
      const saved=await rpc.call('thread/resume',{threadId:target.id});
      if(state!=='active'){
        await rpc.stop();await startRpc();
        assert(!(await rpc.call('thread/loaded/list')).data.includes(target.id),'Target must truly be unloaded');
        if(state==='resumed')await rpc.call('thread/resume',{threadId:target.id});
      }
      assert.equal((await rpc.call('thread/read',{threadId:target.id,includeTurns:false})).thread.id,target.id);
      const source=await start('source');
      scenario={tool:'send_input',target:target.id,hold:state==='active'};
      if(scenario.hold){
        await rpc.call('turn/start',{threadId:target.id,input:[{type:'text',text:'HOLD_TARGET',textElements:[]}]});
        for(let i=0;i<200&&!scenario.started;i++)await delay(25);
        assert(scenario.started,'Target must be active while send_input is called');
      }
      const deliveryStart=proof.wire.length;
      const sent=await turn(source,'SEND_FIXTURE');
      const send=collab(sent,'sendInput');
      // App-server serializes the native enum as sendInput.
      const completedSend=send??collab(sent,'send_input');
      assert.equal(completedSend?.status,'completed','Cross-session send must complete');
      releaseTarget?.();releaseTarget=null;
      const deliveries=()=>proof.wire.slice(deliveryStart).filter(w=>w.body.model==='fixture-target'
        &&JSON.stringify(w.body.input).includes('CROSS_SESSION_WAKEUP'));
      const deliveryDeadline=Date.now()+10000;
      while(!deliveries().length&&Date.now()<deliveryDeadline)await delay(25);
      const delivered=deliveries();
      assert(delivered.length,`Target must execute the delivered input on its own route (${state})`);
      assert(delivered.every(w=>w.body.reasoning?.effort==='high'),`Target must retain its own effort (${state})`);
      assert(delivered.every(w=>w.body.service_tier==='ultrafast'),`Target must retain its own speed (${state})`);
      scenario={tool:'wait_agent',target:target.id};
      const waited=await turn(source,'WAIT_FIXTURE');
      const wait=collab(waited,'wait');
      assert.equal(wait?.status,'completed','Cross-session wait must find the target');
      assert(Object.hasOwn(wait.agentsStates,target.id),'Wait must report the addressed target');
      assert(!/not.?found/i.test(JSON.stringify(wait.agentsStates)));
      const restored=await rpc.call('thread/resume',{threadId:target.id});
      for(const field of ['model','modelProvider','reasoningEffort','serviceTier','approvalPolicy',
        'approvalsReviewer','sandbox','cwd','runtimeWorkspaceRoots'])
        assert.deepEqual(restored[field],saved[field],`Target settings changed: ${field} (${state})`);
      proof.sessions.push({state,target:target.id,send:completedSend,wait,effort:'high'});
    }
    scenario=null;
    const missingSource=await start('source');
    const missingStart=proof.wire.length;
    scenario={tool:'send_input',target:'11111111-1111-4111-8111-111111111111'};
    await turn(missingSource,'MISSING_TARGET_FIXTURE');
    const missing=proof.wire.slice(missingStart).flatMap(w=>w.body.input??[])
      .find(i=>i.type==='function_call_output'&&String(i.output).includes('not found'));
    assert(missing,'A missing target must fail explicitly rather than create a new conversation');
    if(process.platform==='win32')for(const [mode,escalated] of [
      ['full',false],['request',false],['guardian',false],['request',true],['guardian',true],
    ]){
      scenario=null;
      const source=await start('source',mode==='full'?{}:{sandbox:'workspace-write',approvalPolicy:'on-request',
        approvalsReviewer:mode==='guardian'?'auto_review':'user',config:{features:{guardian_approval:true}}});
      scenario={tool:'exec_command',escalated,tty:mode==='guardian'&&!escalated};
      const approvalStart=proof.approvals.length,wireStart=proof.wire.length;
      const events=await turn(source,`POWERSHELL_FIXTURE ${mode}`);
      const execution=events.find(e=>e.method==='item/completed'&&e.params.item.type==='commandExecution')?.params.item;
      assert(execution,`Missing command result (${mode})`);
      assert.equal(execution.exitCode,0,execution.aggregatedOutput);
      for(const text of ['COMMAND_OK','中文管道','第二个 文件.txt',`single ' quote and "double"`])
        assert(execution.aggregatedOutput.includes(text),`Missing exact output ${text} (${mode})`);
      if(escalated&&mode==='request')
        assert(proof.approvals.slice(approvalStart).some(a=>a.allowed),'Request mode must use the user approval RPC');
      if(escalated&&mode==='guardian')
        assert(proof.wire.slice(wireStart).some(w=>w.body.text?.format?.schema?.properties?.outcome),
          'Guardian mode must execute its auto-review request');
      proof.commands.push({mode,escalated,execution});
    }
    return proof;
  }catch(error){
    proof.failure=error.stack;
    fs.writeFileSync(path.join(directory,'failure-proof.json'),JSON.stringify(proof,null,2));
    throw error;
  }finally{
    releaseTarget?.();await rpc?.stop().catch(()=>{});await control?.close().catch(()=>{});
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}
