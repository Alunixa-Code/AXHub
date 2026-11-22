import { localeFor, translator } from './i18n.js';
import { activeLocalThread } from './thread-route.js';
import { bindAfterHours } from './after-hours.js';
import { mountComposerRoute } from './composer-route.js';
import { normalizeBaseUrl, providerErrors, modelErrors, recommendRoute, modelId } from './form-logic.js';

const mountId='axhub-settings-mount';
let open=()=>{}, close=()=>{};
function currentLanguage(){return localeFor(document.documentElement?.lang||navigator.language||'en');}
function threadId(){return activeLocalThread(document.documentElement.dataset.axhubThread,window.location);}
function start(){
  if(!window.axhubBridge||document.getElementById(mountId)||!document.body)return false;
  const t=translator(currentLanguage());
  const root=document.createElement('div');root.id=mountId;
  const button=document.createElement('button');
  button.type='button';button.setAttribute('aria-label',t('settings'));button.title=t('settings');
  button.className='axhub-launch';
  button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm9 4.5v-2.2l-2.2-.5a7.2 7.2 0 0 0-.6-1.4l1.2-1.9-1.6-1.6-1.9 1.2a7.2 7.2 0 0 0-1.4-.6L14 3.9h-2.2l-.5 2.2a7.2 7.2 0 0 0-1.4.6L8 5.5 6.4 7.1l1.2 1.9a7.2 7.2 0 0 0-.6 1.4l-2.2.5v2.2l2.2.5a7.2 7.2 0 0 0 .6 1.4l-1.2 1.9L8 18.5l1.9-1.2a7.2 7.2 0 0 0 1.4.6l.5 2.2H14l.5-2.2a7.2 7.2 0 0 0 1.4-.6l1.9 1.2 1.6-1.6-1.2-1.9a7.2 7.2 0 0 0 .6-1.4l2.2-.5Z" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"/></svg>';
  root.appendChild(button);document.body.appendChild(root);
  button.addEventListener('click',()=>open());
  const sync=()=>{
    const label=translator(currentLanguage());
    button.title=label('settings');button.setAttribute('aria-label',label('settings'));
  };
  const watch=new MutationObserver(sync);
  watch.observe(document.documentElement,{attributes:true,attributeFilter:['lang','data-axhub-thread']});
  window.addEventListener('popstate',sync);window.addEventListener('hashchange',sync);sync();
  window.axhubBridge.subscribe(()=>{const panel=document.querySelector('.axhub-panel[open]');if(panel)panel.dispatchEvent(new Event('axhub-refresh'));});
  mountComposerRoute();
  return true;
}
if(!start()){
  const observer=new MutationObserver(()=>{if(start())observer.disconnect();});
  observer.observe(document.documentElement,{childList:true,subtree:true});
}

document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-axhub-open]');
  if(button){event.preventDefault();open();return;}
  if(event.target.classList?.contains('axhub-backdrop'))close();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector('.axhub-after-hours[open]'))close();});

