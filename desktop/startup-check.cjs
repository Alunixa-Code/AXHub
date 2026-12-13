'use strict';
// This function also runs inside the renderer; keep it free of Node globals.
function rendererSnapshot() {
  const root=document.getElementById('root');
  const editor=root?.querySelector('[data-codex-composer-root] [contenteditable="true"], [contenteditable="true"][role="textbox"]');
  const react=Boolean(root&&Object.keys(root).some(key=>key.startsWith('__reactContainer')));
  const loader=document.querySelector('.startup-loader');
  const loaderStyle=loader&&getComputedStyle(loader);
  const splash=Boolean(loader&&loaderStyle.display!=='none'&&loaderStyle.visibility!=='hidden'&&Number(loaderStyle.opacity)>0&&loader.getBoundingClientRect().width>0&&loader.getBoundingClientRect().height>0);
  const unsupported=Boolean(root&&/This version of the app is no longer supported|Update required/.test(root.textContent));
  const visible=Boolean(editor&&editor.getBoundingClientRect().width>0&&editor.getBoundingClientRect().height>0);
  return {ready:Boolean(react&&visible&&!splash&&!unsupported&&window.axhubBridge),react,splash,loaderStyle:loaderStyle?[loaderStyle.display,loaderStyle.visibility,loaderStyle.opacity]:null,unsupported,editor:visible,bridge:Boolean(window.axhubBridge)};
}
function observeRenderers({app,webContents}) {
  const failures=[];const seen=new WeakSet();
  const record=(kind,contents)=>{if(failures.length<12)failures.push({kind,webContentsId:contents.id});};
  function observe(contents) {
    if(seen.has(contents))return;seen.add(contents);
    contents.on('preload-error',()=>record('preload-error',contents));
    contents.on('render-process-gone',()=>record('render-process-gone',contents));
    contents.on('did-fail-load',(_event,code,_description,_url,main)=>{if(main&&code!==-3)record('did-fail-load',contents);});
    contents.on('console-message',(_event,details,...legacy)=>{
      const level=typeof details==='object'?details.level:details;
      const message=typeof details==='object'?details.message:legacy[0];
      if(level!==3&&level!=='error')return;
      // Optional telemetry cannot prevent a local workspace from mounting.
      if(/\[Statsig\].*(?:networking error|StatsigTransportError)/i.test(String(message)))return;
      record('console-error',contents);
    });
    try {
      contents.debugger.attach('1.3');
      contents.debugger.on('message',(_event,method)=>{if(method==='Runtime.exceptionThrown')record('uncaught-exception',contents);});
      contents.debugger.sendCommand('Runtime.enable').catch(()=>{});
    } catch { record('runtime-observer-unavailable',contents); }
  }
  app.on('web-contents-created',(_event,contents)=>observe(contents));
  for(const contents of webContents.getAllWebContents())observe(contents);
  return {failures};
}
module.exports={rendererSnapshot,observeRenderers};
