import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');
const {EmbeddedGateway}=require('../desktop/services.cjs');
const root=path.resolve(import.meta.dirname,'..');
const artifacts=path.join(root,'.artifacts');

function encryptedFixture(){
  const key=randomBytes(32);
  return {
    isEncryptionAvailable:()=>true,
    getSelectedStorageBackend:()=> 'fixture-aes-gcm',
    encryptString(value){
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
    },
    decryptString(value){
      const data=Buffer.from(value);
      if(data.length<28)throw new Error('Invalid fixture credential envelope');
      const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      decipher.setAuthTag(data.subarray(12,28));
      return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
    },
  };
}

async function takeLoopbackPort(){
  const server=net.createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}

function callbackListeners(port){
  if(process.platform==='win32'){
    const script=`$ErrorActionPreference='Stop'; $rows=@(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object LocalAddress,OwningProcess -Unique); ConvertTo-Json -Compress -InputObject $rows`;
    const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true}).replace(/^\uFEFF/,'').trim();
    if(!output)return [];
    const parsed=JSON.parse(output);
    return (Array.isArray(parsed)?parsed:[parsed]).map(row=>({address:row.LocalAddress,pid:Number(row.OwningProcess)}));
  }
  const output=execFileSync('ss',['-ltnp',`sport = :${port}`],{encoding:'utf8'});
  return output.split(/\r?\n/).slice(1).filter(Boolean).map(line=>({
    address:new RegExp(`\\\\s([\\\\d.:*]+:${port})\\\\s`).exec(line)?.[1]??'',
    pid:Number(/pid=(\d+)/.exec(line)?.[1]??0),
  }));
}

async function waitFor(read,predicate,description,timeoutMs=8000){
  const deadline=Date.now()+timeoutMs;
  let value;
  while(Date.now()<deadline){
    value=read();
    if(predicate(value))return value;
    await delay(100);
  }
  throw new Error(`${description}: ${JSON.stringify(value)}`);
}

