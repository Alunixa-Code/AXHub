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
    result.pty=typeof require('node-pty').spawn==='function';
    const deadline=Date.now()+90000;
    while(Date.now()<deadline){
      for(const window of BrowserWindow.getAllWindows()){
        if(window.isDestroyed()||window.webContents.isLoading())continue;
        const ready=await window.webContents.executeJavaScript('Boolean(document.getElementById("root")?.textContent.trim()&&window.axhubBridge)').catch(()=>false);
        if(!ready)continue;
        result.workspace=true;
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
