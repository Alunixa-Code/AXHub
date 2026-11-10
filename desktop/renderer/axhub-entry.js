import { localeFor, translator } from './i18n.js';

const mountId='axhub-settings-mount';
let open=()=>{}, close=()=>{};
function currentLanguage(){return localeFor(document.documentElement?.lang||navigator.language||'en');}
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
  window.axhubBridge.subscribe(()=>{const panel=document.querySelector('.axhub-panel[open]');if(panel)panel.dispatchEvent(new Event('axhub-refresh'));});
  return true;
}
if(!start()){
  const observer=new MutationObserver(()=>{if(start())observer.disconnect();});
  observer.observe(document.documentElement,{childList:true,subtree:true});
}

document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-axhub-open]');
  if(button){event.preventDefault();open();return;}
  if(event.target.closest?.('.axhub-close')||event.target.classList?.contains('axhub-backdrop'))close();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape')close();});

open=async()=>{
  if(document.querySelector('.axhub-panel[open]'))return;
  const backdrop=document.createElement('div');backdrop.className='axhub-backdrop';
  const panel=document.createElement('section');panel.className='axhub-panel';panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label','AXHub settings');panel.setAttribute('open','');
  backdrop.appendChild(panel);document.body.appendChild(backdrop);
  let page='providers',state=null,locale=currentLanguage();
  const tr=key=>translator(locale)(key);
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
  const categories=[['providers','◈'],['models','⌘'],['instructions','¶'],['runtime','◉']];
  function drawNav(){
    sidebar.replaceChildren(text('div',tr('settings'),'axhub-nav-label'));
    for(const [key,symbol] of categories){const button=text('button',null,`axhub-nav-item${page===key?' active':''}`);button.type='button';button.appendChild(text('span',symbol,'axhub-nav-glyph'));button.appendChild(text('span',tr(key)));button.addEventListener('click',()=>{page=key;draw();});sidebar.appendChild(button);}
    const language=document.createElement('label');language.className='axhub-language';language.appendChild(text('span','◉', 'axhub-nav-glyph'));language.appendChild(text('span',tr('followLanguage')));
    const chosen=select('','locale',[['en','English'],['zh-CN','简体中文'],['zh-TW','繁體中文'],['ja','日本語'],['ko','한국어'],['es','Español'],['fr','Français'],['de','Deutsch']],locale);
    const input=chosen.querySelector('select');input.addEventListener('change',()=>{locale=localeFor(input.value);draw();});language.appendChild(input);sidebar.appendChild(language);
    sidebar.appendChild(text('div','BUILD  ·  01','axhub-build'));
  }
  function card(title,description){const result=document.createElement('div');result.className='axhub-title-block';result.appendChild(text('h1',title));result.appendChild(text('p',description));return result;}
  function toast(message){const item=text('div',message,'axhub-toast');panel.appendChild(item);setTimeout(()=>item.remove(),2200);}
  async function operation(name,data={}){
    try{const response=await window.axhubBridge.invoke(name,data);state=await window.axhubBridge.invoke('state');draw();return response;}
    catch(error){toast(error.message);return null;}
  }
  function empty(message){content.appendChild(text('div',message,'axhub-empty'));}
  function providerForm(item=null){
    const p=item??{id:'',name:'',base_url:'https://api.example.com/v1',protocol:'responses'};
    const form=document.createElement('form');form.className='axhub-form';form.appendChild(field(tr('id'),'id',p.id));
    form.appendChild(field(tr('name'),'name',p.name));form.appendChild(field(tr('baseUrl'),'base_url',p.base_url));
    form.appendChild(select(tr('protocol'),'protocol',[
      ['responses','OpenAI Responses'],['chat_completions','Chat Completions'],['anthropic_messages','Anthropic Messages'],['gemini_native','Gemini Native'],
    ],p.protocol));
    const api=field(tr('apiKey'),'api_key','','password',tr('keySaved'));form.appendChild(api);
    const headers=field('Additional headers (JSON)','headers',JSON.stringify(p.headers??{},null,2),'textarea');form.appendChild(headers);
    form.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));try{values.headers=JSON.parse(values.headers||'{}');await operation('save-provider',values);toast(tr('saved'));}catch(error){toast(error.message);}});
    panel.appendChild(form);
    const footer=text('div',null,'axhub-form-footer');footer.appendChild(action(tr('save'),()=>form.requestSubmit(),'primary'));footer.appendChild(action(tr('cancel'),()=>draw(),'quiet'));panel.appendChild(footer);
  }
  function modelForm(item=null){
    const m=item??{id:'',name:'',provider_id:state.providers[0]?.id??'',model:'',kernel:'codex',max_output_tokens:8192};
    const form=document.createElement('form');form.className='axhub-form';
    form.appendChild(field(tr('id'),'id',m.id));form.appendChild(field(tr('name'),'name',m.name));form.appendChild(field(tr('upstreamModel'),'model',m.model));
    form.appendChild(select(tr('provider'),'provider_id',state.providers.map(p=>[p.id,p.name]),m.provider_id));
    form.appendChild(select(tr('kernel'),'kernel',[['codex','Codex'],['claude','Claude-compatible'],['dsh','DSH Minimal'],['custom','Custom']],m.kernel));
    form.appendChild(field(tr('effort'),'reasoning_effort',m.reasoning_effort??''));
    form.appendChild(field(tr('thinkingBudget'),'thinking_budget',m.thinking_budget??'','number'));
    form.appendChild(field(tr('outputTokens'),'max_output_tokens',m.max_output_tokens??8192,'number'));
    form.appendChild(field(tr('customPrompt'),'custom_prompt',m.custom_prompt??'','textarea'));
    const checkbox=field(tr('makeDefault'),'default');checkbox.querySelector('input').type='checkbox';checkbox.querySelector('input').checked=state.default_model===m.id||!state.default_model;
    form.appendChild(checkbox);
    form.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));values.default=form.querySelector('[name=default]').checked;await operation('save-model',values);toast(tr('saved'));});
    panel.appendChild(form);const footer=text('div',null,'axhub-form-footer');footer.appendChild(action(tr('save'),()=>form.requestSubmit(),'primary'));footer.appendChild(action(tr('cancel'),()=>draw(),'quiet'));panel.appendChild(footer);
  }
  function renderProviders(){
    content.appendChild(card(tr('providersTitle'),tr('providersSub')));
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('providers'),'axhub-eyebrow'));heading.appendChild(action(tr('addProvider'),()=>providerForm(),'primary small'));content.appendChild(heading);
    if(!state.providers.length)return empty(tr('noProviders'));
    for(const provider of state.providers){const row=text('div',null,'axhub-row');const marker=text('span','●','axhub-status-dot');const details=text('div',null,'axhub-row-main');details.appendChild(text('strong',provider.name));details.appendChild(text('small',`${provider.protocol.replaceAll('_',' ')}   ·   ${provider.base_url}`));const key=text('span',provider.has_key?'KEY  ·  SAVED':'NO KEY',`axhub-key-status${provider.has_key?' saved':''}`);const actions=text('div',null,'axhub-row-actions');actions.appendChild(action(tr('edit'),()=>providerForm(provider),'quiet small'));actions.appendChild(action(tr('remove'),async()=>{if(confirm(tr('deleteConfirm'))){await operation('remove-provider',{id:provider.id});}},'quiet small'));row.append(marker,details,key,actions);content.appendChild(row);}
  }
  function renderModels(){
    content.appendChild(card(tr('modelsTitle'),tr('modelsSub')));
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('models'),'axhub-eyebrow'));heading.appendChild(action(tr('addModel'),()=>{if(!state.providers.length){page='providers';draw();return;}modelForm();},'primary small'));content.appendChild(heading);
    if(!state.models.length)return empty(tr('noModels'));
    for(const model of state.models){const row=text('div',null,'axhub-row');row.appendChild(text('span',model.id===state.default_model?'✳':'◇','axhub-model-mark'));const details=text('div',null,'axhub-row-main');details.appendChild(text('strong',model.name));details.appendChild(text('small',`${model.model}   ·   ${model.kernel}   ·   ${state.providers.find(p=>p.id===model.provider_id)?.name??model.provider_id}`));const actions=text('div',null,'axhub-row-actions');actions.appendChild(action(tr('edit'),()=>modelForm(model),'quiet small'));actions.appendChild(action(tr('remove'),async()=>{if(confirm(tr('deleteConfirm')))await operation('remove-model',{id:model.id});},'quiet small'));row.append(details,actions);content.appendChild(row);}
  }
  function renderInstructions(){
    content.appendChild(card(tr('instructionsTitle'),tr('instructionsSub')));
    const scope=select(tr('scope'),'scope',[['global',tr('global')],['codex','Codex'],['claude','Claude-compatible'],['dsh','DSH Minimal'],['custom','Custom']], 'global');content.appendChild(scope);
    const editor=field('Markdown','content','','textarea');editor.classList.add('axhub-instructions-editor');content.appendChild(editor);
    async function load(){const result=await window.axhubBridge.invoke('read-instructions',{scope:scope.querySelector('select').value});editor.querySelector('textarea').value=result.content;}
    scope.querySelector('select').addEventListener('change',load);load();
    const save=action(tr('save'),async()=>{await operation('save-instructions',{scope:scope.querySelector('select').value,content:editor.querySelector('textarea').value});toast(tr('saved'));},'primary');
    content.appendChild(save);content.appendChild(text('p',tr('nextTurn'),'axhub-hint'));
  }
  async function renderRuntime(){
    content.appendChild(card(tr('runtimeTitle'),tr('runtimeSub')));
    const cards=[
      ['⌘',tr('backend'),state.backend?.path??'codex.exe','Bundled'],
      ['◷',tr('sharedHistory'),state.home,'~/.codex/sessions'],
      ['◈',tr('isolatedConfig'),state.config_file,'AXHub only'],
      ['◉',tr('acceleration'),state.gpu?.gpu_compositing??'unknown','Electron'],
    ];
    const grid=text('div',null,'axhub-runtime-grid');
    for(const [symbol,title,detail,tag]of cards){const card=text('article',null,'axhub-runtime-card');card.append(text('span',symbol,'axhub-runtime-symbol'),text('small',title),text('strong',detail),text('span',tag,'axhub-runtime-tag'));grid.appendChild(card);}
    content.appendChild(grid);
    const gatewayStatus=state.gateway?.state??'stopped';
    const heading=text('div',null,'axhub-section-heading');heading.appendChild(text('span',tr('gateway'),'axhub-eyebrow'));
    heading.appendChild(text('span',`${tr(gatewayStatus)}${state.gateway?.pid?`  ·  ${state.gateway.pid}`:''}`,`axhub-state ${gatewayStatus}`));content.appendChild(heading);
    const buttons=text('div',null,'axhub-form-footer');
    if(gatewayStatus==='running')buttons.appendChild(action(tr('stop'),()=>operation('stop-proxy'),'quiet'));
    else buttons.appendChild(action(tr('start'),()=>operation('start-proxy'),'primary'));
    buttons.appendChild(action(tr('proxyConfig'),async()=>{const cfg=await window.axhubBridge.invoke('read-proxy-config');const edit=field(tr('proxyConfig'),'proxy-config',cfg.content,'textarea');edit.classList.add('axhub-instructions-editor');const save=action(tr('saveProxy'),async()=>{await operation('save-proxy-config',{content:edit.querySelector('textarea').value});edit.remove();save.remove();},'primary');content.append(edit,save);},'quiet'));
    content.appendChild(buttons);
    const help=text('p',`AXHub ${state.version}    ·    ${tr('project')}    ·    ${state.home}`,'axhub-hint');content.appendChild(help);
  }
  async function draw(){
    if(!panel.isConnected)return;
    panel.dir=document.documentElement.dir==='rtl'?'rtl':'ltr';
    drawNav();content.replaceChildren();
    state=await window.axhubBridge.invoke('state');
    ({providers:renderProviders,models:renderModels,instructions:renderInstructions,runtime:renderRuntime}[page]??renderProviders)();
    const main=panel.querySelector('.axhub-content');main.setAttribute('aria-busy','false');
  }
  const languageObserver=new MutationObserver(()=>{const next=currentLanguage();if(next!==locale){locale=next;draw();}});
  languageObserver.observe(document.documentElement,{attributes:true,attributeFilter:['lang','dir']});
  panel.addEventListener('axhub-refresh',()=>draw());
  close=()=>{languageObserver.disconnect();backdrop.remove();document.getElementById(mountId)?.querySelector('button')?.focus();};
  await draw();
};
