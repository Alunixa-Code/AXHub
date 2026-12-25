import { React, h, Section, Group, Block, Row, Button, Input, Textarea, Select, Switch } from './axhub-native-ui.js';
import { localeFor, translator } from './i18n.js';
import { normalizeBaseUrl, providerErrors, modelErrors, recommendRoute, protocolMismatch, modelId, compactTokenLimit } from './form-logic.js';
import { bindAfterHours } from './after-hours.js';
import { About } from './axhub-about.js';
import { BuiltinProviderSettings } from './builtin-providers.js';

const { useState, useEffect, useRef, useCallback, useLayoutEffect } = React;
const invoke = (action, data = {}) => window.axhubBridge.invoke(action, data);
const categories = ['providers', 'builtins', 'models', 'claude', 'imageGeneration', 'videoGeneration', 'modelOrder', 'instructions', 'developer', 'accounts', 'runtime', 'about'];
const kernels = [['codex', 'Codex'], ['claude', 'Claude Code'], ['dsh', 'DSH'], ['agy', 'AGY (Antigravity)'], ['custom', 'Custom']];
const protocols = [['responses', 'OpenAI Responses'], ['chat_completions', 'Chat Completions'], ['anthropic_messages', 'Anthropic Messages'], ['gemini_native', 'Gemini Native']];
const oauthProviders = [['codex', 'providerCodex'], ['claude', 'providerClaude'], ['antigravity', 'providerAntigravity'], ['kimi', 'providerKimi'], ['kimi-ai', 'providerKimiAi'], ['xai', 'providerXai'], ['devin', 'providerDevin'], ['meta', 'providerMeta']];
const actions = (...children) => h('div', { className: 'flex flex-wrap items-center gap-2' }, ...children);
const button = (label, onClick, props = {}) => h(Button, { type: 'button', color: 'secondary', size: 'toolbar', onClick: () => Promise.resolve().then(onClick).catch(() => {}), ...props }, label);
const choice = (options, value, onChange, disabled = false) => h(Select, {
  options: options.map(([value, label]) => ({ value, label })), value, disabled,
  onChange: value => Promise.resolve().then(() => onChange(value)).catch(() => {}),
  renderLabel: selected => options.find(([value]) => value === selected)?.[1] ?? selected,
});
const note = (message, error = false) => h('p', {
  className: `text-sm ${error ? 'text-danger' : 'text-secondary'} whitespace-pre-wrap break-words`,
  role: error ? 'alert' : 'status',
}, message);

function useLocale() {
  const read = () => localeFor(document.documentElement.lang || navigator.language);
  const [locale, setLocale] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setLocale(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    return () => observer.disconnect();
  }, []);
  return translator(locale);
}

function Field({ label, name, value, setValue, type = 'text', error, description, disabled = false, placeholder, ...inputProps }) {
  return h(Row, {
    label, variant: type === 'textarea' ? 'stacked' : 'default', description: error ? note(error, true) : description, controlSizing: 'grow',
    control: accessibility => h(type === 'textarea' ? Textarea : Input, {
      ...inputProps,
      ...accessibility, name, value: value ?? '', type: type === 'textarea' ? undefined : type,
      variant: 'default', rows: type === 'textarea' ? 8 : undefined, disabled, placeholder,
      'aria-invalid': Boolean(error), onChange: event => setValue(event.target.value),
    }),
  });
}

