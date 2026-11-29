'use strict';
const fs=require('node:fs');
const path=require('node:path');

async function verifyDesktop({app,BrowserWindow},report){
  const result={ok:false,platform:process.platform,arch:process.arch,electron:process.versions.electron};
  try{
    const Database=require('better-sqlite3'),db=new Database(':memory:');
    result.sqlite=db.prepare('select 42 as value').get().value;db.close();
    result.pty=typeof require('node-pty').spawn==='function';
    const deadline=Date.now()+90000;
    while(Date.now()<deadline){
      for(const window of BrowserWindow.getAllWindows()){
        if(window.isDestroyed()||window.webContents.isLoading())continue;
        const ready=await window.webContents.executeJavaScript('Boolean(document.getElementById("root")?.textContent.trim()&&window.axhubBridge)').catch(()=>false);
        if(!ready)continue;
        result.url=window.webContents.getURL();
        fs.writeFileSync(path.join(path.dirname(report),'desktop.png'),(await window.capturePage()).toPNG());
        result.ok=result.sqlite===42&&result.pty;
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
