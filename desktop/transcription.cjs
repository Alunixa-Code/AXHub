'use strict';
async function transcribe(store, input) {
  if (!input || typeof input.audio !== 'string' || input.audio.length > 34_000_000 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.audio))
    throw Error('voiceConfigure');
  const bytes=Buffer.from(input.audio,'base64');
  if (!bytes.length || bytes.length>25_000_000) throw Error('voiceConfigure');
  const mime=String(input.mime??'audio/webm').split(';')[0];
  const extension={'audio/webm':'webm','audio/wav':'wav','audio/mpeg':'mp3','audio/mp4':'m4a','audio/ogg':'ogg'}[mime];
  if (!extension) throw Error('voiceConfigure');
  const route=store.runtime(String(input.thread_id??''),String(input.model_id??''),'transcription');
  const base=route.provider.base_url.replace(/\/+$/,'');
  const url=new URL(`${base}/audio/transcriptions`);
  if (url.hostname==='chatgpt.com'||url.pathname.includes('/backend-api/')) throw Error('voiceConfigure');
  const headers=new Headers(route.provider.headers);
  headers.delete('content-type');headers.delete('content-length');headers.delete('host');
  if(route.api_key)headers.set('authorization',`Bearer ${route.api_key}`);
  const body=new FormData();
  body.set('model',route.model.model);body.set('response_format','json');
  body.set('file',new Blob([bytes],{type:mime}),`recording.${extension}`);
  let response;
  try { response=await fetch(url,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(120000)}); }
  catch { throw Error('voiceFailed'); }
  if(!response.ok){await response.body?.cancel();throw Error(response.status===404||response.status===400?'voiceConfigure':'voiceFailed');}
  // Do not persist audio, speech, provider errors or request credentials.
  const reader=response.body.getReader();let length=0;const chunks=[];
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;
      if(length>1024*1024)throw Error('voiceFailed');chunks.push(value);}
    const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(typeof result.text!=='string')throw Error('voiceFailed');
    return {text:result.text};
  } finally {await reader.cancel().catch(()=>{});}
}
module.exports={transcribe};