function LegacyImageGeneration({ state, tr, run }) {
  const source = state.image_generation ?? {};
  const [draft, setDraft] = useState(() => ({
    ...source,
    aspect_ratios: (source.aspect_ratios ?? []).join(', '),
    sizes: (source.sizes ?? []).join(', '),
    extra_json: JSON.stringify(source.extra_json ?? {}, null, 2),
    api_key: '',
  }));
  const [result, setResult] = useState('');
  const set = (name, value) => setDraft(current => ({ ...current, [name]: value }));
  async function save() {
    let extra_json;
    try { extra_json = JSON.parse(draft.extra_json || '{}'); } catch { setResult('Invalid JSON'); return; }
    await run('save-image-generation', {
      ...draft, aspect_ratios: draft.aspect_ratios.split(',').map(value => value.trim()).filter(Boolean),
      sizes: draft.sizes.split(',').map(value => value.trim()).filter(Boolean), extra_json,
      count: Number(draft.count || 1),
    });
    setResult(tr('saved'));
  }
  return h(Group, null,
    h(Group.Header, { title: tr('imageGeneration'), subtitle: tr('imageGenerationSub') }),
    note(tr('imageDirectHint')),
    h(Block, null,
      h(Row, { label: tr('imageEnabled'), control: accessibility => h(Switch, { ...accessibility, checked: Boolean(draft.enabled), onChange: value => set('enabled', value) }) }),
      h(Field, { label: tr('imageModelId'), name: 'image-model-id', value: draft.model_id, setValue: value => set('model_id', value) }),
      h(Field, { label: tr('imageBaseUrl'), name: 'image-base-url', value: draft.base_url, setValue: value => set('base_url', value), placeholder: 'https://api.example.com/v1' }),
      h(Row, { label: tr('imageProtocol'), control: choice([
        ['openai_images', 'OpenAI Images'], ['gemini_images', 'Gemini Native'], ['gateway_images', 'Embedded gateway'],
      ], draft.protocol, value => set('protocol', value)) }),
      h(Field, { label: tr('imageApiKey'), name: 'image-api-key', type: 'password', value: draft.api_key, setValue: value => set('api_key', value), placeholder: draft.has_key ? tr('keySaved') : undefined }),
    ),
    h(Block, null,
      h(Row, { label: tr('imageQuality'), control: choice([['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], draft.quality, value => set('quality', value)) }),
      h(Field, { label: tr('imageCount'), name: 'image-count', type: 'number', value: draft.count, setValue: value => set('count', value) }),
      h(Row, { label: tr('imageReferences'), control: accessibility => h(Switch, { ...accessibility, checked: Boolean(draft.supports_reference_images), onChange: value => set('supports_reference_images', value) }) }),
      h(Field, { label: tr('imageSaveDirectory'), name: 'image-save-directory', value: draft.save_directory, setValue: value => set('save_directory', value) }),
      h(Field, { label: tr('imageExtraJson'), name: 'image-extra-json', type: 'textarea', value: draft.extra_json, setValue: value => set('extra_json', value) }),
    ),
    actions(
      h(Button, { type: 'button', color: 'primary', size: 'toolbar', onClick: () => save().catch(error => setResult(error.message)) }, tr('imageSave')),
      h(Button, { type: 'button', color: 'secondary', size: 'toolbar', onClick: async () => {
        setResult('');
        try {
          await invoke('test-image-generation', draft);
          setResult(tr('imageConnected'));
        } catch (error) {
          setResult(error.message);
        }
      } }, tr('imageTest')),
      button(tr('imageChooseDirectory'), async () => { const value = await invoke('directory'); if (value) set('save_directory', value); }),
      button(tr('imageClear'), () => run('clear-image-generation')),
    ),
    result ? note(result) : null,
  );
}

function MediaProviders({ kind, state, tr, run }) {
  const section = state.media_generation ?? { providers: [], models: [] };
  const emptyProvider = { id:'', kind, name:'', base_url:'https://api.example.com/v1',
    adapter:kind==='image'?'openai_images':'openai_videos', api_key:'' };
  const [draft, setDraft] = useState(emptyProvider);
  const [modelDraft, setModelDraft] = useState(null);
  const [result, setResult] = useState('');
  const adapters = kind === 'image'
    ? [['openai_images','OpenAI Images'],['gemini_images','Gemini Images'],['gateway_images','Gateway Images'],['generic_async_images','AXHub Async API']]
    : [['openai_videos','OpenAI Videos'],['gemini_veo','Veo (Vertex AI REST)'],['generic_async','AXHub Async API']];
  const set = (key, value) => setDraft(current => ({ ...current, [key]:value }));
  async function saveProvider() {
    const id = draft.id.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g,'-');
    await run('save-media-provider', { ...draft, id, kind });
    setDraft(emptyProvider); setResult(tr('mediaProviderSaved'));
  }
  async function saveModel() {
    const { provider_id, id:existingId, name, default:isDefault } = modelDraft;
    const model = modelDraft.model.trim();
    if (!model) { setResult(tr('mediaModelRequired')); return; }
    const id = existingId || `${kind}-${crypto.randomUUID()}`;
    await run('save-media-model',{ id, kind, provider_id, model, name:name.trim() || model, default:isDefault });
    setModelDraft(null); setResult(tr('mediaModelSaved'));
  }
  return h(Group,null,
    h(Group.Header,{title:tr(kind==='image'?'imageGeneration':'videoGeneration'),
      subtitle:tr(kind==='image'?'imageGenerationSub':'videoGenerationSub')}),
    ...section.providers.filter(provider=>provider.kind===kind).map(provider=>h(Block,{key:provider.id},
      h(Row,{label:provider.name,description:`${provider.adapter} · ${provider.base_url}`,control:actions(
        h(Switch,{checked:provider.enabled!==false,'aria-label':`${tr('mediaProviderEnabled')}: ${provider.name}`,
          onChange:enabled=>run('save-media-provider',{...provider,api_key:'',enabled})}),
        button(tr('edit'),()=>setDraft({...provider,api_key:'',existing:true})),
        button(tr('mediaRemove'),()=>run('remove-media-provider',{id:provider.id,kind})))}),
      ...section.models.filter(model=>model.provider_id===provider.id&&model.kind===kind).map(model=>
        h(Row,{key:model.id,label:model.name,description:model.model,control:actions(
          button(tr('edit'),()=>setModelDraft({...model,default:Boolean(model.default||state.default_model===model.id)})),
          button(tr('mediaRemove'),()=>run('remove-media-model',{id:model.id})))})),
      button(tr('mediaAddModel'),()=>setModelDraft({provider_id:provider.id,model:'',name:'',default:false}))
    )),
    modelDraft && h(Block,null,
      h(Field,{label:tr('mediaModelId'),name:`${kind}-model-id`,value:modelDraft.model,setValue:model=>setModelDraft(previous=>({...previous,model}))}),
      h(Field,{label:tr('mediaDisplayName'),name:`${kind}-model-name`,value:modelDraft.name,setValue:name=>setModelDraft(previous=>({...previous,name}))}),
      h(Row,{label:tr('makeDefault'),control:accessibility=>h(Switch,{...accessibility,checked:modelDraft.default===true,onChange:value=>setModelDraft(previous=>({...previous,default:value}))})}),
      actions(button(tr('save'),saveModel),button(tr('cancel'),()=>setModelDraft(null)))),
    h(Block,null,
      h(Group.Header,{title:tr(draft.existing?'edit':'mediaAddProvider')}),
      h(Field,{label:tr('mediaProviderId'),name:`${kind}-provider-id`,value:draft.id,setValue:value=>set('id',value),disabled:draft.existing}),
      h(Field,{label:tr('mediaProviderName'),name:`${kind}-provider-name`,value:draft.name,setValue:value=>set('name',value)}),
      h(Field,{label:tr('mediaBaseUrl'),name:`${kind}-base-url`,value:draft.base_url,setValue:value=>set('base_url',value),
        placeholder:kind==='video'&&draft.adapter==='gemini_veo'?'https://REGION-aiplatform.googleapis.com/v1/projects/PROJECT/locations/REGION/publishers/google':undefined}),
      h(Row,{label:tr('mediaAdapter'),control:choice(adapters,draft.adapter,value=>set('adapter',value))}),
      draft.adapter==='generic_async_images'?note(tr('mediaGenericImageHint')):
        draft.adapter==='generic_async'?note(tr('mediaGenericVideoHint')):null,
      h(Field,{label:tr('mediaApiKey'),name:`${kind}-api-key`,type:'password',value:draft.api_key,setValue:value=>set('api_key',value),
        placeholder:draft.has_key?tr('keySaved'):kind==='video'&&draft.adapter==='gemini_veo'?tr('mediaVeoCredentialHint'):undefined,
        description:kind==='video'&&draft.adapter==='gemini_veo'?tr('mediaVeoCredentialHint'):undefined}),
      actions(button(tr('mediaSaveProvider'),saveProvider),draft.existing&&button(tr('cancel'),()=>setDraft(emptyProvider)))
    ),
    result?note(result):null
  );
}

function ModelOrder({state,tr,run}) {
  const models=state.selectable_models??state.models??[];
  const ids=models.map(model=>model.id);
  const idsKey=ids.join('\0');
  const [order,setOrder]=useState(ids);
  const [dragged,setDragged]=useState(null);
  const orderRef=useRef(order), listRef=useRef(null), rows=useRef(new Map());
  const drag=useRef({id:null,origin:null,pointerY:0,frame:0});
  const beforeFlip=useRef(null), flipFrames=useRef(new Set());
  orderRef.current=order;
  useEffect(()=>setOrder(current=>current.join('\0')===idsKey?current:ids),[idsKey]);
  const stopAutoScroll=()=>{
    if(drag.current.frame)cancelAnimationFrame(drag.current.frame);
    drag.current.frame=0;
    listRef.current?.removeAttribute('data-auto-scrolling');
  };
  const clearFlip=()=>{
    for(const frame of flipFrames.current)cancelAnimationFrame(frame);
    flipFrames.current.clear();
    for(const row of rows.current.values()){
      row.removeAttribute('data-flipping');
      row.style.removeProperty('transform');
      row.style.removeProperty('transition');
    }
  };
  const scrollFrame=()=>{
    const active=drag.current, list=listRef.current;
    if(active.id==null||!list)return;
    const rect=list.getBoundingClientRect(),hot=56;
    const topDistance=Math.max(0,rect.top)+hot-active.pointerY;
    const bottomDistance=active.pointerY-(Math.min(innerHeight,rect.bottom)-hot);
    let velocity=0;
    if(topDistance>0)velocity=-Math.ceil(2+Math.min(2,topDistance/hot)*10);
    else if(bottomDistance>0)velocity=Math.ceil(2+Math.min(2,bottomDistance/hot)*10);
    if(velocity){
      const previous=list.scrollTop;
      list.scrollTop+=velocity;
      if(list.scrollTop!==previous)list.setAttribute('data-auto-scrolling','true');
      else list.removeAttribute('data-auto-scrolling');
    }else list.removeAttribute('data-auto-scrolling');
    active.frame=requestAnimationFrame(scrollFrame);
  };
  const scheduleAutoScroll=event=>{
    if(drag.current.id==null)return;
    drag.current.pointerY=event.clientY;
    if(!drag.current.frame)drag.current.frame=requestAnimationFrame(scrollFrame);
  };
  const setOrdered=next=>{
    if(next.length===orderRef.current.length&&next.every((id,index)=>id===orderRef.current[index]))return;
    beforeFlip.current=new Map([...rows.current].map(([id,row])=>[id,row.getBoundingClientRect().top]));
    orderRef.current=next;
    setOrder(next);
  };
  useLayoutEffect(()=>{
    const previous=beforeFlip.current;
    beforeFlip.current=null;
    if(!previous||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    clearFlip();
    for(const [id,row]of rows.current){
      const from=previous.get(id),to=row.getBoundingClientRect().top;
      if(from==null||Math.abs(from-to)<1)continue;
      row.style.transition='none';
      row.style.transform=`translateY(${from-to}px)`;
      row.setAttribute('data-flipping','true');
      void row.offsetWidth;
      row.style.removeProperty('transition');
      const frame=requestAnimationFrame(()=>{
        flipFrames.current.delete(frame);
        row.style.removeProperty('transform');
      });
      flipFrames.current.add(frame);
    }
  },[order.join('\0')]);
  useEffect(()=>()=>{
    stopAutoScroll();
    clearFlip();
  },[]);
  useEffect(()=>{
    if(dragged==null)return;
    const end=()=>finishDrag(true);
    const cancel=event=>{if(event.key==='Escape')finishDrag(true);};
    document.addEventListener('dragover',scheduleAutoScroll);
    document.addEventListener('drop',end);
    document.addEventListener('dragend',end);
    document.addEventListener('keydown',cancel);
    return()=>{
      document.removeEventListener('dragover',scheduleAutoScroll);
      document.removeEventListener('drop',end);
      document.removeEventListener('dragend',end);
      document.removeEventListener('keydown',cancel);
    };
  },[dragged]);
  function finishDrag(restore=false){
    const active=drag.current;
    if(active.id==null)return;
    stopAutoScroll();
    clearFlip();
    if(restore&&active.origin)setOrdered(active.origin);
    active.id=null;active.origin=null;
    setDragged(null);
  }
  function drop(id){
    const active=drag.current;
    if(active.id==null)return;
    const next=[...orderRef.current];
    const index=next.indexOf(id);
    if(index<0){finishDrag(true);return;}
    const droppedOrder=next;
    const origin=active.origin;
    active.id=null;active.origin=null;
    stopAutoScroll();clearFlip();setDragged(null);
    run('reorder-models',{order:droppedOrder}).catch(()=>setOrdered(origin));
  }
  async function move(index,delta){
    const next=[...order],target=index+delta;
    if(target<0||target>=next.length)return;
    [next[index],next[target]]=[next[target],next[index]];
    await run('reorder-models',{order:next});
  }
  return h(Group,null,h(Group.Header,{title:tr('modelOrder'),subtitle:tr('modelOrderSub')}),
    h(Block,null,h('div',{ref:listRef,className:'axhub-model-order-scroll','data-model-order-list':true},...order.map((id,index)=>{
      const model=models.find(value=>value.id===id);
      if(!model)return null;
      const kind=model.image_generation?tr('mediaImage'):model.video_generation?tr('mediaVideo'):tr('mediaTextModel');
      const provider=model.media_provider_name??state.providers.find(provider=>provider.id===model.provider_id)?.name??model.provider_id;
      const row=h(Row,{key:id,label:`${index+1}. ${model.name??model.display_name}`,description:`${kind}${provider?` · ${provider}`:''}`,
        control:actions(button(tr('moveUp'),()=>move(index,-1),{disabled:index===0}),button(tr('moveDown'),()=>move(index,1),{disabled:index===order.length-1}))});
      return h('div',{key:id,ref:element=>{
          if(element)rows.current.set(id,element);
          else rows.current.delete(id);
        },
        className:'axhub-model-order-row','data-model-order-id':id,'data-dragging':dragged===id?true:undefined,
        draggable:true,onDragStart:event=>{
          if(event.target.closest('button,a,input,select,textarea')){event.preventDefault();return;}
          drag.current={id,origin:[...orderRef.current],pointerY:event.clientY,frame:0};
          event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',id);
          setDragged(id);scheduleAutoScroll(event);
        },onDragOver:event=>{
          event.preventDefault();event.dataTransfer.dropEffect='move';scheduleAutoScroll(event);
          const current=orderRef.current,from=current.indexOf(drag.current.id),target=current.indexOf(id);
          if(from<0||target<0||from===target)return;
          const bounds=event.currentTarget.getBoundingClientRect();
          let destination=target+(event.clientY>bounds.top+bounds.height/2?1:0);
          if(from<destination)destination--;
          destination=Math.max(0,Math.min(current.length-1,destination));
          if(destination===from)return;
          const next=[...current], [moved]=next.splice(from,1);next.splice(destination,0,moved);setOrdered(next);
        },onDrop:event=>{event.preventDefault();drop(id);},onDragEnd:()=>finishDrag(true),
        onTransitionEnd:event=>{if(event.target===event.currentTarget&&event.propertyName==='transform')event.currentTarget.removeAttribute('data-flipping');}},row);
    }))),
    button(tr('modelOrderReset'),()=>run('reset-model-order'))
  );
}

function RecordForm({ item, kind, state, tr, run, done }) {
  const model = kind === 'models';
  const [draft, setDraft] = useState(() => ({
    ...(model ? { id: '', name: '', model: '', provider_id: '', kernel: 'codex', max_output_tokens: '', context_window: 272000 } :
      { id: '', name: '', base_url: 'https://api.example.com/v1', protocol: 'responses', auto_compact_percent: '' }),
    ...item, api_key: '', headers: JSON.stringify(item?.headers ?? {}, null, 2),
    default: Boolean(item && item.id === state.default_model) || !state.default_model,
  }));
  const [available, setAvailable] = useState([]), [selected, setSelected] = useState([]);
  const [result, setResult] = useState(''), [pending, setPending] = useState(false);
  const [compactMode, setCompactMode] = useState(() => item?.auto_compact_percent == null ? 'default' :
    Number(item.auto_compact_percent) === 0 ? 'off' : 'custom');
  const set = (name, value) => setDraft(current => ({ ...current, [name]: value }));
  const errors = model ? modelErrors(draft, state.providers) : providerErrors(draft);
  if (!model && compactMode === 'custom' && draft.auto_compact_percent !== '' && Number(draft.auto_compact_percent) < 1)
    errors.auto_compact_percent = 'invalidCompactPercent';
  const provider = state.providers.find(provider => provider.id === draft.provider_id);
  const probeErrors = model ? (provider ? {} : { provider_id: 'chooseProvider' }) :
    Object.fromEntries(Object.entries(errors).filter(([key]) => ['base_url', 'protocol', 'headers'].includes(key)));
  const labels = { id: 'id', name: 'name', model: 'upstreamModel', provider_id: 'provider', kernel: 'kernel',
    base_url: 'baseUrl', protocol: 'protocol', headers: 'headers', thinking_budget: 'thinkingBudget',
    max_output_tokens: 'outputTokens', context_window: 'contextWindow', auto_compact_percent: 'autoCompactPercent' };
  const blocked = Object.keys(errors).map(key => tr(labels[key] ?? key)).join(' · ');
  const previewWindow = model ? draft.context_window :
    state.models.find(item => item.provider_id === draft.id)?.context_window ?? 1000000;
  const previewPercent = model ? provider?.auto_compact_percent : draft.auto_compact_percent;
  const threshold = compactTokenLimit(previewWindow, previewPercent);
  const compactPreview = threshold === null ? tr(Number(previewPercent) === 0 && previewPercent !== '' && previewPercent != null ?
    'autoCompactOffHint' : 'autoCompactDefaultHint') :
    tr('autoCompactPreview').replaceAll('{percent}', String(previewPercent))
      .replaceAll('{window}', Number(previewWindow).toLocaleString()).replaceAll('{tokens}', threshold.toLocaleString());
  const field = (name, label, type = 'text', extra = {}) => h(Field, {
    key: name, label: tr(label), name, type, value: draft[name], setValue: value => set(name, value),
    error: errors[name] ? tr(errors[name]) : undefined, disabled: pending || name === 'id' && Boolean(item), ...extra,
  });
  async function probe(fetchModels) {
    if (pending || Object.keys(probeErrors).length) return;
    setPending(true);
    try {
      const data = model ? { id: draft.provider_id } : { ...draft, base_url: normalizeBaseUrl(draft.base_url, draft.protocol), headers: JSON.parse(draft.headers || '{}') };
      const response = await invoke(fetchModels ? 'fetch-models' : 'test-provider', data);
      setAvailable(response.models);
      setResult(`${tr('connected')} · ${response.latency_ms} ms · ${response.models.length} ${tr('availableModels')}`);
    } catch (error) { setResult(error.message); }
    finally { setPending(false); }
  }
  async function save(event) {
    event.preventDefault();
    if (pending || Object.keys(errors).length) return;
    setPending(true);
    try {
      if (model) {
        if (protocolMismatch(draft.model, provider) &&
          !await invoke('confirm', { message: tr('protocolMismatchConfirm'), confirm: tr('confirmAction'), cancel: tr('cancel') })) return;
        for (const [index, upstream] of [...new Set([draft.model, ...selected])].entries()) await invoke('save-model', {
          ...draft, model: upstream, id: index ? modelId(draft.provider_id, upstream) : draft.id,
          name: index ? upstream : draft.name, default: index === 0 && draft.default,
        });
        await run('state');
      } else await run('save-provider', { ...draft, base_url: normalizeBaseUrl(draft.base_url, draft.protocol), headers: JSON.parse(draft.headers || '{}') });
      done();
    } catch (error) { setResult(error.message); }
    finally { setPending(false); }
  }
  return h('form', { onSubmit: save, noValidate: true, className: 'flex flex-col gap-4', 'data-axhub-record-form': kind },
    h(Block, null, field('id', 'id'), field('name', 'name'),
      ...(model ? [
        field('model', 'upstreamModel'),
        h(Row, { key: 'provider', label: tr('provider'), description: errors.provider_id ? note(tr(errors.provider_id), true) : undefined,
          control: choice([['', tr('chooseProvider')], ...state.providers.map(item => [item.id, item.name])], draft.provider_id, value => set('provider_id', value), pending) }),
        h(Row, { key: 'kernel', label: tr('kernel'), control: choice(kernels, draft.kernel, value => set('kernel', value), pending) }),
        field('thinking_budget', 'thinkingBudget', 'number'), field('max_output_tokens', 'outputTokens', 'number', {placeholder:tr('outputDefault'),min:1}),
        field('context_window', 'contextWindow', 'number', { min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, description: tr('contextWindowHint') }),
        ...(draft.kernel === 'custom' ? [field('custom_prompt', 'customPrompt', 'textarea')] : []),
        h(Row, { key: 'default', label: tr('makeDefault'), control: accessibility => h(Switch, { ...accessibility, checked: draft.default, onChange: value => set('default', value), disabled: pending }) }),
      ] : [
        field('base_url', 'baseUrl'),
        h(Row, { key: 'protocol', label: tr('protocol'), control: choice(protocols, draft.protocol, value => set('protocol', value), pending) }),
        h(Row, { key: 'compact-mode', label: tr('autoCompactMode'), control: choice([
          ['default', tr('autoCompactDefault')], ['custom', tr('autoCompactCustom')], ['off', tr('autoCompactOff')],
        ], compactMode, value => {
          setCompactMode(value);
          set('auto_compact_percent', value === 'default' ? '' : value === 'off' ? 0 : 90);
        }, pending) }),
        ...(compactMode === 'custom' ? [field('auto_compact_percent', 'autoCompactPercent', 'number',
          { min: 1, max: 100, step: 1, description: compactPreview })] : []),
        field('api_key', 'apiKey', 'password', { placeholder: item?.has_key ? tr('keySaved') : undefined }),
        field('headers', 'headers', 'textarea'),
      ])),
    model && provider ? note(`${tr('protocol')}: ${protocols.find(([value]) => value === provider.protocol)?.[1] ?? provider.protocol} · ${tr('recommendedKernel')}: ${recommendRoute(draft.model, provider).kernel}`) : null,
    model && provider ? note(compactPreview) : null,
    result ? note(result) : null,
    available.length ? h(Block, null, ...available.map(upstream => h(Row, {
      key: upstream, label: upstream, control: button(model ? selected.includes(upstream) ? '✓' : tr('addModel') : tr('upstreamModel'), () => {
        if (!model) { setResult(upstream); return; }
        if (!draft.model) setDraft(current => ({ ...current, model: upstream, name: upstream, id: modelId(current.provider_id, upstream) }));
        else setSelected(current => current.includes(upstream) ? current.filter(value => value !== upstream) : [...current, upstream]);
      }, { disabled: pending }),
    }))) : null,
    blocked ? note(`${tr('saveBlocked')} ${blocked}`, true) : null,
    Object.keys(probeErrors).length ? note(`${tr('connectionBlocked')} ${Object.keys(probeErrors).map(key => tr(labels[key])).join(' · ')}`, true) : null,
    actions(h(Button, { type: 'submit', color: 'primary', size: 'toolbar', disabled: pending || Object.keys(errors).length > 0 }, tr('save')),
      button(tr('fetchModels'), () => probe(true), { disabled: pending || Object.keys(probeErrors).length > 0 }),
      !model ? button(tr('testConnection'), () => probe(false), { disabled: pending || Object.keys(probeErrors).length > 0 }) : null,
      button(tr('cancel'), done, { disabled: pending })),
  );
}

function Records({ kind, state, tr, run, navigate }) {
  const [editing, setEditing] = useState(null), model = kind === 'models', records = state[kind];
  async function remove(item) {
    if (await invoke('confirm', { message: `${tr('deleteConfirm')} ${item.name}`, confirm: tr('confirmAction'), cancel: tr('cancel') }))
      await run(model ? 'remove-model' : 'remove-provider', { id: item.id });
  }
  return h(Group, null,
    h(Group.Header, { title: tr(kind), subtitle: tr(model ? 'modelsSub' : 'providersSub'),
      actions: button(tr(model ? 'addModel' : 'addProvider'), () => {
        if (model && !state.providers.length) { navigate('providers'); return; }
        setEditing({ item: null });
      }) }),
    state.credential_warning && !model ? note(state.credential_warning) : null,
    editing ? h(RecordForm, { key: editing.item?.id ?? 'new', item: editing.item, kind, state, tr, run, done: () => setEditing(null) }) :
      records.length ? h(Block, null, ...records.map(item => h(Row, {
        key: item.id, label: item.name, description: model ?
          `${item.model} · ${state.providers.find(provider => provider.id === item.provider_id)?.name ?? item.provider_id} · ${item.kernel}` :
          `${item.protocol} · ${item.base_url}`,
        control: actions(!model ? h('span', { className: 'text-xs text-secondary' }, tr(item.has_key ? 'keySaved' : 'noKey')) : null,
          button(tr('edit'), () => setEditing({ item })), button(tr('remove'), () => remove(item))),
      }))) : note(tr(model ? 'noModels' : 'noProviders')),
  );
}

function ClaudeSettings({ state, tr, run }) {
  return h(Group, null, h(Group.Header, { title: 'Claude', subtitle: tr('claudeAdaptiveHint') }),
    h(Block, null, h(Row, { label: tr('claudePersistentAdaptive'), description: tr('claudePersistentAdaptiveHint'),
      control: accessibility => h(Switch, { ...accessibility,
        checked: state.claude?.replace_persistent_with_adaptive === true,
        onChange: value => run('save-claude-settings', { replace_persistent_with_adaptive: value }).catch(() => {}),
      }) })));
}

function Instructions({ state, tr, run }) {
  const [scope, setScope] = useState('global'), [content, setContent] = useState(''), [saved, setSaved] = useState('');
  useEffect(() => {
    let current = true;
    invoke('read-instructions', { scope }).then(value => { if (current) { setContent(value.content); setSaved(value.content); } }).catch(() => {});
    return () => { current = false; };
  }, [scope]);
  async function changeScope(next) {
    if (content !== saved && !await invoke('confirm', { message: tr('unsavedConfirm'), confirm: tr('confirmAction'), cancel: tr('cancel') })) return;
    setScope(next);
  }
  return h(Group, null, h(Group.Header, { title: tr('instructions'), subtitle: tr('instructionsSub') }),
    h(Block, null, h(Row, { label: 'analyze-confirm-develop', description: tr('workflowOptInHint'),
      control: accessibility => h(Switch, { ...accessibility,
        checked: state.ui_preferences?.analyze_confirm_develop === true,
        onChange: value => run('save-ui-preferences', { analyze_confirm_develop: value }).catch(() => {}),
      }) })),
    h(Block, null, h(Row, { label: tr('scope'), control: choice([['global', tr('global')], ...kernels], scope, changeScope) }),
      h(Field, { label: tr('markdown'), name: 'instructions', value: content, setValue: setContent, type: 'textarea' })),
    actions(button(tr('save'), async () => { await run('save-instructions', { scope, content }); setSaved(content); }),
      button(tr('clearInstructions'), async () => {
        if (await invoke('confirm', { message: tr('deleteConfirm'), confirm: tr('confirmAction'), cancel: tr('cancel') })) {
          await run('save-instructions', { scope, content: '' }); setContent(''); setSaved('');
        }
      })), note(tr('nextTurn')));
}

function Accounts({ state, tr, run }) {
  const [provider, setProvider] = useState('codex'), [pool, setPool] = useState({ files: [], pending: [], strategy: 'round-robin' });
  const [error, setError] = useState(''), running = state.gateway?.state === 'running';
  useEffect(() => {
    if (!running) return;
    let cancelled = false, timer;
    async function load() {
      try {
        const [accounts, pending, strategy] = await Promise.all([invoke('proxy-accounts'), invoke('proxy-oauth-pending'), invoke('proxy-routing-strategy')]);
        if (cancelled) return;
        setPool({ files: accounts.files ?? [], pending, strategy: strategy.strategy ?? strategy });
        for (const flow of pending) await invoke('proxy-oauth-status', { state: flow.state });
        if (!cancelled && pending.length) timer = setTimeout(load, 1600);
      } catch (error) { if (!cancelled) setError(error.message); }
    }
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [running, state]);
  return h(Group, null, h(Group.Header, { title: tr('accounts'), subtitle: tr('accountsSub') }),
    !running ? actions(note(tr('oauthNotRunning')), button(tr('start'), () => run('start-proxy'))) :
      h(React.Fragment, null,
        h(Block, null, h(Row, { label: tr('oauthProvider'), control: choice(oauthProviders.map(([id, key]) => [id, tr(key)]), provider, setProvider) }),
          h(Row, { label: tr('poolStrategy'), control: choice([['round-robin', tr('poolRoundRobin')], ['weighted-round-robin', tr('poolWeighted')], ['fill-first', tr('poolFillFirst')]], pool.strategy, strategy => run('proxy-routing-strategy-save', { strategy })) })),
        actions(button(tr('addOAuthAccount'), () => run('proxy-oauth-start', { provider })), button(tr('oauthRefreshAll'), () => run('proxy-account-refresh-all')),
          button(tr('connectGatewayProvider'), () => run('connect-gateway-provider'))),
        ...pool.pending.map(flow => h(Block, { key: flow.state }, h(Row, { label: tr('oauthWaiting'), description: `${flow.provider}${flow.user_code ? ` · ${flow.user_code}` : ''}`,
          control: button(tr('oauthCancel'), () => run('proxy-oauth-cancel', { state: flow.state })) }))),
        pool.files.length ? h(Block, null, ...pool.files.map(account => h(Row, {
          key: account.name, label: account.email || account.name, description: `${account.provider} · ${account.status ?? ''}`,
          control: actions(
            pool.strategy === 'weighted-round-robin' ? h(Input, { type: 'number', min: 1, max: 1000000, defaultValue: account.weight ?? 1, 'aria-label': tr('accountWeight'),
              onBlur: event => { const weight = Number(event.target.value); if (Number.isInteger(weight) && weight >= 1 && weight <= 1000000 && weight !== account.weight) run('proxy-account-weight', { name: account.name, weight }).catch(() => {}); } }) : null,
            button(tr('oauthRefresh'), () => run('proxy-account-refresh', { name: account.name })),
            button(tr(account.disabled ? 'oauthEnable' : 'oauthDisable'), () => run('proxy-account-status', { name: account.name, disabled: !account.disabled })),
            button(tr('oauthDelete'), async () => {
              if (await invoke('confirm', { message: tr('oauthDeleteConfirm'), confirm: tr('confirmAction'), cancel: tr('cancel') }))
                await run('proxy-account-delete', { name: account.name, auth_index: account.auth_index });
            })),
        }))) : note(tr('noOAuthAccounts'))), error ? note(error, true) : null);
}

function Runtime({ state, tr, run }) {
  const [port, setPort] = useState(state.gateway?.port ?? state.proxy.port), [config, setConfig] = useState(null);
  const [repairing, setRepairing] = useState(false), [repair, setRepair] = useState(state.history_repair);
  const status = state.gateway?.state ?? 'stopped', stopped = ['stopped', 'failed'].includes(status);
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535;
  return h(Group, null, h(Group.Header, { title: tr('runtime'), subtitle: tr('runtimeSub') }),
    h(Block, null, ...[['backend', state.backend?.path], ['sharedHistory', state.home], ['isolatedConfig', state.config_file], ['acceleration', state.gpu?.gpu_compositing], ['kernelTools', state.kernels.join(' · ')]]
      .map(([key, value]) => h(Row, { key, label: tr(key), description: value, control: null }))),
    h(Block, null, h(Row, { label: tr('repairSharedHistory'), description: tr('repairSharedHistoryHint'),
      control: button(tr(repairing ? 'repairingHistory' : 'repairSharedHistory'), async () => {
        setRepairing(true);
        try { setRepair(await run('repair-shared-history')); }
        catch { /* The settings page renders the operation error. */ }
        finally { setRepairing(false); }
      }, { disabled: repairing }) })),
    repair?.failed ? note(tr('historyRepairFailed'), true) : repair ? note(
      tr('historyRepairResult').replace('{files}', String(repair.files_repaired))
        .replace('{rows}', String(repair.database_rows_repaired)).replace('{busy}', String(repair.busy))) : null,
    h(Block, null, h(Row, { label: tr('gateway'), description: tr(status), control: button(tr(status === 'running' ? 'stop' : 'start'), () => run(status === 'running' ? 'stop-proxy' : 'start-proxy')) }),
      h(Field, { label: tr('gatewayPort'), name: 'proxy-port', value: port, setValue: setPort, type: 'number',
        min: 1, max: 65535, step: 1, disabled: !stopped, error: validPort ? undefined : tr('invalidPort'),
        description: stopped ? undefined : tr('gatewayStopHint') })),
    !stopped ? note(tr('gatewayStopHint')) : null,
    actions(button(tr('save'), () => run('save-proxy-port', { port: Number(port) }), { disabled: !stopped || !validPort }),
      button(tr('proxyConfig'), async () => setConfig((await invoke('read-proxy-config')).content))),
    config != null ? h(React.Fragment, null, h(Block, null, h(Field, { label: tr('proxyConfig'), name: 'proxy-config', value: config, setValue: setConfig, type: 'textarea' })),
      button(tr('saveProxy'), async () => { await run('save-proxy-config', { content: config }); setConfig(null); }, { disabled: !stopped })) : null);
}

function DeveloperSettings({state,tr,run}) {
  const settings=state.developer;
  const enabled=settings.compaction_protocol_override_enabled;
  const options=[['google','Google'],['anthropic','Anthropic'],['responses','Responses'],['chat','Chat']];
  const protocol=options.find(([value])=>value===settings.compaction_protocol_override)[1];
  const save=changes=>run('save-developer-settings',{...settings,...changes});
  const label=enabled?tr('compactionProtocolOn').replace('{protocol}',protocol):tr('compactionProtocolOff');
  return h(Group,null,h(Group.Header,{title:tr('developer'),subtitle:tr('compactionProtocolHint')}),
    h(Block,null,h(Row,{label,control:accessibility=>h('div',{className:'flex items-center gap-2','data-compaction-protocol':true},
      h(Switch,{...accessibility,checked:enabled,onChange:value=>save({compaction_protocol_override_enabled:value}).catch(()=>{})}),
      enabled?choice(options,settings.compaction_protocol_override,value=>save({compaction_protocol_override:value})):null)})),
    h(Group.Header,{title:tr('auxiliaryModels'),subtitle:tr('auxiliaryHint')}),
    h(Block,null,...Object.entries(settings.auxiliary_models??{}).map(([task,policy])=>
      h(Row,{key:task,label:tr(`task_${task}`),description:policy.enabled?tr('auxiliaryCustom'):tr('auxiliaryFollow'),
        control:accessibility=>h('div',{className:'flex items-center gap-2','data-auxiliary-task':task},
          h(Switch,{...accessibility,checked:policy.enabled,onChange:enabled=>save({auxiliary_models:{
            ...settings.auxiliary_models,[task]:{...policy,enabled},
          }}).catch(()=>{})}),
          policy.enabled?choice([['',tr('chooseModel')],...(state.selectable_models??[]).map(model=>[model.id,model.name])],
            policy.model_id,model_id=>save({auxiliary_models:{...settings.auxiliary_models,[task]:{...policy,model_id}}})):null)}))));
}

export function AxhubSettings() {
  const tr = useLocale(), [page, setPage] = useState('providers'), [state, setState] = useState(null);
  const [error, setError] = useState(''), [pending, setPending] = useState(false), alive = useRef(true), version = useRef(null);
  const refresh = useCallback(async () => { const next = await invoke('state'); if (alive.current) setState(next); }, []);
  useEffect(() => {
    alive.current = true;
    refresh().catch(error => setError(error.message));
    const unsubscribe = window.axhubBridge.subscribe(() => refresh().catch(error => setError(error.message)));
    return () => { alive.current = false; unsubscribe(); };
  }, [refresh]);
  useEffect(() => { if (version.current) return bindAfterHours(version.current, version.current.parentElement); }, [state?.version]);
  async function run(action, data) {
    setPending(true); setError('');
    try { const result = await invoke(action, data); await refresh(); return result; }
    catch (error) { if (alive.current) setError(error.message); throw error; }
    finally { if (alive.current) setPending(false); }
  }
  return h(Section, { title: 'AXHub', subtitle: tr('runtimeSub'), 'data-axhub-settings': true, children: [
    h('nav', { key: 'tabs', className: 'flex flex-wrap gap-2', 'aria-label': 'AXHub' }, ...categories.map(category =>
      button(tr(category), () => setPage(category), { key: category, color: page === category ? 'primary' : 'secondary', 'aria-pressed': page === category }))),
    error ? h('div', { key: 'error' }, note(error, true)) : null,
    h('div', { key: page, 'aria-busy': pending }, state == null ? note(tr('starting')) :
      page === 'providers' || page === 'models' ? h(Records, { kind: page, state, tr, run, navigate: setPage }) :
      page === 'imageGeneration' ? h(React.Fragment,null,
        h('details', { className: 'axhub-legacy-image-settings', open: state.image_generation?.enabled || undefined },
          h('summary', { className: 'cursor-pointer text-sm text-secondary' }, tr('mediaLegacyImage')),
          h(LegacyImageGeneration, { state, tr, run })),
        h(MediaProviders,{kind:'image',state,tr,run})) :
      page === 'videoGeneration' ? h(MediaProviders,{kind:'video',state,tr,run}) :
      page === 'modelOrder' ? h(ModelOrder,{state,tr,run}) :
      page === 'claude' ? h(ClaudeSettings,{state,tr,run}) :
      page === 'developer' ? h(DeveloperSettings,{state,tr,run}) :
      page === 'builtins' ? h(BuiltinProviderSettings, { tr }) :
      page === 'about' ? h(About, { state, tr }) :
        page === 'instructions' ? h(Instructions, { state, tr, run }) : page === 'accounts' ? h(Accounts, { state, tr, run }) : h(Runtime, { state, tr, run })),
    h('div', { key: 'version', className: 'flex items-center gap-1 text-xs text-secondary' },
      h('span', { ref: version }, `AXHub ${state?.version ?? ''}`), ' · ',
      h('a', { href: 'https://github.com/Alunixa-Code/AXHub', className: 'underline hover:text-primary',
        onClick: event => { event.preventDefault(); invoke('open-about-link', { kind: 'repository' }).catch(() => {}); } }, 'GitHub')),
  ] });
}
