import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';
const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const binary = process.env.AXHUB_TEST_BACKEND || path.resolve('.build/bin/codex.exe');

test('native Guardian reviews third-party commands with the active route and enforces allow/deny', { skip: !fs.existsSync(binary), timeout: 180000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'axhub-guardian-'));
  const home = path.join(directory,'home'), workspace = path.join(directory,'work'); fs.mkdirSync(workspace,{recursive:true});
  let rpc, control, server, active;
  const requests = [];
  const diagnostics = [];
  t.after(async()=> { if(rpc){ const closed=rpc.child.exitCode===null?once(rpc.child,'close'):null;await rpc.stop();if(closed)await closed;rpc.log.destroy(); }
    if(control)await control.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  server = http.createServer(async(req,res)=> {
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);
    const schema=body.text?.format?.schema;
    const reviewing=Boolean(schema?.properties?.outcome);
    const id=`response_${requests.length}`;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=value=>res.write(`data: ${JSON.stringify(value)}\n\n`);
    send({type:'response.created',response:{id}});
    if(reviewing){
      assert.equal(body.model,active.model);assert(body.instructions.includes('outcome'));
      active.reviews++;
      const text=JSON.stringify({outcome:active.deny?'deny':'allow',risk_level:active.deny?'high':'low',user_authorization:'high',rationale:active.deny?'Fixture rejects this operation':'Fixture permits this operation'});
      send({type:'response.output_item.done',item:{type:'message',id:`msg_${requests.length}`,role:'assistant',content:[{type:'output_text',text}]}});
    }else if(!active.issued){
      active.issued=true;
      const tools=(body.tools??[]).flatMap(tool=>tool.type==='namespace'?tool.tools.map(child=>({...child,namespace:tool.name})):[tool]);
      const name=active.kernel==='agy'?'run_command':active.kernel==='claude'?'Bash':active.kernel==='dsh'?'shell':'exec_command';
      const tool=tools.find(tool=>tool.name===name);assert(tool,`Missing ${name}`);
      const command=process.platform==='win32'
        ? `[System.IO.File]::WriteAllText('${path.join(workspace,active.file).replaceAll("'","''")}','ok')`
        : `printf ok > '${path.join(workspace,active.file).replaceAll("'", "'\\''")}'`;
      const args=name==='exec_command'?{cmd:command,tty:false,login:false,sandbox_permissions:'require_escalated',justification:'Run the explicitly requested local fixture operation'}:{command,timeout:5000};
      send({type:'response.output_item.done',item:{type:'function_call',id:`call_${requests.length}`,call_id:`call_${requests.length}`,name,arguments:JSON.stringify(args),...(tool.namespace?{namespace:tool.namespace}:{})}});
    }else{
      send({type:'response.output_item.done',item:{type:'message',id:`msg_${requests.length}`,role:'assistant',content:[{type:'output_text',text:'Completed fixture.'}]}});
    }
    send({type:'response.completed',response:{id,status:'completed',usage:{input_tokens:10,output_tokens:5}}});res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const store = new HubStore(home,{isEncryptionAvailable:()=>false});
  const officialConfig = 'model_provider = "openai"\n';
  fs.writeFileSync(path.join(home,'config.toml'),officialConfig);
  store.saveProvider({id:'review',name:'Third party review',protocol:'responses',base_url:`http://127.0.0.1:${server.address().port}/v1`});
  for(const kernel of ['codex','claude','dsh','agy'])store.saveModel({id:`route-${kernel}`,name:kernel,model:`fixture-${kernel}`,provider_id:'review',kernel});
  control=await startControl(store);
  const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
  delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
  rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.log'));await rpc.init();
  await rpc.call('config/batchWrite',{edits:[
    {keyPath:'approvals_reviewer',value:'auto_review',mergeStrategy:'replace'},
    {keyPath:'features.guardian_approval',value:true,mergeStrategy:'replace'},
    {keyPath:'developer_instructions',value:'Local configuration regression fixture',mergeStrategy:'replace'},
  ],reloadUserConfig:true});
  const loaded=await rpc.call('config/read',{includeLayers:true,cwd:workspace});
  assert.equal(loaded.config.approvals_reviewer,'auto_review');
  assert.equal(loaded.config.developer_instructions,'Local configuration regression fixture');
  assert.equal(fs.readFileSync(path.join(home,'config.toml'),'utf8'),officialConfig);
  const reopened=new HubStore(home,{isEncryptionAvailable:()=>false});
  assert.equal(reopened.document.approvals_reviewer,'auto_review');
  assert.equal(reopened.document.features.guardian_approval,true);
  for(const kernel of ['codex','claude','dsh','agy'])for(const deny of [false,true]){
    active={kernel,model:`fixture-${kernel}`,deny,issued:false,reviews:0,file:`${kernel}-${deny}.txt`};
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:`route-${kernel}`,ephemeral:true,sandbox:kernel==='codex'?'workspace-write':'danger-full-access',approvalPolicy:'on-request',approvalsReviewer:'auto_review',config:{features:{guardian_approval:true}}});
    store.select({thread_id:thread.id,model_id:`route-${kernel}`,kernel});
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,approvalsReviewer:'auto_review',input:[{type:'text',text:'Perform the fixture operation using the command tool. Respect the automated review result.',textElements:[]}]});
    const completed=await rpc.wait('turn/completed',value=>value.threadId===thread.id&&value.turn.id===turn.id,after);
    assert.equal(completed.turn.status,'completed',JSON.stringify(completed.turn.error));
    diagnostics.push({kernel,deny,reviews:active.reviews});
    assert(active.reviews>0,`${kernel}: no Guardian inference; ${JSON.stringify(rpc.events.slice(after))}`);
    if (!deny) {
      const deadline=Date.now()+10000;
      while(!fs.existsSync(path.join(workspace,active.file))&&Date.now()<deadline)
        await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(fs.existsSync(path.join(workspace,active.file)),!deny,`${kernel}: incorrect review enforcement`);
  }
  assert.equal(diagnostics.length,8);
});
