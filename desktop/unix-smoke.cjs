'use strict';
const fs=require('node:fs');
const path=require('node:path');

async function verifyDesktop({app,BrowserWindow},report,{store,gateway,startupChecks}){
  const result={ok:false,platform:process.platform,arch:process.arch,electron:process.versions.electron};
  const {rendererSnapshot}=require('./startup-check.cjs');
  const existing=process.env.AXHUB_SMOKE_CONFIGURATION==='existing';
  result.configuration=existing?'existing':'fresh';
  result.rendererFailures=startupChecks?.failures??[];
  try{
    result.emptyInstall=store.state().models.length===0&&store.state().providers.length===0
      &&JSON.parse(fs.readFileSync(store.catalogFile)).models[0]?.slug==='axhub-setup';
    result.configurationValid=existing?store.state().models.length>0:result.emptyInstall;
    if(!result.configurationValid)throw Error('Startup configuration fixture is invalid');
    const {HubStore}=require('./store.cjs');
    const vaultHome=path.join(path.dirname(report),'vault');
    const vault=new HubStore(vaultHome,{isEncryptionAvailable:()=>false});
    vault.saveProvider({id:'smoke',name:'Local smoke',protocol:'responses',base_url:'http://127.0.0.1:1/v1',api_key:'local-smoke-fixture'});
    vault.saveModel({id:'smoke-model',name:'Smoke model',model:'mock-image',provider_id:'smoke',kernel:'codex'});
    vault.saveBackground({overlay_opacity:37,blur:4});
    const reopened=new HubStore(vaultHome,{isEncryptionAvailable:()=>false});
    result.localVault=reopened.keys.smoke==='local-smoke-fixture'
      && reopened.state().providers.some(provider=>provider.id==='smoke'&&provider.has_key)
      && reopened.state().models.some(model=>model.id==='smoke-model')
      && reopened.state().background.overlay_opacity===37 && reopened.state().background.blur===4;
    const {ping}=require('./usage.cjs'), http=require('node:http');
    let received;
    const server=http.createServer(async (request,response)=>{
      let body='';
      for await(const chunk of request)body+=chunk;
      if(request.method==='POST'&&request.url==='/api/ping'){
        received=JSON.parse(body);
        response.writeHead(204).end();
      }else response.writeHead(404).end();
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    try {
      await ping({directory:vaultHome,version:app.getVersion(),fetchImpl:(url,options)=>
        fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`,options)});
      result.usagePing=received?.platform===process.platform && /^[a-f0-9]{64}$/.test(received.hwid);
    } finally {
      await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    }
    await gateway.start();
    result.gateway=gateway.state().state==='running';
    await gateway.stop();
    const Database=require('better-sqlite3'),db=new Database(':memory:');
    result.sqlite=db.prepare('select 42 as value').get().value;db.close();
    const pty=require('node-pty').spawn(process.platform==='win32'?'cmd.exe':'/bin/sh',
      process.platform==='win32'?['/d','/c','echo axhub-pty-ready']:['-c','printf axhub-pty-ready'],{env:process.env});
    let output='';
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{pty.kill();reject(Error('Native PTY timed out'));},10000);
      pty.onData(data=>{output+=data;});
      pty.onExit(()=>{clearTimeout(timeout);resolve();});
    });
    result.pty=output.includes('axhub-pty-ready');
    const deadline=Date.now()+40000;
    while(Date.now()<deadline){
      for(const window of BrowserWindow.getAllWindows()){
        if(window.isDestroyed())continue;
        const snapshot=await Promise.race([
          window.webContents.executeJavaScript(`(${rendererSnapshot.toString()})()`).catch(()=>({ready:false})),
          new Promise(resolve=>setTimeout(()=>resolve({ready:false}),2000)),
        ]);
        result.renderer=snapshot;
        const ready=snapshot.ready;
        if(result.rendererFailures.length)throw Error('Renderer startup failed');
        if(!ready)continue;
        await new Promise(resolve=>setTimeout(resolve,400));
        if(result.rendererFailures.length)throw Error('Renderer initialization raised an exception');
        result.pastSplash=true;
        result.workspace=true;
        if(fs.existsSync(path.join(process.resourcesPath,'webview.asar'))){
          result.nativeSettings=await window.webContents.executeJavaScript(`(async()=>{
            const ui=await import('/assets/axhub-native-ui.js');
            ui.navigateSettings();
            const deadline=Date.now()+8000;
            while(!document.querySelector('[data-axhub-settings]')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
            return Boolean(document.querySelector('[data-axhub-settings]'));
          })()`);
          if(!result.nativeSettings)throw Error('Native AXHub settings route did not render');
        }
        // Exercise the real packaged preload IPC and the actual chosen vault,
        // then construct a fresh store to verify what was committed to disk.
        await window.webContents.executeJavaScript(`(async () => {
          await axhubBridge.invoke('save-provider', {id:'desktop-smoke',name:'Desktop smoke',protocol:'responses',base_url:'http://127.0.0.1:1/v1',api_key:'local-smoke-fixture'});
          await axhubBridge.invoke('save-model', {id:'desktop-smoke-model',name:'Desktop smoke model',model:'fixture',provider_id:'desktop-smoke',kernel:'codex'});
          await axhubBridge.invoke('save-background', {overlay_opacity:41,blur:6});
        })()`);
        const disk=new HubStore(store.home,store.encryption);
        result.settingsRoundTrip=disk.keys['desktop-smoke']==='local-smoke-fixture'
          && disk.state().models.some(model=>model.id==='desktop-smoke-model')
          && disk.state().background.overlay_opacity===41 && disk.state().background.blur===6;
        if(process.platform==='linux'){
          const id=window.getNativeWindowHandle().readUInt32LE().toString(16);
          const value=require('node:child_process').execFileSync('xprop',['-id',`0x${id}`,'WM_CLASS'],{encoding:'utf8'});
          result.windowClass=/axhub/i.test(value);
          if(!result.windowClass)throw Error('Linux window class is not isolated');
        }
        fs.writeFileSync(path.join(path.dirname(report),'desktop.png'),(await window.capturePage()).toPNG());
        result.ok=result.sqlite===42&&result.pty&&result.configurationValid&&result.pastSplash&&!result.rendererFailures.length&&result.localVault&&result.gateway&&result.usagePing&&result.settingsRoundTrip;
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    throw Error('Native workspace and AXHub bridge did not become ready');
  }catch(error){result.error=error.stack??error.message;}
  finally{
    fs.writeFileSync(report,JSON.stringify(result,null,2));
    app.quit();
  }
}
module.exports={verifyDesktop};
