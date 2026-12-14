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
  const back=()=>p.getByRole('link',{name:/Back to app|返回应用/}).click();
  const modelButton=()=>p.locator('button[aria-haspopup]:visible').filter({hasText:/openai fixture|claude fixture/}).first();
  const send=async text=>{
    const count=proof.wire.length;
    const editor=p.locator('[contenteditable=true]').first();
    await editor.fill(text);await editor.press('Enter');
    const deadline=Date.now()+30000;
    while(proof.wire.length<=count&&Date.now()<deadline)await delay(100);
    assert(proof.wire.length>count,'A native UI turn must reach the authenticated upstream');
    await p.getByRole('button',{name:/Send$|^发送$/}).waitFor({timeout:30000});
    return proof.wire.at(-1).body;
  };

  // Use the actual native sidebar interest target and record every ancestor.
  await p.getByText('Lobehub',{exact:true}).first().click();
  await p.getByText('AXHub verified reply',{exact:true}).first().waitFor();
  await p.getByText('Other fixture',{exact:true}).first().click();
  const dismiss=p.getByRole('button',{name:/Don.t show again|不再显示/});
  if(await dismiss.count())await dismiss.first().click();
  await p.mouse.move(650,250);
  const thread=p.getByText('Lobehub',{exact:true}).first();
  const row=thread.locator('xpath=ancestor::*[@interestfor or @data-interest-for or @role="button"][1]');
  await row.hover({position:{x:40,y:12}});
  const surface=p.locator('[popover]:popover-open [data-anchor-positioning]').first();
  await surface.waitFor();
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

  await nav();
  await p.locator('[data-settings-panel-slug="general-settings"]').click();
  await p.getByText('App language',{exact:true}).first().waitFor();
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

  await p.locator('[data-settings-panel-slug="appearance"]').click();
  await p.getByText('Window background',{exact:true}).first().waitFor();
  await p.getByRole('radio',{name:'Dark',exact:true}).click();
  await p.getByRole('button',{name:'Dark accent color',exact:true}).click();
  const purple=p.getByRole('menuitemradio',{name:'Purple',exact:true});
  if(await purple.isEnabled())await purple.click();
  else{
    await p.getByRole('menuitemradio',{name:'Custom',exact:true}).click();
    const custom=p.getByRole('textbox',{name:'Dark custom accent color',exact:true});
    await custom.fill('#9B59D0');await custom.press('Enter');await custom.press('Tab');
  }
  await back();
  await modelButton().click();
  const slider=p.locator('[data-model-picker-power-slider] [role=slider]').first();
  await slider.waitFor({state:'attached'});
  assert.equal(await slider.getAttribute('aria-valuemax'),'9');
  assert.equal(await p.locator('[data-reasoning-slider][role=menuitemcheckbox]').count(),0);
  proof.sliderAccent=await p.locator('[data-model-picker-power-slider] .Range-CJS9gM').evaluateAll(nodes=>nodes.map(e=>{
    const probe=document.createElement('span');probe.style.color='var(--color-accent)';e.append(probe);
    const expected=getComputedStyle(probe).color;probe.remove();
    return{fill:getComputedStyle(e).backgroundColor,expected};
  }));
  assert(proof.sliderAccent.length&&proof.sliderAccent.every(c=>c.fill===c.expected&&c.fill!=='rgb(2, 133, 255)'));
  proof.checks.effortAccent=true;
  const keyboard=p.locator('[data-reasoning-slider][role=menuitem]').first();
  await keyboard.focus();
  for(let i=0;i<10;i++)await p.keyboard.press('ArrowLeft');
  proof.tiers=[];
  for(let i=0;i<10;i++){
    await p.waitForFunction(value=>document.querySelector('[data-model-picker-power-slider] [role=slider]')?.getAttribute('aria-valuenow')===String(value),i);
    proof.tiers.push(await keyboard.innerText());
    if(i<9)await p.keyboard.press('ArrowRight');
  }
  await p.keyboard.press('Escape');
  assert.equal((await send('Verify Persistent on the native ten-stop slider.')).reasoning.effort,'persistent');
  await modelButton().click();await keyboard.focus();
  for(let i=0;i<10;i++)await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Escape');
  assert(!(await send('Verify Auto omits the outbound reasoning field.')).reasoning);
  proof.checks.tenTiers=true;

  await nav();
  await p.locator('[data-axhub-settings]').getByRole('button',{name:'Claude',exact:true}).click();
  const toggle=p.getByRole('switch',{name:'Replace Persistent with Adaptive Thinking',exact:true});
  assert.equal(await toggle.getAttribute('aria-checked'),'false');
  await toggle.click();
  await p.waitForFunction(async()=> (await axhubBridge.invoke('state')).claude.replace_persistent_with_adaptive===true);
  assert.equal(parse(fs.readFileSync(path.join(home,'axhub.config.toml'),'utf8')).axhub.claude.replace_persistent_with_adaptive,true);
  proof.checks.claudeSettingPersistence=true;
  await back();
  await p.evaluate(async()=>{
    const binding=[...globalThis.__axhubNativeModels.values()].find(b=>b.model==='openai-fixture');
    if(!binding)throw Error('Native composer model binding is missing');
    await binding.select('claude-fixture');
  });
  await modelButton().click();await keyboard.focus();
  for(let i=0;i<10;i++)await p.keyboard.press('ArrowRight');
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

  proof.branding=[];
  for(const locale of ['en','zh-CN']){
    if(locale==='zh-CN'){
      await nav();
      await p.locator('[data-settings-panel-slug="general-settings"]').click();
      await p.getByRole('button',{name:/^(Auto detect|English)$/}).click();
      await p.locator('[role=dialog] input').fill('简体');
      await p.getByRole('option',{name:'简体中文',exact:true}).click();
      await p.getByRole('button',{name:'常规',exact:true}).waitFor();
      const disk=JSON.parse(fs.readFileSync(path.join(home,'axhub.desktop-state.json'),'utf8'));
      proof.languageSaved=JSON.stringify(disk).includes('zh-CN');
      assert(proof.languageSaved,'Native language selection must persist');
      await back();
    }
    for(const theme of ['dark','light']){
    await nav();
    await p.locator('[data-settings-panel-slug="appearance"]').click();
    await p.getByRole('radio',{name:theme==='dark'?/^(Dark|深色)$/:/^(Light|浅色)$/}).click();
    await p.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await back();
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
    await p.keyboard.press('Escape');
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
  assert(proof.wire.every(w=>w.ok));assert.deepEqual(proof.errors,[]);
  proof.checks.authenticatedAndNoRendererErrors=true;
  proof.claudeSettings=await invoke('state').then(state=>state.claude);
  await p.screenshot({path:path.join(output,'packaged-live.png')});
  proof.ok=Object.values(proof.checks).every(Boolean);save();
}
