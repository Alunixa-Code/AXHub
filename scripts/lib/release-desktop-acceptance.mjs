import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {parse} from 'smol-toml';

const forbidden=/ChatGPT|©\s*OpenAI|退出登录|Log\s*out|Sign\s*out/i;
export async function acceptReleaseDesktop({page:p,proof,home,save,output,version,icon}){
  const invoke=(action,data)=>p.evaluate(([a,d])=>axhubBridge.invoke(a,d),[action,data]);
  const nav=async()=>{
    await p.evaluate(async()=>{(await import('/assets/axhub-native-ui.js')).navigateSettings()});
    await p.locator('[data-axhub-settings]').waitFor();
  };
  const back=async()=>{
    await p.getByRole('link',{name:/Back to app|返回应用/}).click();
    await p.locator('[data-axhub-settings]').waitFor({state:'detached'});
    await p.locator('[contenteditable=true]:visible').first().waitFor();
  };
  const modelButton=()=>p.locator('button[aria-haspopup]:visible').filter({hasText:/openai fixture|claude fixture|Order \d{2}/}).first();
  const showAllModels=async()=>{
    if(await p.locator('[data-model-picker-view]').getAttribute('data-model-picker-view')!=='advanced'){
      const toggle=p.locator('[data-model-picker-view-toggle]:visible').first();
      await toggle.focus();await p.keyboard.press('Enter');
    }
    await p.locator('[data-model-picker-view="advanced"]').waitFor();
  };
  const openEffort=async()=>{
    await modelButton().click();
    if(await p.locator('[data-model-picker-view]').getAttribute('data-model-picker-view')==='advanced'){
      await p.locator('[data-active=true] [role=menuitemradio][aria-checked=true]').click();
    }
    await p.locator('[data-model-picker-view="simple"]').waitFor();
    await p.waitForFunction(()=>document.querySelector('[data-reasoning-slider][role=menuitem]')?.getAttribute('aria-disabled')!=='true');
  };
  const send=async text=>{
    const count=proof.wire.length;
    const editor=p.locator('[contenteditable=true]:visible').first();
    await editor.fill(text);await editor.press('Enter');
    const deadline=Date.now()+30000;
    while(proof.wire.length<=count&&Date.now()<deadline)await delay(100);
    assert(proof.wire.length>count,'A native UI turn must reach the authenticated upstream');
    await p.getByRole('button',{name:/Send$|^发送$/}).waitFor({timeout:30000});
    return proof.wire.at(-1).body;
  };
  const guardian=async(locale,select=false)=>{
    await p.getByRole('button',{name:/^(Change permissions|更改权限|更改权限模式)$/}).click();
    const menu=p.locator('[role=menu]:visible');
    const text=await menu.innerText();
    assert(text.includes('AXHub')&&!text.includes('ChatGPT'),text);
    const option=menu.getByRole('menuitem').filter({hasText:locale==='zh-CN'?/^替我审批/:/^Approve for me/});
    await option.waitFor();assert.equal(await option.isEnabled(),true);
    if(select){await option.click();await p.getByRole('button',{name:/^(Change permissions|更改权限|更改权限模式)$/}).filter({hasText:/Approve for me|替我审批/}).waitFor();}
    else await p.keyboard.press('Escape');
    proof.checks.guardianMenu=true;
  };

  const verifyHover=async()=>{
  // Use the actual native sidebar interest target and record every ancestor.
  await p.getByText('Lobehub',{exact:true}).first().click();
  await p.getByText('AXHub verified reply',{exact:true}).first().waitFor();
  await p.getByText('Other fixture',{exact:true}).first().click();
  const dismiss=p.getByRole('button',{name:/Don.t show again|不再显示/});
  if(await dismiss.first().waitFor({timeout:5000}).then(()=>true,()=>false))await dismiss.first().click();
  await p.keyboard.press('Escape');
  await p.mouse.move(650,250);
  const thread=p.getByText('Lobehub',{exact:true}).first();
  const row=thread.locator('xpath=ancestor::*[@interestfor or @data-interest-for or @role="button"][1]');
  proof.hoverTarget=await row.evaluate(e=>({html:e.outerHTML.slice(0,1000),focused:document.hasFocus(),
    target:e.getAttribute('interestfor'),rect:e.getBoundingClientRect().toJSON()}));save();
  await row.evaluate(e=>{
    const target=document.getElementById(e.getAttribute('interestfor'));globalThis.__axhubHoverEvents=[];
    for(const type of ['interest','beforetoggle','toggle'])target.addEventListener(type,event=>{
      queueMicrotask(()=>globalThis.__axhubHoverEvents.push({type,prevented:event.defaultPrevented,newState:event.newState}));
    });
  });
  const surface=p.locator('[popover]:popover-open [data-anchor-positioning]').first();
  for(let attempt=0;attempt<3;attempt++){
    await p.bringToFront();
    await p.mouse.move(650,250);
    await delay(600);
    await row.hover();
    if(await surface.waitFor({timeout:4000}).then(()=>true,()=>false))break;
  }
  proof.hoverObservation=await row.evaluate(e=>{const r=e.getBoundingClientRect();return{
    hovered:e.matches(':hover'),hit:document.elementFromPoint(r.x+40,r.y+12)?.outerHTML.slice(0,300),
    focused:document.hasFocus(),events:globalThis.__axhubHoverEvents,
    open:[...document.querySelectorAll(':popover-open')].map(e=>e.outerHTML.slice(0,350)),
    interest:document.getElementById(e.getAttribute('interestfor'))?.outerHTML.slice(0,500)};});save();
  await surface.waitFor({timeout:1000});
  const rowBounds=await row.boundingBox();
  proof.hover=await surface.evaluate(e=>{
    const properties=['position','top','left','transform','inset','position-anchor','backdrop-filter','filter','contain','will-change','overflow'];
    const chain=[];
    for(let current=e;current;current=current.parentElement){
      const r=current.getBoundingClientRect(),style=getComputedStyle(current);
      chain.push({tag:current.tagName,className:String(current.className),rect:{x:r.x,y:r.y,width:r.width,height:r.height},
        computed:Object.fromEntries(properties.map(key=>[key,style.getPropertyValue(key)]))});
    }
    return chain;
  });
  assert(proof.hover[0].rect.y>60&&Math.abs(proof.hover[0].rect.y-rowBounds.y)<45);
  assert.equal(proof.hover[1].rect.width,0);
  assert.equal(proof.hover[1].computed['backdrop-filter'],'none');
  proof.checks.threadHover=true;save();
  await p.mouse.move(650,250);
  };

  await verifyHover();
  await nav();
  await p.locator('[data-settings-panel-slug="general-settings"]').click();
  await p.getByText('App language',{exact:true}).first().waitFor();
  await p.waitForFunction(()=>[...document.querySelectorAll('div.rounded-2xl.border')].filter(e=>{
    const r=e.getBoundingClientRect();return r.width>300&&r.height>30;
  }).length>=2);
  proof.cards=await p.locator('div.rounded-2xl.border').evaluateAll(nodes=>nodes.filter(e=>{
    const r=e.getBoundingClientRect();return r.width>300&&r.height>30;
  }).map(e=>{
    const r=e.getBoundingClientRect(),style=getComputedStyle(e);
    const ancestors=[];
    for(let current=e.parentElement;current;current=current.parentElement){
      const s=getComputedStyle(current),b=current.getBoundingClientRect();
      if(/hidden|clip|auto|scroll/.test(s.overflowX))ancestors.push({left:b.left,right:b.right});
    }
    return{borders:[style.borderLeftWidth,style.borderRightWidth,style.borderTopWidth,style.borderBottomWidth],
      radius:style.borderRadius,left:r.left,right:r.right,ancestors};
  }));
  assert(proof.cards.length>=2,'General must render native setting cards');
  for(const card of proof.cards){
    assert.deepEqual(card.borders,['1px','1px','1px','1px']);
    assert(card.ancestors.every(parent=>card.left>=parent.left-1&&card.right<=parent.right+1),'Card edges must not be clipped');
  }
  proof.checks.settingsCards=true;

  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Model selector order',exact:true}).click();
  const orderList=p.locator('[data-model-order-list]');
  await orderList.waitFor();
  const initialState=await invoke('state');
  const expectedOrder=initialState.selectable_models.map(model=>model.id);
  const settingsOrder=await orderList.locator('[data-model-order-id]').evaluateAll(rows=>rows.map(row=>row.dataset.modelOrderId));
  assert.deepEqual(settingsOrder,expectedOrder,'Settings rows must match the persisted catalog order');
  assert(await orderList.evaluate(element=>element.scrollHeight>element.clientHeight),'The model list must provide an edge-scrollable region');
  await back();
  await modelButton().click();
  await showAllModels();
  const pickerRows=p.locator('[data-active=true] [role=menuitemradio]');
  await pickerRows.first().waitFor();
  const expectedNames=initialState.selectable_models.map(model=>model.name);
  const pickerTexts=await pickerRows.allTextContents();
  const pickerOrder=pickerTexts.map(text=>expectedNames.find(name=>text.includes(name))).filter(Boolean);
  assert.deepEqual(pickerOrder,expectedNames,'The native composer picker must preserve Settings order top-to-bottom');
  await p.keyboard.press('Escape');
  proof.modelOrder={settings:settingsOrder,picker:pickerOrder};
  proof.checks.modelOrder=true;save();

  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Model selector order',exact:true}).click();
  const dragList=p.locator('[data-model-order-list]');
  const dragRows=dragList.locator('[data-model-order-id]');
  const firstRow=await dragRows.first().boundingBox(),listBounds=await dragList.boundingBox();
  assert(firstRow&&listBounds,'The scrollable model rows must be visible for native dragging');
  const edgeY=Math.min(listBounds.y+listBounds.height-8,await p.evaluate(()=>innerHeight-8));
  await dragList.evaluate(list=>{
    window.__axhubFlipObserved=false;
    window.__axhubDisplacements=[];
    const observer=new MutationObserver(records=>{
      for(const record of records)if(record.target.matches('[data-flipping="true"]')){
        window.__axhubFlipObserved=true;
        const transform=getComputedStyle(record.target).transform;
        if(transform!=='none'&&transform!=='matrix(1, 0, 0, 1, 0, 0)')window.__axhubDisplacements.push(transform);
      }
    });
    observer.observe(list,{subtree:true,attributes:true,attributeFilter:['data-flipping']});
    window.__axhubFlipObserver=observer;
  });
  await dragRows.first().evaluate((row,pointerY)=>{
    const transfer=new DataTransfer();
    window.__axhubDragTransfer=transfer;
    row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer,clientY:pointerY}));
  },firstRow.y+firstRow.height/2);
  const edgeTarget=await dragList.evaluate((list,pointerY)=>{
    const rect=list.getBoundingClientRect(),target=document.elementFromPoint(rect.left+rect.width/2,pointerY)?.closest('[data-model-order-id]');
    if(!target)throw Error('No model row is under the visible edge hot zone');
    target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.__axhubDragTransfer,clientY:pointerY}));
    return target.dataset.modelOrderId;
  },edgeY);
  await delay(70);
  proof.modelDragTransforms=await dragRows.evaluateAll(rows=>rows.filter(row=>
    row.hasAttribute('data-flipping')||row.getAnimations().some(animation=>animation.playState==='running'&&animation.transitionProperty==='transform')).length);
  proof.modelFlipObserved=await p.evaluate(()=>window.__axhubFlipObserved);
  proof.modelDisplacements=await p.evaluate(()=>window.__axhubDisplacements);
  proof.modelEdgeTarget=edgeTarget;
  assert(proof.modelDragTransforms>0,'Dragging must visibly displace neighboring rows with FLIP transforms');
  assert.equal(proof.modelFlipObserved,true,'The packaged renderer must emit FLIP displacement state during drag-over');
  assert(proof.modelDisplacements.length>0,'Neighboring rows must have actual nonzero CSS displacement transforms');
  await delay(500);
  proof.modelAutoScroll=await dragList.evaluate(element=>element.scrollTop);
  assert(proof.modelAutoScroll>0,'Dragging in the bottom edge zone must auto-scroll the settings model list');
  const previewOrder=await dragRows.evaluateAll(rows=>rows.map(row=>row.dataset.modelOrderId));
  assert.notDeepEqual(previewOrder,expectedOrder,'Drag-over must preview the new row order before drop');
  await dragList.evaluate((list,pointerY)=>{
    const rect=list.getBoundingClientRect(),target=document.elementFromPoint(rect.left+rect.width/2,pointerY)?.closest('[data-model-order-id]');
    if(!target)throw Error('No model row is under the drop point');
    target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__axhubDragTransfer,clientY:pointerY}));
    const dragged=list.querySelector('[data-dragging="true"]');
    dragged?.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:window.__axhubDragTransfer,clientY:pointerY}));
    window.__axhubFlipObserver?.disconnect();
  },edgeY);
  await p.waitForFunction(async expected=>(await axhubBridge.invoke('state')).selectable_models.map(model=>model.id).join('|')===expected,
    previewOrder.join('|'));
  await p.waitForFunction(()=>!document.querySelector('[data-model-order-list]')?.hasAttribute('data-auto-scrolling'));
  const droppedOrder=await invoke('state').then(state=>state.selectable_models.map(model=>model.id));
  assert.deepEqual(droppedOrder,previewOrder,'Dropping a model must persist the previewed order');
  proof.draggedOrder=droppedOrder;
  await dragRows.last().evaluate((row,pointerY)=>{
    window.__axhubDragTransfer=new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:window.__axhubDragTransfer,clientY:pointerY}));
  },edgeY);
  await p.waitForFunction(()=>Boolean(document.querySelector('[data-dragging="true"]')));
  await p.evaluate(pointerY=>document.body.dispatchEvent(new DragEvent('dragover',{
    bubbles:true,cancelable:true,dataTransfer:window.__axhubDragTransfer,clientY:pointerY,
  })),listBounds.y-40);
  await p.waitForFunction(previous=>document.querySelector('[data-model-order-list]').scrollTop<previous,proof.modelAutoScroll);
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>!document.querySelector('[data-dragging="true"]')&&!document.querySelector('[data-auto-scrolling]'));
  const cancelledScroll=await dragList.evaluate(element=>element.scrollTop);
  await delay(100);
  assert.equal(await dragList.evaluate(element=>element.scrollTop),cancelledScroll,'Cancelling must stop the edge-scroll frame');
  assert.deepEqual(await invoke('state').then(state=>state.selectable_models.map(model=>model.id)),droppedOrder);
  proof.modelTopEdgeAndCancel=true;
  proof.checks.modelDragFlipAndEdgeScroll=true;save();
  await back();

  await nav();
  await p.locator('[data-settings-panel-slug="appearance"]').click();
  await p.getByText('Window background',{exact:true}).first().waitFor();
  await p.getByRole('radio',{name:'Dark',exact:true}).locator('xpath=ancestor::label[1]').click();
  await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  const accent=p.getByRole('button',{name:'Dark accent color',exact:true});
  const purple=p.getByRole('menuitemradio',{name:'Purple',exact:true});
  for(let attempt=0;attempt<3;attempt++){
    await accent.click();
    if(await purple.waitFor({timeout:2000}).then(()=>true,()=>false))break;
  }
  if(await purple.isEnabled())await purple.click();
  else{
    await p.getByRole('menuitemradio',{name:'Custom',exact:true}).click();
    const custom=p.getByRole('textbox',{name:'Dark custom accent color',exact:true});
    await custom.fill('#9B59D0');await custom.press('Enter');await custom.press('Tab');
  }
  await back();
  await openEffort();
  const slider=p.locator('[data-model-picker-power-slider] [role=slider]').first();
  await slider.waitFor({state:'attached'});
  assert.equal(await p.locator('[data-model-picker-power-slider] .Section-eHlrUZ:not([data-variant=orbit]) .Tick-pg_l_t').count(),9);
  assert.equal(await p.locator('[data-model-picker-power-slider] .Section-eHlrUZ[data-variant=orbit]').count(),1);
  const persistent=p.locator('[data-reasoning-slider][role=menuitemcheckbox]').first();
  const keyboard=p.locator('[data-reasoning-slider][role=menuitem]').first();
  const stepEffort=async key=>{
    // Native rerenders can move focus to the slider thumb between updates.
    await keyboard.focus();
    assert(await keyboard.evaluate(element=>element===document.activeElement));
    const current=Number(await slider.getAttribute('aria-valuenow'));
    const maximum=Number(await slider.getAttribute('aria-valuemax'));
    const expected=Math.max(0,Math.min(maximum,current+(key==='ArrowLeft'?-1:1)));
    await keyboard.press(key);
    await p.waitForFunction(value=>document.querySelector('[data-model-picker-power-slider] [role=slider]')?.getAttribute('aria-valuenow')===String(value),expected);
  };
  assert.equal(await persistent.count(),1);
  assert.equal(await persistent.isEnabled(),true);
  proof.sliderAccent=await p.locator('[data-model-picker-power-slider] .Range-CJS9gM').evaluateAll(nodes=>nodes.map(e=>{
    const probe=document.createElement('span');probe.style.color='var(--color-accent)';e.append(probe);
    const expected=getComputedStyle(probe).color;probe.remove();
    return{fill:getComputedStyle(e).backgroundColor,expected};
  }));
  assert(proof.sliderAccent.length&&proof.sliderAccent.every(c=>c.fill===c.expected&&c.fill!=='rgb(2, 133, 255)'));
  proof.checks.effortAccent=true;
  await keyboard.focus();
  for(let i=0;i<10;i++)await stepEffort('ArrowLeft');
  proof.tiers=[];
  for(let i=0;i<9;i++){
    await p.waitForFunction(value=>document.querySelector('[data-model-picker-power-slider] [role=slider]')?.getAttribute('aria-valuenow')===String(value),i);
    proof.tiers.push(await slider.getAttribute('aria-valuetext')??String(i));
    if(i<8)await stepEffort('ArrowRight');
  }
  await persistent.click();
  await p.waitForFunction(()=>document.querySelector('[data-reasoning-slider][role=menuitemcheckbox]')?.getAttribute('aria-checked')==='true');
  await p.keyboard.press('Escape');
  assert.equal((await send('Verify the separate Persistent infinity mode.')).reasoning.effort,'persistent');
  await openEffort();await persistent.click();
  await p.waitForFunction(()=>document.querySelector('[data-reasoning-slider][role=menuitemcheckbox]')?.getAttribute('aria-checked')==='false');
  const rail=await p.locator('[data-model-picker-power-slider] .Section-eHlrUZ:not([data-variant=orbit])').boundingBox();
  await p.mouse.move(rail.x+rail.width-8,rail.y+rail.height/2);
  await p.mouse.down();
  await p.mouse.move(rail.x+rail.width+100,rail.y+rail.height/2,{steps:12});
  await delay(1250);await p.mouse.up();
  await p.waitForFunction(()=>document.querySelector('[data-reasoning-slider][role=menuitemcheckbox]')?.getAttribute('aria-checked')==='true');
  proof.checks.persistentInfinityClickAndSlide=true;
  await persistent.click();
  await p.keyboard.press('Escape');
  await openEffort();await keyboard.focus();
  for(let i=0;i<10;i++)await stepEffort('ArrowLeft');
  await p.keyboard.press('Escape');
  assert(!(await send('Verify Auto omits the outbound reasoning field.')).reasoning);
  proof.checks.nineEfforts=true;

  await openEffort();
  await keyboard.focus();
  for(let i=0;i<8;i++)await stepEffort('ArrowRight');
  const ultraFill=p.locator('[data-model-picker-power-slider][data-axhub-ultra="true"] .Range-CJS9gM');
  await ultraFill.waitFor({state:'attached'});
  const ultraEffect=await ultraFill.evaluate(element=>({
    animation:getComputedStyle(element,'::after').animationName,
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
    shadow:getComputedStyle(element).boxShadow,
    rect:element.getBoundingClientRect().toJSON(),
    position:getComputedStyle(element).position,
    orbit:element.closest('[data-model-picker-power-slider]').querySelector('.Root-MhaajB')?.getAttribute('data-orbit'),
  }));
  assert.notEqual(ultraEffect.shadow,'none');
  assert(ultraEffect.rect.width>100&&ultraEffect.rect.height>=20,'Ultra must retain a full native effort fill');
  assert.equal(ultraEffect.position,'absolute');
  if(!ultraEffect.reducedMotion)assert.equal(ultraEffect.animation,'axhub-ultra-sweep');
  proof.ultraEffect=ultraEffect;
  await persistent.click();
  await p.waitForFunction(()=>document.querySelector('[data-reasoning-slider][role=menuitemcheckbox]')?.getAttribute('aria-checked')==='true');
  assert.equal(await p.locator('[data-model-picker-power-slider]').getAttribute('data-axhub-ultra'),null);
  await p.locator('[data-model-picker-power-slider] .Root-MhaajB[data-orbit="true"] .Orbit-iNLGlK').waitFor();
  const persistentRanges=await p.locator('[data-model-picker-power-slider] .Range-CJS9gM').evaluateAll(elements=>elements.map(element=>({
    animation:getComputedStyle(element,'::after').animationName,shadow:getComputedStyle(element).boxShadow,
  })));
  assert(persistentRanges.every(range=>range.animation==='none'&&range.shadow==='none'),
    'Persistent must retain its separate native orbit without the Ultra sweep');
  await persistent.click();
  proof.checks.ultraBarEffect=true;
  await p.keyboard.press('Escape');

  proof.speed=[];
  for(const [before,after,wire] of [['off','priority','priority'],['priority','ultrafast','ultrafast'],['ultrafast','off',undefined]]){
    await openEffort();
    const speed=p.locator('[data-axhub-speed]');
    await speed.waitFor();
    assert(['off','default'].includes(before)?['off','default'].includes(await speed.getAttribute('data-axhub-speed')):
      await speed.getAttribute('data-axhub-speed')===before);
    assert.equal(await speed.isEnabled(),true);
    const speedVisibility=await speed.evaluate(element=>{
      const warning=element.closest('[data-ultra-warning-visible]');
      if(warning)warning.setAttribute('data-ultra-warning-visible','true');
      const style=getComputedStyle(element);
      return{warning:Boolean(warning),visibility:style.visibility,pointerEvents:style.pointerEvents,
        ariaDisabled:element.getAttribute('aria-disabled')};
    });
    assert.equal(speedVisibility.warning,true,'The native speed control must remain mounted under the Ultra warning gate');
    assert.deepEqual({visibility:speedVisibility.visibility,pointerEvents:speedVisibility.pointerEvents,ariaDisabled:speedVisibility.ariaDisabled},
      {visibility:'visible',pointerEvents:'auto',ariaDisabled:'false'});
    await speed.click();
    if(!await speed.isVisible())await openEffort();
    await p.waitForFunction(after=>{const current=document.querySelector('[data-axhub-speed]')?.dataset.axhubSpeed;
      return after==='off'?current==='off'||current==='default':current===after},after);
    await p.keyboard.press('Escape');
    const body=await send(`Verify native speed ${after}.`);
    assert.equal(body.service_tier,wire);
    proof.speed.push({before,after,wire:wire??'omitted'});
  }
  proof.checks.speedModes=true;

  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Claude',exact:true}).click();
  const toggle=p.getByRole('switch',{name:'Replace Persistent with Adaptive Thinking',exact:true});
  assert.equal(await toggle.getAttribute('aria-checked'),'false');
  await toggle.click();
  await p.waitForFunction(async()=> (await axhubBridge.invoke('state')).claude.replace_persistent_with_adaptive===true);
  assert.equal(parse(fs.readFileSync(path.join(home,'axhub.config.toml'),'utf8')).axhub.claude.replace_persistent_with_adaptive,true);
  proof.checks.claudeSettingPersistence=true;
  await back();
  proof.modelBeforeClaude=await p.evaluate(()=>({thread:document.documentElement.dataset.axhubThread,
    bindings:[...globalThis.__axhubNativeModels.entries()].map(([id,b])=>({id,model:b.model}))}));
  await modelButton().click();
  await showAllModels();
  const modelChoice=p.locator('[data-active=true] [role=menuitemradio]').filter({hasText:'claude fixture · Middle order · claude · Claude'});
  proof.modelChoices=await p.locator('[role=menu]:visible').innerText();save();
  await modelChoice.click();
  await p.locator('button[aria-haspopup]:visible').filter({hasText:'claude fixture'}).first().waitFor();
  await p.keyboard.press('Escape');
  await openEffort();
  await persistent.click();
  await p.keyboard.press('Escape');
  const enabled=await send('Verify Claude Persistent with Adaptive Thinking enabled.');
  assert.deepEqual(enabled.thinking,{type:'adaptive'});assert(!enabled.output_config);
  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Claude',exact:true}).click();
  await toggle.click();
  await p.waitForFunction(async()=> (await axhubBridge.invoke('state')).claude.replace_persistent_with_adaptive===false);
  await back();
  const disabled=await send('Verify Claude Persistent with Adaptive Thinking disabled.');
  assert.deepEqual(disabled.thinking,{type:'adaptive'});assert.deepEqual(disabled.output_config,{effort:'max'});
  proof.checks.claudeWireOnOff=true;save();

  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Developer settings',exact:true}).click();
  const developer=p.locator('[data-compaction-protocol]');
  const override=developer.getByRole('switch');
  assert.equal(await override.getAttribute('aria-checked'),'false');
  assert.equal(await developer.getByRole('button').count(),0,'The protocol dropdown is hidden while override is off');
  await override.click();
  proof.compactionProtocols=[];
  for(const protocol of ['Google','Anthropic','Responses','Chat']){
    await developer.getByRole('button',{name:/^(Google|Anthropic|Responses|Chat)$/}).click();
    const menu=p.locator('[role=menu]:visible');
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['Google','Anthropic','Responses','Chat']);
    assert.equal(await menu.locator('[role=menuitemradio],input[type=radio],.RadioItem-dTdpig').count(),0);
    assert.equal(await menu.evaluate(e=>e.closest('[data-axhub-settings]')===null),true,'The native menu must use its body Portal');
    await menu.getByRole('menuitem',{name:protocol,exact:true}).click();
    const key=protocol.toLowerCase();
    await p.waitForFunction(key=>axhubBridge.invoke('state').then(s=>s.developer.compaction_protocol_override===key),key);
    const saved=parse(fs.readFileSync(path.join(home,'axhub.config.toml'),'utf8')).axhub.developer;
    assert.equal(saved.compaction_protocol_override_enabled,true);assert.equal(saved.compaction_protocol_override,key);
    proof.compactionProtocols.push(protocol);
  }
  await override.click();
  await p.waitForFunction(()=>axhubBridge.invoke('state').then(s=>!s.developer.compaction_protocol_override_enabled));
  proof.checks.compactionSettingAndSelect=true;
  proof.auxiliaryPolicies=[];
  for(const task of ['compaction','title','review','guardian','subagent','memory_extraction','memory_consolidation','transcription','prediction','other']){
    const row=p.locator(`[data-auxiliary-task="${task}"]`),toggle=row.getByRole('switch');
    assert.equal(await toggle.getAttribute('aria-checked'),'false');
    await toggle.click();
    await row.getByRole('button').click();
    const menu=p.locator('[role=menu]:visible');
    assert.equal(await menu.evaluate(e=>e.closest('[data-axhub-settings]')===null),true);
    await menu.getByRole('menuitem',{name:'openai fixture · Zebra order',exact:true}).click();
    await p.waitForFunction(task=>axhubBridge.invoke('state').then(s=>s.developer.auxiliary_models[task].enabled&&s.developer.auxiliary_models[task].model_id==='openai-fixture'),task);
    const persisted=parse(fs.readFileSync(path.join(home,'axhub.config.toml'),'utf8')).axhub.developer.auxiliary_models[task];
    assert.deepEqual(persisted,{enabled:true,model_id:'openai-fixture'});
    await toggle.click();
    await p.waitForFunction(task=>axhubBridge.invoke('state').then(s=>!s.developer.auxiliary_models[task].enabled),task);
    proof.auxiliaryPolicies.push(task);
  }
  proof.checks.auxiliarySettings=true;
  await back();
  const microphone=p.getByRole('button',{name:/^(Dictate|听写|语音输入|语音听写)$/}).first();
  await microphone.waitFor();assert.equal(await microphone.isEnabled(),true);
  await p.evaluate(()=>{
    const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    globalThis.__axhubOriginalMicrophone=original;
    navigator.mediaDevices.getUserMedia=async()=>{
      const context=new AudioContext(),destination=context.createMediaStreamDestination();
      const oscillator=context.createOscillator();oscillator.connect(destination);oscillator.start();
      globalThis.__axhubAudioFixture={context,oscillator};return destination.stream;
    };
  });
  const requestsBefore=proof.wire.length;
  proof.microphoneBefore=await microphone.evaluate(element=>({html:element.outerHTML,route:location.pathname}));
  await microphone.click();
  await delay(700);
  proof.microphoneAfter=await p.evaluate(()=>({route:location.pathname,buttons:[...document.querySelectorAll('button')].filter(button=>button.getBoundingClientRect().width).map(button=>({label:button.getAttribute('aria-label'),text:button.textContent})).slice(-30)}));
  save();
  const stop=p.getByRole('button',{name:/Stop dictation|Finish dictation|停止听写|停止录音|完成听写/}).first();
  await stop.waitFor({timeout:15000});await delay(800);await stop.click();
  await p.locator('[contenteditable=true]:visible').first().filter({hasText:'AXHub dictation fixture'}).waitFor({timeout:20000});
  const transcribed=proof.wire.slice(requestsBefore).find(request=>request.path.endsWith('/audio/transcriptions'));
  assert(transcribed?.ok);assert.equal(transcribed.body.model,'claude-sonnet-5-5');
  await p.evaluate(async()=>{
    navigator.mediaDevices.getUserMedia=globalThis.__axhubOriginalMicrophone;
    globalThis.__axhubAudioFixture.oscillator.stop();await globalThis.__axhubAudioFixture.context.close();
  });
  await p.locator('[contenteditable=true]:visible').first().fill('');
  proof.checks.nativeDictation=true;save();
  const beforeDenied=(proof.dialogs??[]).length;
  await p.evaluate(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('fixture denied','NotAllowedError');};});
  await microphone.click();
  const deniedDeadline=Date.now()+5000;
  while((proof.dialogs??[]).length===beforeDenied&&Date.now()<deniedDeadline)await delay(50);
  assert((proof.dialogs??[]).slice(beforeDenied).some(message=>message.includes('Microphone access was denied')));
  await p.evaluate(()=>{navigator.mediaDevices.getUserMedia=globalThis.__axhubOriginalMicrophone;});
  proof.checks.dictationPermissionGuidance=true;
  const beforeTitle=proof.wire.length;
  const title=await p.evaluate(()=>globalThis.__axhubDesktopServices.threadMetadataGeneration.generateTitle({
    hostId:'local',prompt:'Name this fixture conversation',maxTitleChars:100,
  }));
  assert.equal(title.title,'Fixture title');
  const titleRequest=proof.wire.slice(beforeTitle).find(request=>request.body.model==='claude-sonnet-5-5');
  assert(titleRequest?.ok);assert(titleRequest.path.endsWith('/messages'));
  const titleSettings=(await invoke('state')).developer;
  await invoke('save-developer-settings',{...titleSettings,auxiliary_models:{
    ...titleSettings.auxiliary_models,title:{enabled:true,model_id:'openai-fixture'},
  }});
  const customTitleBefore=proof.wire.length;
  await p.evaluate(()=>globalThis.__axhubDesktopServices.threadMetadataGeneration.generateTitle({
    hostId:'local',prompt:'Name this custom model fixture',maxTitleChars:100,
  }));
  const customTitleRequest=proof.wire.slice(customTitleBefore).find(request=>request.path.endsWith('/responses'));
  assert(customTitleRequest?.ok);assert.equal(customTitleRequest.body.model,'axhub-fixture-openai');
  await invoke('save-developer-settings',titleSettings);
  proof.checks.metadataDefaultAndOverride=true;save();
  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Models & kernels',exact:true}).click();
  await p.getByRole('button',{name:'Add model',exact:true}).click();
  const providerForm=p.locator('form[data-axhub-record-form]');
  await providerForm.getByRole('button',{name:'Choose a provider',exact:true}).click();
  const providers=p.locator('[role=menu]:visible');
  assert.equal(await providers.locator('[role=menuitemradio],input[type=radio],.RadioItem-dTdpig').count(),0);
  await providers.getByRole('menuitem',{name:'openai',exact:true}).click();
  assert.equal(await providerForm.getByRole('button',{name:'openai',exact:true}).count(),1);
  const cap=providerForm.locator('input[name=max_output_tokens]');
  assert.equal(await cap.inputValue(),'');
  assert.equal(await cap.getAttribute('placeholder'),'Leave blank for default');
  for(const [name,value]of [['id','output-default-fixture'],['name','Output default fixture'],['model','fixture-output-default']])
    await providerForm.locator(`input[name="${name}"]`).fill(value);
  await cap.fill('24000');await cap.blur();
  await providerForm.getByRole('button',{name:'Save changes',exact:true}).click();
  await providerForm.waitFor({state:'detached'});
  assert.equal((await invoke('state')).models.find(model=>model.id==='output-default-fixture').max_output_tokens,24000);
  await p.getByRole('button',{name:'Edit',exact:true}).last().click();
  await cap.fill('');await cap.blur();assert.equal(await cap.inputValue(),'');
  await providerForm.getByRole('button',{name:'Save changes',exact:true}).click();
  await providerForm.waitFor({state:'detached'});
  assert.equal((await invoke('state')).models.find(model=>model.id==='output-default-fixture').max_output_tokens,undefined);
  const savedOutput=parse(fs.readFileSync(path.join(home,'axhub.config.toml'),'utf8')).axhub.models.find(model=>model.id==='output-default-fixture');
  assert.equal(savedOutput.max_output_tokens,undefined);
  await p.getByRole('button',{name:'Edit',exact:true}).last().click();
  assert.equal(await cap.inputValue(),'');
  await providerForm.getByRole('button',{name:'Cancel',exact:true}).click();
  await invoke('remove-model',{id:'output-default-fixture'});
  proof.checks.optionalOutputLimit=true;
  proof.checks.providerSelect=true;
  await back();
  await guardian('en',true);

  proof.speedVisuals=[];
  const speedVisual=async theme=>{
    for(const [state,color]of theme==='dark'?[['off','rgb(161, 161, 170)'],['priority','rgb(244, 114, 182)'],['ultrafast','rgb(139, 92, 246)']]:
      [['off','rgb(113, 113, 122)'],['priority','rgb(219, 39, 119)'],['ultrafast','rgb(109, 40, 217)']]){
      await openEffort();
      const speed=p.locator('[data-axhub-speed]');await speed.waitFor();
      const actual=await speed.evaluate(e=>({state:e.dataset.axhubSpeed,color:getComputedStyle(e).color,
        iconColor:getComputedStyle(e.querySelector('svg')).color,glow:getComputedStyle(e.querySelector('svg')).filter}));
      assert.equal(actual.state==='default'?'off':actual.state,state);
      assert.equal(actual.color,color);assert.equal(actual.iconColor,color);
      assert.equal(actual.glow==='none',state==='off');
      proof.speedVisuals.push({theme,...actual});
      await speed.click();await p.keyboard.press('Escape');
    }
  };

  proof.branding=[];
  for(const locale of ['en','zh-CN']){
    if(locale==='zh-CN'){
      await nav();
      await p.locator('[data-settings-panel-slug="general-settings"]').click();
      await p.getByRole('button',{name:/^(Auto detect|English)$/}).click();
      await p.locator('[role=dialog] input').fill('简体');
      await p.getByRole('option',{name:'简体中文',exact:true}).click();
      await p.getByRole('button',{name:'常规',exact:true}).waitFor();
      assert((await p.locator('html').getAttribute('lang')).startsWith('zh'),'Native language selection must render Chinese');
      proof.languageSelected='zh-CN';
      await nav();
      await p.locator('[data-axhub-settings]').getByRole('button',{name:'开发者设置',exact:true}).click();
      await p.getByRole('switch',{name:'压缩上下文使用指定协议',exact:true}).waitFor();
      await back();
      await guardian('zh-CN');
    }
    for(const theme of ['dark','light']){
    await nav();
    await p.locator('[data-settings-panel-slug="appearance"]').click();
    await p.getByRole('radio',{name:theme==='dark'?/^(Dark|深色)$/:/^(Light|浅色)$/}).locator('xpath=ancestor::label[1]').click();
    await p.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await back();
    if(locale==='en')await speedVisual(theme);
    const wordmark=p.locator('[data-axhub-wordmark]:visible').first();
    assert.equal(await wordmark.innerText(),'AXHub');
    const mark=await wordmark.evaluate(e=>{
      const button=e.closest('button'),chevron=button.querySelector('svg:last-child'),r=e.getBoundingClientRect(),c=chevron.getBoundingClientRect();
      const style=getComputedStyle(e);
      return{height:r.height,fontWeight:style.fontWeight,color:style.color,parentColor:getComputedStyle(e.parentElement).color,
        centerDifference:Math.abs(r.y+r.height/2-c.y-c.height/2),codexSvg:Boolean(button.querySelector('svg[viewBox="0 0 322 80"]'))};
    });
    assert.equal(mark.codexSvg,false);assert.equal(mark.height,14);assert.equal(mark.fontWeight,'600');
    assert.equal(mark.color,mark.parentColor);assert(mark.centerDifference<2);
    await p.getByRole('button',{name:/^(Search|搜索)$/}).click();
    const search=locale==='zh-CN'?'搜索 AXHub':'Search AXHub';
    assert.equal(await p.locator('input[role=combobox]:visible').getAttribute('placeholder'),search);
    await p.locator('input[role=combobox]:visible').fill('AXHub');
    await p.getByRole('option').filter({hasText:'AXHub'}).first().waitFor();
    assert(!/ChatGPT 遇到了问题|ran into a problem|出了点问题/.test(await p.locator('body').innerText()));
    assert.deepEqual(proof.errors,[]);
    await p.keyboard.press('Escape');
    await p.locator('input[role=combobox]:visible').waitFor({state:'hidden'});
    await p.locator('#application-menu-trigger-file-menu').click();
    const file=await p.locator('[role=menu]:visible').innerText();
    assert(!forbidden.test(file),file);assert(file.includes(locale==='zh-CN'?'退出 AXHub':'Quit AXHub')&&file.includes('Ctrl+Q'));
    await p.keyboard.press('Escape');
    await p.locator('#application-menu-trigger-help-menu').click();
    const help=await p.locator('[role=menu]:visible').innerText();
    assert(!forbidden.test(help),help);
    const opened=p.context().waitForEvent('page');
    await p.getByRole('menuitem',{name:locale==='zh-CN'?'关于 AXHub':'About AXHub',exact:true}).click();
    const about=await opened;
    await about.locator('#app-name').waitFor();
    const text=await about.locator('body').innerText();
    assert(!forbidden.test(text),text);assert(text.includes(version));
    assert.equal(await about.locator('#app-name').innerText(),'AXHub');
    assert.equal(await about.locator('.copyright').innerText(),'© Alunixa');
    const sameIcon=await about.locator('.app-icon').evaluate(async(actual,expected)=>{
      const reference=new Image();reference.src=expected;await reference.decode();await actual.decode();
      if(actual.naturalWidth!==reference.naturalWidth||actual.naturalHeight!==reference.naturalHeight)return false;
      const pixels=image=>{const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
        const context=canvas.getContext('2d');context.drawImage(image,0,0);return context.getImageData(0,0,canvas.width,canvas.height).data};
      const a=pixels(actual),b=pixels(reference);return a.every((v,i)=>v===b[i]);
    },icon);
    assert(sameIcon,'The native About dialog must display the actual AXHub app icon');
    await about.locator('#ok').click();
    proof.branding.push({locale,theme,wordmark:mark,search,file,help,about:text,appIconPixelsMatch:true});
    }
  }
  for(const key of ['sidebarWordmark','searchPlaceholder','helpMenu','aboutDialog','fileMenu'])proof.checks[key]=true;
  proof.checks.speedThemeColors=true;
  assert(proof.wire.every(w=>w.ok));assert.deepEqual(proof.errors,[]);
  proof.checks.authenticatedAndNoRendererErrors=true;
  proof.claudeSettings=await invoke('state').then(state=>state.claude);
  await p.screenshot({path:path.join(output,'packaged-live.png')});
  proof.ok=Object.values(proof.checks).every(Boolean);save();
}