export async function verifyProxyManagement(binary,options={}){
  assert(path.isAbsolute(binary)&&fs.statSync(binary).isFile(),'Expected the staged bundled CLIProxyAPI binary');
  fs.mkdirSync(artifacts,{recursive:true});
  const directory=fs.mkdtempSync(path.join(artifacts,'verify-proxy-management-'));
  const home=path.join(directory,'home');
  const encryption=encryptedFixture();
  const store=new HubStore(home,encryption);
  store.setGatewayPort(await takeLoopbackPort());
  const callbackPorts=[1455,54545,51121];
  for(const port of callbackPorts){
    assert.equal(callbackListeners(port).length,0,`The provider OAuth callback port ${port} must be free for this isolated gateway test`);
  }
  const gateway=new EmbeddedGateway(store,path.dirname(binary));
  let child;
  let callbackEvidence;
  try{
    const started=await gateway.start();
    assert.equal(started.state,'running');
    child=gateway.child;
    const gatewayListeners=await waitFor(()=>callbackListeners(started.port),
      rows=>rows.some(row=>row.pid===child.pid),'The gateway listener was not owned by its bundled process');
    const gatewayListener=gatewayListeners.find(row=>row.pid===child.pid);
    assert.equal(gatewayListener.address,'127.0.0.1','The gateway management and request API must bind exclusively to loopback');
    const base=`http://127.0.0.1:${started.port}`;
    const endpoint=`${base}/v8/management/credentials?page=1&page_size=100`;
    const missing=await fetch(endpoint,{signal:AbortSignal.timeout(2000)});
    assert.equal(missing.status,401,'Management API must reject unauthenticated loopback callers');
    const denied=await fetch(endpoint,{headers:{Authorization:'Bearer invalid-management-key'},signal:AbortSignal.timeout(2000)});
    assert.equal(denied.status,401,'Management API must reject an invalid local management key');
    const key=store.keys['proxy-management'];
    assert.equal(typeof key,'string');
    assert.equal(key.length,64);
    assert.equal(fs.readFileSync(path.join(home,'axhub-proxy','config.yaml'),'utf8').includes(key),false,
      'The local management key must be inherited through the target process environment, not written to its config file');
    assert.equal(JSON.stringify(store.state()).includes(key),false,'Management key leaked into renderer state');
    assert.equal(fs.readFileSync(store.vaultFile).includes(Buffer.from(key)),false,'Management key was not encrypted in the credential vault');
    const reloaded=new HubStore(home,encryption);
    assert.equal(reloaded.keys['proxy-management'],key,'Management credentials did not survive a store restart');
    assert.equal(reloaded.keys['proxy-client'],store.keys['proxy-client'],'Gateway client credential did not survive a store restart');
    const listed=await fetch(endpoint,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(2000)});
    assert.equal(listed.status,200);
    const result=await listed.json();
    assert.deepEqual(result.files,[]);
    assert.equal(result.total,0);
    const initialStrategy=await gateway.routingStrategy();
    assert.equal(initialStrategy,'round-robin');
    await gateway.setRoutingStrategy('weighted-round-robin');
    const weightedStrategy=await gateway.routingStrategy();
    assert.equal(weightedStrategy,'weighted-round-robin');
    await gateway.setRoutingStrategy('round-robin');
    assert.equal(await gateway.routingStrategy(),'round-robin');
    const flow=await gateway.startOAuth('codex');
    assert.equal(new URL(flow.url).hostname,'auth.openai.com');
    const listeners=await waitFor(()=>callbackListeners(1455),rows=>rows.some(row=>row.pid===child.pid),
      'The bundled gateway did not create its Codex OAuth callback listener');
    const owned=listeners.find(row=>row.pid===child.pid);
    assert.equal(owned.address,'127.0.0.1','Codex OAuth callback listener must bind exclusively to loopback');
    await gateway.cancelOAuth(flow.state);
    await waitFor(()=>callbackListeners(1455),rows=>!rows.some(row=>row.pid===child.pid),
      'OAuth cancellation did not close the owned callback listener');
    const anthropic=await gateway.startOAuth('claude');
    assert.equal(new URL(anthropic.url).hostname,'claude.ai');
    const anthropicListeners=await waitFor(()=>callbackListeners(54545),rows=>rows.some(row=>row.pid===child.pid),
      'The bundled gateway did not create its Anthropic OAuth callback listener');
    const anthropicListener=anthropicListeners.find(row=>row.pid===child.pid);
    assert.equal(anthropicListener.address,'127.0.0.1','Anthropic callback listener must bind exclusively to loopback');
    await gateway.cancelOAuth(anthropic.state);
    await waitFor(()=>callbackListeners(54545),rows=>!rows.some(row=>row.pid===child.pid),
      'Anthropic OAuth cancellation did not close the owned callback listener');
    const antigravity=await gateway.startOAuth('antigravity');
    assert.equal(new URL(antigravity.url).hostname,'accounts.google.com');
    const googleListeners=await waitFor(()=>callbackListeners(51121),rows=>rows.some(row=>row.pid===child.pid),
      'The bundled gateway did not create its Antigravity OAuth callback listener');
    const googleListener=googleListeners.find(row=>row.pid===child.pid);
    assert.equal(googleListener.address,'127.0.0.1','Antigravity callback listener must bind exclusively to loopback');
    await gateway.cancelOAuth(antigravity.state);
    await waitFor(()=>callbackListeners(51121),rows=>!rows.some(row=>row.pid===child.pid),
      'Antigravity OAuth cancellation did not close the owned callback listener');
    callbackEvidence={codex:{listenerHost:owned.address,childPidMatches:true,cancelledListenerClosed:true},
      claude:{listenerHost:anthropicListener.address,childPidMatches:true,cancelledListenerClosed:true},
      antigravity:{listenerHost:googleListener.address,childPidMatches:true,cancelledListenerClosed:true},
      externalLoginCompleted:false,credentialFilesCreated:false};
    const authDir=path.join(home,'axhub-proxy','auth');
    const localAuthFiles=fs.existsSync(authDir)?fs.readdirSync(authDir):[];
    assert.equal(localAuthFiles.filter(name=>name.endsWith('.json')||name.startsWith('.oauth-')).length,0,
      'Cancelled sign-in created an OAuth credential or callback file');
    const unsupported=await fetch(`${base}/v8/management/oauth/auth-url?provider=axhub-fixture-invalid`,{
      headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(3000),
    });
    assert([400,404].includes(unsupported.status),'An unregistered OAuth provider must be rejected without starting a login flow');
    return {
      ok:true,loopbackListener:'127.0.0.1',
      gatewayListener:{address:gatewayListener.address,childPidMatches:true},
      managementAuth:{missingKeyRejected:true,wrongKeyRejected:true,validKeyAccepted:true},
      managementKeyStoredInEncryptedCredentialVault:true,
      managementKeyAbsentFromGatewayConfigAndRendererState:true,
      vaultReloadPreservesGatewayKeys:true,
      accountPoolRouting:{initial:initialStrategy,weightedRoundRobin:weightedStrategy,restored:await gateway.routingStrategy()},
      oauthCallback:callbackEvidence,
      accountList:{emptyState:true,oauthCredentialsCreated:false},
      unregisteredProviderRejected:true,
    };
  }finally{
    await gateway.stop();
    if(child&&child.exitCode===null)child.kill();
    if(child)await waitFor(
      ()=>callbackPorts.flatMap(port=>callbackListeners(port)).filter(listener=>listener.pid===child.pid),
      listeners=>listeners.length===0,'An OAuth callback listener survived its owned gateway process');
    const realRoot=fs.realpathSync(artifacts);
    const realTarget=fs.realpathSync(directory);
    assert(path.dirname(realTarget)===realRoot&&path.basename(realTarget).startsWith('verify-proxy-management-'),
      'Refusing cleanup outside this isolated gateway verification directory');
    await fs.promises.rm(realTarget,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
  const stage=JSON.parse(fs.readFileSync(path.join(artifacts,'stage-manifest.json'),'utf8'));
  const binary=path.join(stage.resources,'bin',process.platform==='win32'?'CLIProxyAPI.exe':'CLIProxyAPI');
  const evidence=await verifyProxyManagement(binary);
  console.log(JSON.stringify(evidence,null,2));
}