open=async(initialPage='providers')=>{
  if(document.querySelector('.axhub-panel[open]'))return;
  const previousFocus=document.activeElement;
  const backdrop=document.createElement('div');backdrop.className='axhub-backdrop';
  const panel=document.createElement('section');panel.className='axhub-panel';panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label','AXHub settings');panel.setAttribute('open','');
  backdrop.appendChild(panel);document.body.appendChild(backdrop);
  let page=initialPage,state=null,locale=currentLanguage();
  let dirtyCheck=()=>false,saving=false,confirming=false,formPending=false;
  const tr=key=>translator(locale)(key);
  const confirmChange=message=>window.axhubBridge.invoke('confirm',{message,confirm:tr('confirmAction'),cancel:tr('cancel')});
  const allowDiscard=async()=>!dirtyCheck()||await confirmChange(tr('unsavedConfirm'));
  function track(container){
    const values=()=>JSON.stringify([...container.querySelectorAll('input,select,textarea')].map(el=>[el.name,el.type==='checkbox'?el.checked:el.value]));
    const original=values();dirtyCheck=()=>container.isConnected&&values()!==original;
  }
  const text=(tag,value,cls)=>{const el=document.createElement(tag);if(value!=null)el.textContent=value;if(cls)el.className=cls;return el;};
  const field=(label,name,value='',type='text',placeholder='')=>{
    const wrap=text('label',null,'axhub-field');wrap.appendChild(text('span',label));
    const input=document.createElement(type==='textarea'?'textarea':'input');
    if(type!=='textarea')input.type=type;input.name=name;
    if(value!=null)input.value=String(value);if(placeholder)input.placeholder=placeholder;
    wrap.appendChild(input);return wrap;
  };
  const select=(label,name,options,current)=>{
    const wrap=text('label',null,'axhub-field');wrap.appendChild(text('span',label));
    const input=document.createElement('select');input.name=name;
    for(const [value,title] of options){const option=text('option',title);option.value=value;input.appendChild(option);}
    if(current!=null)input.value=current;wrap.appendChild(input);return wrap;
  };
  const action=(label,callback,kind='')=>{const button=text('button',label,`axhub-button ${kind}`);button.type='button';button.addEventListener('click',callback);return button;};
  const header=document.createElement('header');header.className='axhub-head';
  const brand=text('div',null,'axhub-brand');brand.appendChild(text('span','A','axhub-monogram'));const brandCopy=text('div');brandCopy.appendChild(text('strong','AXHub'));brandCopy.appendChild(text('small',tr('settings')));brand.appendChild(brandCopy);header.appendChild(brand);
  const closeButton=action('×',()=>close(),'axhub-close axhub-icon-button');closeButton.setAttribute('aria-label',tr('close'));header.appendChild(closeButton);panel.appendChild(header);
  const layout=document.createElement('div');layout.className='axhub-layout';panel.appendChild(layout);
  const sidebar=document.createElement('nav');sidebar.className='axhub-sidebar';sidebar.setAttribute('aria-label',tr('settings'));layout.appendChild(sidebar);
  const content=document.createElement('main');content.className='axhub-content';layout.appendChild(content);
  close=()=>backdrop.remove();
  const categories=[['providers','◈'],['models','⌘'],['instructions','¶'],['accounts','♙'],['runtime','◉']];
  function drawNav(){
    sidebar.replaceChildren(text('div',tr('settings'),'axhub-nav-label'));
    for(const [key,symbol] of categories){const button=text('button',null,`axhub-nav-item${page===key?' active':''}`);button.type='button';button.setAttribute('aria-current',page===key?'page':'false');button.appendChild(text('span',symbol,'axhub-nav-glyph'));button.appendChild(text('span',tr(key)));button.addEventListener('click',async()=>{if(key===page||!await allowDiscard())return;dirtyCheck=()=>false;page=key;draw();});sidebar.appendChild(button);}
    const language=document.createElement('label');language.className='axhub-language';language.appendChild(text('span','◉', 'axhub-nav-glyph'));language.appendChild(text('span',tr('followLanguage')));
    const chosen=select('','locale',[['en','English'],['zh-CN','简体中文'],['zh-TW','繁體中文'],['ja','日本語'],['ko','한국어'],['es','Español'],['fr','Français'],['de','Deutsch']],locale);
    const input=chosen.querySelector('select');input.setAttribute('aria-label',tr('followLanguage'));input.addEventListener('change',async()=>{if(!await allowDiscard()){input.value=locale;return;}dirtyCheck=()=>false;locale=localeFor(input.value);draw();});language.appendChild(input);sidebar.appendChild(language);
    const mark=text('div','AXHub  ·  0.1','axhub-build');
    bindAfterHours(mark,panel);
    sidebar.appendChild(mark);
  }
  function card(title,description){const result=document.createElement('div');result.className='axhub-title-block';result.appendChild(text('h1',title));result.appendChild(text('p',description));return result;}
  function toast(message){panel.querySelector('.axhub-toast')?.remove();const item=text('div',message,'axhub-toast');item.setAttribute('role','status');panel.appendChild(item);setTimeout(()=>item.remove(),6000);}
  async function operation(name,data={}){
    saving=true;
    try{const response=await window.axhubBridge.invoke(name,data);dirtyCheck=()=>false;state=await window.axhubBridge.invoke('state');await draw();return response;}
    catch(error){toast(error.message);return null;}
    finally{saving=false;}
  }
  function empty(message){content.appendChild(text('div',message,'axhub-empty'));}
  function validateForm(form,save,validator){
    const hint=text('div',null,'axhub-validation');hint.setAttribute('aria-live','polite');form.appendChild(hint);
    const validate=()=>{
      const values=Object.fromEntries(new FormData(form));
      const errors=validator(values);
      for(const control of form.querySelectorAll('input,select,textarea')){
        control.setAttribute('aria-invalid',errors[control.name]?'true':'false');
        control.setCustomValidity?.(errors[control.name]?tr(errors[control.name]):'');
      }
      hint.textContent=[...new Set(Object.values(errors))].map(tr).join(' · ');
      save.disabled=Object.keys(errors).length>0;
      return values;
    };
    form.addEventListener('input',validate);form.addEventListener('change',validate);validate();return validate;
  }
  async function providerForm(item=null){
    if(!await allowDiscard())return;
    content.querySelector('.axhub-form')?.remove();
    content.querySelector('.axhub-edit-footer')?.remove();
    content.querySelector('.axhub-connection-result')?.remove();
    const p=item??{id:'',name:'',base_url:'https://api.example.com/v1',protocol:'responses'};
    const form=document.createElement('form');form.className='axhub-form';form.appendChild(field(tr('id'),'id',p.id));
    form.appendChild(field(tr('name'),'name',p.name));form.appendChild(field(tr('baseUrl'),'base_url',p.base_url));
    form.appendChild(select(tr('protocol'),'protocol',[
      ['responses','OpenAI Responses'],['chat_completions','Chat Completions'],['anthropic_messages','Anthropic Messages'],['gemini_native','Gemini Native'],
    ],p.protocol));
    const api=field(tr('apiKey'),'api_key','','password',p.has_key?tr('keySaved'):'');form.appendChild(api);
    const headers=field(tr('headers'),'headers',JSON.stringify(p.headers??{},null,2),'textarea');form.appendChild(headers);
    const urlHint=text('p',null,'axhub-hint');form.appendChild(urlHint);
    function normalizeUrl(){
      try{
        const original=form.elements.base_url.value;
        const normalized=normalizeBaseUrl(original,form.elements.protocol.value);
        urlHint.textContent=normalized===original?`${tr('requestBase')}: ${normalized}`:`${tr('normalizedUrl')}: ${normalized}`;
      }catch{urlHint.textContent=tr('invalidUrl');}
    }
    form.elements.base_url.addEventListener('input',normalizeUrl);
    form.elements.base_url.addEventListener('blur',()=>{
      try{form.elements.base_url.value=normalizeBaseUrl(form.elements.base_url.value,form.elements.protocol.value);}catch{}
      form.dispatchEvent(new Event('input'));normalizeUrl();
    });
    form.elements.protocol.addEventListener('change',normalizeUrl);normalizeUrl();
    form.addEventListener('submit',async event=>{
      event.preventDefault();const values=Object.fromEntries(new FormData(form));
      if(Object.keys(providerErrors(values)).length)return;
      try{
        values.base_url=normalizeBaseUrl(values.base_url,values.protocol);
        values.headers=JSON.parse(values.headers||'{}');
        save.disabled=true;
        if(await operation('save-provider',values))toast(tr('saved'));else save.disabled=false;
      }catch(error){toast(error.message);save.disabled=false;}
    });
    content.appendChild(form);
    const footer=text('div',null,'axhub-form-footer axhub-edit-footer');
    const save=action(tr('save'),()=>form.requestSubmit(),'primary');
    const result=text('p',null,'axhub-connection-result');result.setAttribute('role','status');
    const probe=async(fetchModels,button)=>{
      if(!form.elements.base_url.value.trim())return;
      button.disabled=true;formPending=true;result.textContent=tr('testingConnection');
      try{
        const values=Object.fromEntries(new FormData(form));
        values.headers=JSON.parse(values.headers||'{}');
        const response=await window.axhubBridge.invoke(fetchModels?'fetch-models':'test-provider',values);
        if(!form.isConnected)return;
        result.textContent=`${tr('connected')} · ${response.latency_ms} ms · ${response.models.length} ${tr('availableModels')}`;
        result.classList.remove('error');
        if(fetchModels){fetchedModels[p.id||values.id]=response.models;result.textContent+=`\n${response.models.slice(0,30).join(' · ')}`;}
      }catch(error){result.textContent=error.message;result.classList.add('error');}
      finally{button.disabled=false;formPending=false;}
    };
    const test=action(tr('testConnection'),()=>probe(false,test),'quiet');
    const fetchButton=action(tr('fetchModels'),()=>probe(true,fetchButton),'quiet');
    footer.append(save,test,fetchButton,action(tr('cancel'),async()=>{if(await allowDiscard()){dirtyCheck=()=>false;draw();}},'quiet'));
    content.append(footer,result);
    validateForm(form,save,providerErrors);track(form);
    form.elements.id.readOnly=Boolean(item);
    form.querySelector('input:not([readonly])')?.focus();
  }
  const fetchedModels={};
  async function modelForm(item=null){
    if(!await allowDiscard())return;
    content.querySelector('.axhub-form')?.remove();
    content.querySelector('.axhub-edit-footer')?.remove();
    const m=item??{id:'',name:'',provider_id:'',model:'',kernel:'codex',max_output_tokens:8192};
    const form=document.createElement('form');form.className='axhub-form';
    form.appendChild(field(tr('id'),'id',m.id));form.appendChild(field(tr('name'),'name',m.name));form.appendChild(field(tr('upstreamModel'),'model',m.model));
    form.appendChild(select(tr('provider'),'provider_id',[['',tr('chooseProvider')],...state.providers.map(p=>[p.id,p.name])],m.provider_id));
    form.appendChild(select(tr('kernel'),'kernel',[['codex','Codex'],['claude','Claude-compatible'],['dsh','DSH Minimal'],['custom','Custom']],m.kernel));
    form.appendChild(field(tr('effort'),'reasoning_effort',m.reasoning_effort??''));
    form.appendChild(field(tr('thinkingBudget'),'thinking_budget',m.thinking_budget??'','number'));
    form.appendChild(field(tr('outputTokens'),'max_output_tokens',m.max_output_tokens??8192,'number'));
    form.appendChild(field(tr('customPrompt'),'custom_prompt',m.custom_prompt??'','textarea'));
    const checkbox=field(tr('makeDefault'),'default');checkbox.querySelector('input').type='checkbox';checkbox.querySelector('input').checked=state.default_model===m.id||!state.default_model;
    form.appendChild(checkbox);
    const recommendation=text('p',null,'axhub-route-hint');recommendation.setAttribute('role','status');form.appendChild(recommendation);
    const modelList=text('div',null,'axhub-model-options');form.appendChild(modelList);
    const fetchButton=action(tr('fetchModels'),async()=>{
      const provider=state.providers.find(p=>p.id===form.elements.provider_id.value);if(!provider)return;
      fetchButton.disabled=true;
      try{const result=await window.axhubBridge.invoke('fetch-models',{id:provider.id});fetchedModels[provider.id]=result.models;populate();}
      catch(error){toast(error.message);}
      finally{fetchButton.disabled=false;}
    },'quiet');
    function recommend(){
      const provider=state.providers.find(p=>p.id===form.elements.provider_id.value);
      if(!provider){recommendation.textContent=tr('chooseProvider');fetchButton.disabled=true;return;}
      fetchButton.disabled=false;
      const suggested=recommendRoute(form.elements.model.value,provider);
      recommendation.textContent=`${tr('protocol')}: ${provider.protocol} · ${tr('recommendedKernel')}: ${suggested.kernel}`;
      recommendation.classList.toggle('warning',suggested.protocol!==provider.protocol);
      if(suggested.protocol!==provider.protocol)recommendation.textContent+=`\n${tr('protocolMismatch')} ${suggested.protocol}`;
    }
    const editProtocol=action(tr('editProviderProtocol'),()=>{
      const provider=state.providers.find(p=>p.id===form.elements.provider_id.value);
      if(provider)providerForm(provider);
    },'quiet small');
    form.appendChild(editProtocol);
    let autoId=!item,autoName=!item,autoKernel=!item;
    form.elements.id.addEventListener('input',()=>{autoId=false;});
    form.elements.name.addEventListener('input',()=>{autoName=false;});
    form.elements.kernel.addEventListener('change',()=>{autoKernel=false;});
    function syncModel(){
      const upstream=form.elements.model.value.trim();
      if(autoId)form.elements.id.value=upstream?modelId(form.elements.provider_id.value,upstream):'';
      if(autoName)form.elements.name.value=upstream;
      if(autoKernel)form.elements.kernel.value=recommendRoute(upstream,state.providers.find(p=>p.id===form.elements.provider_id.value)).kernel;
      recommend();
    }
    function populate(){
      modelList.replaceChildren();
      const providerId=form.elements.provider_id.value;
      const models=fetchedModels[providerId]??state.available_models?.[providerId]??[];
      if(models.length)modelList.appendChild(text('p',tr('selectOrType'),'axhub-hint'));
      for(const upstream of models){
        const label=text('label',null,'axhub-model-option');const input=document.createElement('input');input.type='checkbox';input.name='catalog_model';input.value=upstream;input.disabled=Boolean(item);
        input.addEventListener('change',()=>{
          if(input.checked&&!form.elements.model.value){form.elements.model.value=upstream;syncModel();}
          validate();
        });
        label.append(input,text('span',upstream));modelList.appendChild(label);
      }
      syncModel();validate();
    }
    form.elements.model.addEventListener('input',syncModel);
    form.elements.provider_id.addEventListener('change',populate);
    form.addEventListener('submit',async event=>{
      event.preventDefault();const values=Object.fromEntries(new FormData(form));
      if(Object.keys(modelErrors(values,state.providers)).length)return;
      const provider=state.providers.find(p=>p.id===values.provider_id);
      if(recommendRoute(values.model,provider).protocol!==provider.protocol&&!await confirmChange(tr('protocolMismatchConfirm')))return;
      values.default=form.querySelector('[name=default]').checked;
      const choices=item?[]:[...form.querySelectorAll('[name=catalog_model]:checked')].map(input=>input.value);
      save.disabled=true;saving=true;
      try{
        const upstreams=[...new Set([values.model,...choices])];
        for(const [index,upstream] of upstreams.entries())await window.axhubBridge.invoke('save-model',{
          ...values,model:upstream,id:index===0?values.id:modelId(values.provider_id,upstream),
          name:index===0?values.name:upstream,default:index===0&&values.default,
        });
        dirtyCheck=()=>false;await draw();toast(tr('saved'));
      }catch(error){toast(error.message);save.disabled=false;}
      finally{saving=false;}
    });
    content.appendChild(form);const footer=text('div',null,'axhub-form-footer axhub-edit-footer');
    const save=action(tr('save'),()=>form.requestSubmit(),'primary');
    footer.append(save,fetchButton,action(tr('cancel'),async()=>{if(await allowDiscard()){dirtyCheck=()=>false;draw();}},'quiet'));content.appendChild(footer);
    const validate=validateForm(form,save,values=>modelErrors(values,state.providers));
    populate();track(form);
    form.elements.id.readOnly=Boolean(item);
    form.querySelector('input:not([readonly])')?.focus();
  }
  function renderProviders(){
    content.appendChild(card(tr('providersTitle'),tr('providersSub')));
    if(state.credential_warning)content.appendChild(text('p',state.credential_warning,'axhub-hint'));
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('providers'),'axhub-eyebrow'));heading.appendChild(action(tr('addProvider'),()=>providerForm(),'primary small'));content.appendChild(heading);
    if(!state.providers.length)return empty(tr('noProviders'));
    for(const provider of state.providers){const row=text('div',null,'axhub-row');const marker=text('span','●','axhub-status-dot');const details=text('div',null,'axhub-row-main');details.appendChild(text('strong',provider.name));details.appendChild(text('small',`${provider.protocol.replaceAll('_',' ')}   ·   ${provider.base_url}`));const key=text('span',provider.has_key?tr('keySaved'):tr('noKey'),`axhub-key-status${provider.has_key?' saved':''}`);const actions=text('div',null,'axhub-row-actions');actions.appendChild(action(tr('edit'),()=>providerForm(provider),'quiet small'));actions.appendChild(action(tr('remove'),async()=>{
      const references=state.models.filter(model=>model.provider_id===provider.id);
      if(references.length){toast(`${tr('providerInUse')}: ${references.map(model=>model.name).join(', ')}`);return;}
      if(await confirmChange(`${tr('deleteConfirm')} ${provider.name}`))await operation('remove-provider',{id:provider.id});
    },'quiet small'));row.append(marker,details,key,actions);content.appendChild(row);}
  }
  function renderModels(){
    content.appendChild(card(tr('modelsTitle'),tr('modelsSub')));
    content.appendChild(text('p',tr('composerSwitchHint'),'axhub-hint'));
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('models'),'axhub-eyebrow'));heading.appendChild(action(tr('addModel'),()=>{if(!state.providers.length){page='providers';draw();return;}modelForm();},'primary small'));content.appendChild(heading);
    if(!state.models.length)return empty(tr('noModels'));
    for(const model of state.models){const row=text('div',null,'axhub-row');row.appendChild(text('span',model.id===state.default_model?'✳':'◇','axhub-model-mark'));const details=text('div',null,'axhub-row-main');details.appendChild(text('strong',model.name));details.appendChild(text('small',`${model.model}   ·   ${model.kernel}   ·   ${state.providers.find(p=>p.id===model.provider_id)?.name??model.provider_id}`));const actions=text('div',null,'axhub-row-actions');actions.appendChild(action(tr('edit'),()=>modelForm(model),'quiet small'));actions.appendChild(action(tr('remove'),async()=>{if(await confirmChange(`${tr('deleteConfirm')} ${model.name}`))await operation('remove-model',{id:model.id});},'quiet small'));row.append(details,actions);content.appendChild(row);}
  }
  function renderInstructions(){
    content.appendChild(card(tr('instructionsTitle'),tr('instructionsSub')));
    const scope=select(tr('scope'),'scope',[['global',tr('global')],['codex','Codex'],['claude','Claude-compatible'],['dsh','DSH Minimal'],['custom','Custom']], 'global');content.appendChild(scope);
    const editor=field(tr('markdown'),'content','','textarea');editor.classList.add('axhub-instructions-editor');content.appendChild(editor);
    let previousScope='global';
    async function load(){
      const current=scope.querySelector('select').value;
      try{const result=await window.axhubBridge.invoke('read-instructions',{scope:current});if(!editor.isConnected||scope.querySelector('select').value!==current)return;editor.querySelector('textarea').value=result.content;previousScope=current;track(editor);}
      catch(error){toast(error.message);}
    }
    scope.querySelector('select').addEventListener('change',async()=>{
      if(!await allowDiscard()){scope.querySelector('select').value=previousScope;return;}
      dirtyCheck=()=>false;load();
    });load();
    const save=action(tr('save'),async()=>{if(await operation('save-instructions',{scope:scope.querySelector('select').value,content:editor.querySelector('textarea').value}))toast(tr('saved'));},'primary');
    const clear=action(tr('clearInstructions'),async()=>{
      if(await confirmChange(tr('deleteConfirm'))) {
        await operation('save-instructions',{scope:scope.querySelector('select').value,content:''});
      }
    },'quiet');
    const buttons=text('div',null,'axhub-form-footer');buttons.append(save,clear);
    content.appendChild(buttons);content.appendChild(text('p',tr('nextTurn'),'axhub-hint'));
  }
  async function renderRuntime(){
    content.appendChild(card(tr('runtimeTitle'),tr('runtimeSub')));
    const cards=[
      ['⌘',tr('backend'),state.backend?.path??'codex',tr('bundled')],
      ['◷',tr('sharedHistory'),state.home,'~/.codex/sessions'],
      ['◈',tr('isolatedConfig'),state.config_file,tr('axhubOnly')],
      ['◉',tr('acceleration'),state.gpu?.gpu_compositing??tr('offline'),'Electron'],
      ['⚒',tr('kernelTools'),(state.kernels??['codex','claude','dsh']).join(' · '),tr('native')],
    ];
    const grid=text('div',null,'axhub-runtime-grid');
    for(const [symbol,title,detail,tag]of cards){const card=text('article',null,'axhub-runtime-card');card.append(text('span',symbol,'axhub-runtime-symbol'),text('small',title),text('strong',detail),text('span',tag,'axhub-runtime-tag'));grid.appendChild(card);}
    content.appendChild(grid);
    const gatewayStatus=state.gateway?.state??'stopped';
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('gateway'),'axhub-eyebrow'));
    heading.appendChild(text('span',`${tr(gatewayStatus)}${state.gateway?.pid?`  ·  ${state.gateway.pid}`:''}`,`axhub-state ${gatewayStatus}`));content.appendChild(heading);
    const buttons=text('div',null,'axhub-form-footer');
    const port=field(tr('gatewayPort'),'proxy-port',state.gateway?.port??8317,'number');
    const portInput=port.querySelector('input');
    portInput.min='1024';portInput.max='65535';
    portInput.disabled=!['stopped','failed'].includes(gatewayStatus);
    content.appendChild(port);
    if(!portInput.disabled)buttons.appendChild(action(tr('save'),()=>operation('save-proxy-port',{port:portInput.value}),'quiet'));
    if(gatewayStatus==='running')buttons.appendChild(action(tr('stop'),()=>operation('stop-proxy'),'quiet'));
    else buttons.appendChild(action(tr('start'),()=>operation('start-proxy'),'primary'));
    buttons.appendChild(action(tr('proxyConfig'),async()=>{const cfg=await window.axhubBridge.invoke('read-proxy-config');const edit=field(tr('proxyConfig'),'proxy-config',cfg.content,'textarea');edit.classList.add('axhub-instructions-editor');const save=action(tr('saveProxy'),async()=>{await operation('save-proxy-config',{content:edit.querySelector('textarea').value});edit.remove();save.remove();},'primary');content.append(edit,save);},'quiet'));
    content.appendChild(buttons);
    const help=text('p',`AXHub ${state.version}    ·    ${tr('project')}    ·    ${state.home}`,'axhub-hint');content.appendChild(help);
  }
  const oauthProviders=[
    ['codex','providerCodex'],['claude','providerClaude'],['antigravity','providerAntigravity'],
    ['kimi','providerKimi'],['kimi-ai','providerKimiAi'],['xai','providerXai'],
    ['devin','providerDevin'],['meta','providerMeta'],
  ];
  const oauthProviderLabel=provider=>tr((oauthProviders.find(([id])=>id===provider)?.[1])??'oauthProvider');
  let oauthPollTimer=null;
  async function runAccountOperation(actionName,data,successKey){
    try {
      await window.axhubBridge.invoke(actionName,data);
      toast(tr(successKey));
      await draw();
    } catch (error) { toast(error.message||tr('accountOperationFailed')); }
  }
  async function renderAccounts(){
    content.appendChild(card(tr('accounts'),tr('accountsSub')));
    const revision=drawVersion;
    const gatewayStatus=state.gateway?.state??'stopped';
    if(gatewayStatus!=='running'){
      content.appendChild(text('p',tr('oauthNotRunning'),'axhub-hint'));
      content.appendChild(action(tr('start'),async()=>{
        try{await window.axhubBridge.invoke('start-proxy');await draw();}
        catch{toast(tr('oauthSignInFailed'));}
      },'primary'));
      return;
    }
    let accountResult,pending,strategy;
    try{
      [accountResult,pending,strategy]=await Promise.all([
        window.axhubBridge.invoke('proxy-accounts'),
        window.axhubBridge.invoke('proxy-oauth-pending'),
        window.axhubBridge.invoke('proxy-routing-strategy'),
      ]);
    }catch{
      content.appendChild(text('p',tr('oauthSignInFailed'),'axhub-hint'));
      return;
    }
    if(!panel.isConnected||page!=='accounts'||revision!==drawVersion)return;
    const actions=text('div',null,'axhub-section-heading');
    actions.appendChild(text('span',tr('accounts'),'axhub-eyebrow'));
    actions.appendChild(action(tr('oauthRefreshAll'),()=>runAccountOperation('proxy-account-refresh-all',{},'oauthRefreshDone'),'quiet small'));
    content.appendChild(actions);
    const login=text('section',null,'axhub-binding');
    login.appendChild(text('h2',tr('addOAuthAccount')));
    const loginRow=text('div',null,'axhub-binding-fields');
    const providerSelect=select(tr('oauthProvider'),'oauth-provider',oauthProviders.map(([id,key])=>[id,tr(key)]),'codex');
    loginRow.append(providerSelect,action(tr('addOAuthAccount'),async()=>{
      try{
        await window.axhubBridge.invoke('proxy-oauth-start',{provider:providerSelect.querySelector('select').value});
        toast(tr('oauthBrowserOpened'));
        await draw();
      }catch{toast(tr('oauthStartFailure'));}
    },'primary'));
    login.appendChild(loginRow);
    content.appendChild(login);
    const gatewayProvider=state.providers.find(provider=>provider.id==='axhub-gateway');
    const linkAction=action(gatewayProvider?tr('gatewayProviderExists'):tr('connectGatewayProvider'),async()=>{
      if(gatewayProvider){page='models';await draw();return;}
      try{
        await window.axhubBridge.invoke('connect-gateway-provider');
        toast(tr('gatewayProviderAdded'));
        page='models';await draw();
      }catch{toast(tr('accountOperationFailed'));}
    },gatewayProvider?'quiet':'primary');
    content.appendChild(linkAction);
    if(gatewayProvider)content.appendChild(text('p',`${tr('gatewayProviderKeyStored')} · ${gatewayProvider.base_url}`,'axhub-hint'));
    const routing=text('section',null,'axhub-binding');
    routing.appendChild(text('h2',tr('poolStrategy')));
    const routingRow=text('div',null,'axhub-binding-fields');
    const strategySelect=select(tr('poolStrategy'),'pool-strategy',[
      ['round-robin',tr('poolRoundRobin')],['weighted-round-robin',tr('poolWeighted')],['fill-first',tr('poolFillFirst')],
    ],strategy);
    routingRow.append(strategySelect,action(tr('savePoolStrategy'),()=>runAccountOperation(
      'proxy-routing-strategy-save',{strategy:strategySelect.querySelector('select').value},'poolStrategySaved'),'primary'));
    routing.append(routingRow,text('p',tr('poolStrategyHelp'),'axhub-hint'));
    content.appendChild(routing);
    if(pending.length){
      const pendingHeading=text('div',tr('oauthWaiting'),'axhub-eyebrow');
      content.appendChild(pendingHeading);
      for(const flow of pending){
        const row=text('div',null,'axhub-row');
        const details=text('div',null,'axhub-row-main');
        details.appendChild(text('strong',oauthProviderLabel(flow.provider)));
        const remaining=Math.max(0,Math.ceil(((flow.expiresAt??0)-Date.now())/1000));
        const expired=remaining===0;
        const guidance=flow.userCode?`${tr('oauthUserCode')}: ${flow.userCode}`
          :(flow.flow==='device'?tr('oauthBrowserWaiting'):tr('oauthWaiting'));
        details.appendChild(text('small',expired?tr('oauthSessionExpired'):`${guidance}${remaining?` · ${Math.ceil(remaining/60)} min`:''}`));
        row.append(details,action(tr('oauthCancel'),()=>runAccountOperation(
          'proxy-oauth-cancel',{state:flow.state},'oauthCancelled'),'quiet small'));
        content.appendChild(row);
      }
    }
    if(!accountResult.files.length)content.appendChild(text('div',tr('noOAuthAccounts'),'axhub-empty'));
    for(const account of accountResult.files){
      const row=text('div',null,'axhub-row');
      row.appendChild(text('span',account.disabled?'Ⅱ':'●',`axhub-status-dot${account.disabled?'':' saved'}`));
      const details=text('div',null,'axhub-row-main');
      details.appendChild(text('strong',account.email||account.name||oauthProviderLabel(account.provider)));
      details.appendChild(text('small',`${oauthProviderLabel(account.provider)} · ${account.status} · ${account.disabled?tr('oauthDisabled'):tr('oauthEnabled')}`));
      if(account.failed||account.success)details.appendChild(text('small',`${account.success} / ${account.failed}`));
      const buttons=text('div',null,'axhub-row-actions');
      if(strategy==='weighted-round-robin'){
        const weightWrap=field(tr('accountWeight'),'weight',Number.isInteger(account.weight)?account.weight:1,'number');
        const weightInput=weightWrap.querySelector('input');weightInput.min='1';weightInput.max='1000000';
        buttons.appendChild(weightWrap);
        buttons.appendChild(action(tr('save'),()=>runAccountOperation('proxy-account-weight',{
          name:account.name,weight:Number(weightInput.value),
        },'accountWeightSaved'),'quiet small'));
      }
      buttons.appendChild(action(tr('oauthRefresh'),()=>runAccountOperation('proxy-account-refresh',{name:account.name},'oauthRefreshDone'),'quiet small'));
      buttons.appendChild(action(account.disabled?tr('oauthEnable'):tr('oauthDisable'),()=>runAccountOperation('proxy-account-status',{name:account.name,disabled:!account.disabled},'oauthRefreshDone'),'quiet small'));
      buttons.appendChild(action(tr('oauthDelete'),async()=>{
        if(await confirmChange(tr('oauthDeleteConfirm')))await runAccountOperation('proxy-account-delete',{name:account.name,auth_index:account.auth_index},'oauthDeleteDone');
      },'quiet small'));
      row.append(details,buttons);content.appendChild(row);
    }
    clearTimeout(oauthPollTimer);
    if(pending.length){
      oauthPollTimer=setTimeout(async()=>{
        if(!panel.isConnected||page!=='accounts'||revision!==drawVersion)return;
        for(const flow of pending){
          try{
            const result=await window.axhubBridge.invoke('proxy-oauth-status',{state:flow.state});
            if(result.status==='ok'||result.status==='error'){
              toast(tr(result.status==='ok'?'oauthConnected':result.error==='cancelled'?'oauthCancelled':'oauthSignInFailed'));
              await draw();
              return;
            }
          }catch{}
        }
        if(panel.isConnected&&page==='accounts'&&revision===drawVersion)await renderAccountsPoll(revision);
      },1600);
    }
  }
  async function renderAccountsPoll(revision){
    if(!panel.isConnected||page!=='accounts'||revision!==drawVersion)return;
    let pending;
    try{pending=await window.axhubBridge.invoke('proxy-oauth-pending');}catch{return;}
    if(!pending.length)return;
    oauthPollTimer=setTimeout(async()=>{
      if(!panel.isConnected||page!=='accounts'||revision!==drawVersion)return;
      for(const flow of pending){
        try{
          const result=await window.axhubBridge.invoke('proxy-oauth-status',{state:flow.state});
          if(result.status==='ok'||result.status==='error'){
            toast(tr(result.status==='ok'?'oauthConnected':result.error==='cancelled'?'oauthCancelled':'oauthSignInFailed'));
            await draw();return;
          }
        }catch{}
      }
      await renderAccountsPoll(revision);
    },1600);
  }
  let drawVersion=0;
  async function draw(){
    if(!panel.isConnected)return;
    const revision=++drawVersion;
    panel.dir=document.documentElement.dir==='rtl'?'rtl':'ltr';
    panel.setAttribute('aria-label',tr('settings'));
    closeButton.setAttribute('aria-label',tr('close'));
    brandCopy.querySelector('small').textContent=tr('settings');
    dirtyCheck=()=>false;drawNav();content.replaceChildren();
    try {state=await window.axhubBridge.invoke('state');} catch (error){toast(error.message);return;}
    if(revision!==drawVersion||!panel.isConnected)return;
    await ({providers:renderProviders,models:renderModels,instructions:renderInstructions,accounts:renderAccounts,runtime:renderRuntime}[page]??renderProviders)();
    const main=panel.querySelector('.axhub-content');main.setAttribute('aria-busy','false');
  }
  const languageObserver=new MutationObserver(()=>{locale=currentLanguage();if(!dirtyCheck()&&!saving)draw();});
  languageObserver.observe(document.documentElement,{attributes:true,attributeFilter:['lang','dir','data-axhub-thread']});
  panel.addEventListener('axhub-refresh',()=>{if(!dirtyCheck()&&!saving&&!formPending&&!content.querySelector('.axhub-form'))draw();});
  panel.addEventListener('keydown',event=>{
    if(event.key!=='Tab'||panel.querySelector('dialog[open]'))return;
    const controls=[...panel.querySelectorAll('button,input,select,textarea')].filter(el=>!el.disabled&&!el.hidden&&el.getClientRects().length);
    const first=controls[0],last=controls.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  });
  close=async()=>{
    if(confirming||!backdrop.isConnected)return;
    confirming=true;
    try{if(!await allowDiscard())return;clearTimeout(oauthPollTimer);languageObserver.disconnect();backdrop.remove();previousFocus?.focus();}
    finally{confirming=false;}
  };
  await draw();
  closeButton.focus();
};
