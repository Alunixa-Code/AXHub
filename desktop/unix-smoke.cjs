'use strict';
const fs=require('node:fs');
const path=require('node:path');

async function verifyDesktop({app,BrowserWindow},report,{store,gateway}){
  const result={ok:false,platform:process.platform,arch:process.arch,electron:process.versions.electron};
  try{
    result.emptyInstall=store.state().models.length===0&&store.state().providers.length===0
      &&JSON.parse(fs.readFileSync(store.catalogFile)).models[0]?.slug==='axhub-setup';
    if(!result.emptyInstall)throw Error('Fresh HOME did not initialize the setup model');
    const {HubStore}=require('./store.cjs');
    const vaultHome=path.join(path.dirname(report),'vault');
    const vault=new HubStore(vaultHome,{isEncryptionAvailable:()=>false});
    vault.saveProvider({id:'smoke',name:'Local smoke',protocol:'responses',base_url:'http://127.0.0.1:1/v1',api_key:'local-smoke-fixture'});
    result.localVault=new HubStore(vaultHome,{isEncryptionAvailable:()=>false}).keys.smoke==='local-smoke-fixture';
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
    const deadline=Date.now()+90000;
    while(Date.now()<deadline){
      for(const window of BrowserWindow.getAllWindows()){
        if(window.isDestroyed()||window.webContents.isLoading())continue;
        const ready=await window.webContents.executeJavaScript('Boolean(document.getElementById("root")?.textContent.trim()&&document.querySelector(\'[contenteditable="true"],textarea\')&&window.axhubBridge)').catch(()=>false);
        if(!ready)continue;
        result.workspace=true;
        if(process.platform==='linux'){
          const id=window.getNativeWindowHandle().readUInt32LE().toString(16);
          const value=require('node:child_process').execFileSync('xprop',['-id',`0x${id}`,'WM_CLASS'],{encoding:'utf8'});
          result.windowClass=/axhub/i.test(value);
          if(!result.windowClass)throw Error('Linux window class is not isolated');
        }
        fs.writeFileSync(path.join(path.dirname(report),'desktop.png'),(await window.capturePage()).toPNG());
        result.ok=result.sqlite===42&&result.pty&&result.emptyInstall&&result.localVault&&result.gateway;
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
