import {React} from './axhub-native-ui.js';
import {translator,localeFor} from './i18n.js';
import {activeLocalThread} from './thread-route.js';
globalThis.__axhubLocalDictation=()=>{
  return !/^\/remote\//.test(location.pathname)&&Boolean(globalThis.__axhubActiveComposer?.model);
};

// Reuse the host's composer action, recording controls and editor callbacks.
// Only capture/transcription transport is replaced in AXHub's local mode.
export function useDictation(options) {
  const [phase,setPhase]=React.useState('idle');
  const [showTranscript,toggleTranscript]=React.useReducer(value=>!value,true);
  const latest=React.useRef(options);latest.current=options;
  const active=React.useRef(null), waveformCanvasRef=React.useRef(null), alive=React.useRef(true);
  const captureVersion=React.useRef(0);
  const phaseRef=React.useRef(phase);phaseRef.current=phase;
  const update=value=>{phaseRef.current=value;if(alive.current)setPhase(value)};
  const notify=key=>{
    const tr=translator(localeFor(document.documentElement.lang||navigator.language));
    window.alert(tr(key));
  };
  const dispose=()=>{captureVersion.current++;const current=active.current;active.current=null;
    if(current){current.cancelled=true;current.stream.getTracks().forEach(track=>track.stop());
      if(current.recorder.state!=='inactive')current.recorder.stop();}};
  React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;dispose();}},[]);
  const startDictation=React.useCallback(async()=>{
    if(active.current||phaseRef.current!=='idle'||!latest.current.enabled)return false;
    if(!globalThis.__axhubLocalDictation?.()){notify('voiceConfigure');return false;}
    const version=++captureVersion.current;
    update('starting');
    let stream;
    try {
      if(!navigator.mediaDevices?.getUserMedia||!globalThis.MediaRecorder)throw Error('voicePermission');
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(!alive.current||version!==captureVersion.current){stream.getTracks().forEach(track=>track.stop());return false;}
      const mime=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(type=>MediaRecorder.isTypeSupported(type));
      const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);
      const composer=globalThis.__axhubActiveComposer;
      const thread=composer?.threadId??activeLocalThread(document.documentElement.dataset.axhubThread,location);
      const native=composer??globalThis.__axhubNativeModels?.get(thread);
      const current={stream,recorder,chunks:[],cancelled:false,thread,model:native?.model,callbacks:latest.current};
      active.current=current;
      recorder.ondataavailable=event=>{if(event.data.size)current.chunks.push(event.data)};
      recorder.start(250);latest.current.onStartAccepted?.();latest.current.onCaptureReady?.();
      latest.current.onTranscriptStart?.();update('recording');return true;
    } catch{stream?.getTracks().forEach(track=>track.stop());
      if(!alive.current||version!==captureVersion.current)return false;
      active.current=null;
      update('idle');notify('voicePermission');return false;}
  },[]);
  const stopDictation=React.useCallback(async(mode='insert')=>{
    const current=active.current;
    if(!current){
      if(mode==='abort'&&phaseRef.current==='starting'){
        captureVersion.current++;latest.current.onTranscriptCancel?.();update('idle');
      }
      return;
    }
    if(mode==='abort'){current.cancelled=true;current.stream.getTracks().forEach(track=>track.stop());
      if(current.recorder.state!=='inactive')current.recorder.stop();
      active.current=null;current.callbacks.onTranscriptCancel?.();update('idle');return;}
    if(current.stopping)return;current.stopping=true;
    update('transcribing');
    try {
      await new Promise((resolve,reject)=>{
        current.recorder.onstop=resolve;current.recorder.onerror=reject;
        if(current.recorder.state==='inactive')resolve();else current.recorder.stop();
      });
      current.stream.getTracks().forEach(track=>track.stop());current.callbacks.onRecordingStopped?.();
      if(current.cancelled||!alive.current)return;
      const blob=new Blob(current.chunks,{type:current.recorder.mimeType||'audio/webm'});
      if(blob.size>25_000_000)throw Error('voiceConfigure');
      const bytes=new Uint8Array(await blob.arrayBuffer());
      let binary='';for(let index=0;index<bytes.length;index+=8192)binary+=String.fromCharCode(...bytes.subarray(index,index+8192));
      const result=await window.axhubBridge.invoke('transcribe-audio',{
        thread_id:current.thread,model_id:current.model,audio:btoa(binary),mime:blob.type,
      });
      if(!alive.current||current.cancelled)return;
      current.callbacks.onTranscriptUpdate?.(result.text);
      await (mode==='send'?current.callbacks.onTranscriptSend?.(result.text):current.callbacks.onTranscriptInsert?.(result.text));
    }catch(error){if(alive.current&&!current.cancelled){current.callbacks.onTranscriptCancel?.();
      notify(['voiceConfigure','voiceFailed'].includes(error.message)?error.message:'voiceFailed');}}
    finally{current.stream.getTracks().forEach(track=>track.stop());
      if(active.current===current){active.current=null;update('idle');}}
  },[]);
  const getIsDictationStarting=React.useCallback(()=>phaseRef.current==='starting',[]);
  const abortDictation=React.useCallback(()=>stopDictation('abort'),[stopDictation]);
  return {
    getIsDictationStarting,isDictationStarting:phase==='starting',
    isDictating:phase==='recording',isTranscribing:phase==='transcribing',isMicrophoneBusy:phase!=='idle',
    canRetryDictation:false,retryDictation:startDictation,waveformCanvasRef,showTranscript,
    toggleTranscript,startDictation,stopDictation,abortDictation,
  };
}
globalThis.__axhubUseDictation=useDictation;

globalThis.__axhubInstallMetadataServices=services=>{
  const metadata=services?.threadMetadataGeneration;
  if(!metadata||Object.hasOwn(services,'__axhubRouted'))return services;
  const overrides={};
  for(const [method,task] of [['generateTitle','title'],['generateDescription','description']]){
    const original=metadata[method];
    if(typeof original!=='function')continue;
    overrides[method]={value:async request=>{
      if(request.hostId&&request.hostId!=='local')return original.call(metadata,request);
      const thread=request.threadId??request.thread_id??request.refreshFrom?.threadId??
        globalThis.__axhubActiveComposer?.threadId??activeLocalThread(document.documentElement.dataset.axhubThread,location);
      const native=globalThis.__axhubNativeModels?.get(thread)??globalThis.__axhubActiveComposer;
      const prompt=typeof request.prompt==='function'?await request.prompt():request.prompt??request.title??'';
      return window.axhubBridge.invoke('generate-metadata',{task,thread_id:thread,model_id:native?.model,
        prompt,maxTitleChars:request.maxTitleChars});
    }};
  }
  return Object.create(services,{
    threadMetadataGeneration:{value:Object.create(metadata,overrides)},
    __axhubRouted:{value:true},
  });
};
