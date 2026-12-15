import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

test('settings borders, native effort fill and zero-size hover anchors retain their geometry in both background modes',async t=>{
  const executablePath=[
    chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find(file=>fs.existsSync(file));
  assert(executablePath,'A local Chromium browser is required');
  const browser=await chromium.launch({headless:true,executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1000,height:700},reducedMotion:'no-preference'});
  const css=fs.readFileSync(new URL('../desktop/renderer/axhub.css',import.meta.url),'utf8');
  await page.setContent(`<!doctype html><style>
    :root{--spacing:4px;--color-border:rgb(120,120,120);--color-accent:rgb(140,60,200);--color-background-panel:rgb(32,32,36);--gray-50:#202024;--app-color-text-foreground:#ddd;--radius-2xl:16px}
    [data-settings-panel]{width:600px;margin:20px;padding:20px;overflow:auto}
    .rounded-2xl.border{border:1px solid;overflow:hidden;border-radius:16px}
    [data-settings-panel] .rounded-2xl{border:0;border-radius:0;overflow:visible}
    [data-model-picker-power-slider]{width:300px;height:24px}
    .Range-CJS9gM{width:140px;height:24px;background:var(--blue-400,rgb(2,133,255))}
    #target{position:absolute;left:80px;top:320px;width:180px;height:30px;anchor-name:--fixture-chat}
    .anchorHost-Owt6x_{position-anchor:none;block-size:0;inline-size:0;color:inherit;pointer-events:none;background:none;border:0;margin:0;padding:0;position:fixed;inset:0 auto auto 0;overflow:visible}
    .surface-tkBoA3{position:fixed;position-anchor:--fixture-chat;position-area:inline-end span-block-end;margin:0 0 0 2px;width:250px;height:70px;pointer-events:auto}
  </style><style>${css}</style>
  <div data-settings-panel><div class="rounded-2xl border"><div style="height:50px">General settings</div></div></div>
  <div data-model-picker-power-slider><span class="Range-CJS9gM" style="display:block"></span></div>
  <button id="target">Fixture thread</button>
  <div class="anchorHost-Owt6x_" role="dialog" aria-label="Chat preview" popover="hint"><div class="surface-tkBoA3" data-anchor-positioning="native">Thread preview</div></div>`);
  await page.evaluate(()=>{
    document.querySelector('#target').addEventListener('pointerenter',()=>document.querySelector('[popover]').showPopover());
  });
  for(const background of [false,true]){
    await page.evaluate(value=>document.documentElement.classList.toggle('axhub-custom-background',value),background);
    const card=await page.locator('[data-settings-panel] .border').evaluate(e=>{
      const s=getComputedStyle(e),r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();
      return{borders:[s.borderLeftWidth,s.borderRightWidth,s.borderTopWidth,s.borderBottomWidth],radius:s.borderRadius,overflow:s.overflow,x:r.x,parentX:p.x};
    });
    assert.deepEqual(card.borders,['1px','1px','1px','1px']);
    assert.equal(card.radius,'16px');assert.equal(card.overflow,'hidden');assert(card.x>card.parentX);
    for(const accent of ['rgb(140, 60, 200)','rgb(12, 150, 100)']){
      const actual=await page.locator('.Range-CJS9gM').evaluate((e,color)=>{
        document.documentElement.style.setProperty('--color-accent',color);return getComputedStyle(e).backgroundColor;
      },accent);
      assert.equal(actual,accent);
    }
    await page.mouse.move(700,200);
    await page.locator('#target').hover();
    const anchor=await page.locator('[popover]').evaluate(e=>{
      const r=e.getBoundingClientRect(),s=getComputedStyle(e),card=e.firstElementChild.getBoundingClientRect();
      return{width:r.width,height:r.height,filter:s.backdropFilter,x:card.x,y:card.y};
    });
    assert.equal(anchor.width,0);assert.equal(anchor.height,0);assert.equal(anchor.filter,'none');
    assert(anchor.x>=260&&anchor.x<300&&anchor.y>=320&&anchor.y<360,JSON.stringify(anchor));
    await page.evaluate(()=>document.querySelector('[popover]').hidePopover());
  }
  await page.setContent(`<!doctype html><style>
    :root{--padding-panel:20px}body{margin:0}
    #host{height:350px;display:flex;flex-direction:column}
    .native-page{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden}
    .native-scroll{flex:1;overflow:auto;padding:20px}
    #accent{width:160px;height:30px}
  </style><style>${css}</style><div id="host"><div class="axhub-appearance-page">
    <div class="native-page"><div class="native-scroll"><h1>Appearance</h1><button id="accent">Accent color</button></div></div>
    <div class="axhub-appearance-extras"><section style="height:650px">Window background</section></div>
  </div></div>`);
  await page.evaluate(()=>document.querySelector('#accent').addEventListener('click',()=>window.accentClicked=true));
  await page.locator('#accent').click();
  assert.equal(await page.evaluate(()=>window.accentClicked),true);
  assert(await page.locator('.native-page').evaluate(e=>e.getBoundingClientRect().height>50));
  assert(await page.locator('.axhub-appearance-page').evaluate(e=>e.scrollHeight>e.clientHeight));
  await page.setContent(`<!doctype html><style>
    :root{--color-accent:rgb(140,60,200)}
    .Root-MhaajB{position:relative;width:300px;height:24px}
    .Range-CJS9gM{position:absolute;display:block;width:140px;height:24px}
    .ViewControls[data-ultra-warning-visible=true] [data-axhub-speed]{visibility:hidden!important;pointer-events:none!important}
  </style><style>${css}</style>
    <div class="ViewControls" data-ultra-warning-visible="true"><button data-axhub-speed="off"><svg width="16" height="16" fill="currentColor"><path d="M8 0L2 9h5l-1 7 8-10H9z"/></svg></button></div>
    <div data-model-picker-power-slider data-axhub-ultra="true"><div class="Root-MhaajB" data-orbit="false"><span class="Range-CJS9gM"></span></div></div>
    <div data-model-picker-power-slider><div class="Root-MhaajB" data-orbit="true"><span id="persistent-range" class="Range-CJS9gM"></span></div></div>`);
  for(const theme of ['light','dark'])for(const state of ['off','priority','ultrafast']){
    const actual=await page.locator('[data-axhub-speed]').evaluate((e,{theme,state})=>{
      document.documentElement.dataset.theme=theme;e.dataset.axhubSpeed=state;
      return{color:getComputedStyle(e).color,icon:getComputedStyle(e.firstElementChild).color,filter:getComputedStyle(e.firstElementChild).filter};
    },{theme,state});
    const colors=theme==='dark'?['rgb(161, 161, 170)','rgb(244, 114, 182)','rgb(139, 92, 246)']:
      ['rgb(113, 113, 122)','rgb(219, 39, 119)','rgb(109, 40, 217)'];
    assert.equal(actual.color,colors[['off','priority','ultrafast'].indexOf(state)]);
    assert.equal(actual.icon,actual.color);assert.equal(actual.filter==='none',state==='off');
    if(state==='off')assert.deepEqual(await page.locator('[data-axhub-speed]').evaluate(e=>({
      visibility:getComputedStyle(e).visibility,pointerEvents:getComputedStyle(e).pointerEvents,
    })),{visibility:'visible',pointerEvents:'auto'});
  }
  const ultra=await page.locator('[data-axhub-ultra="true"] .Range-CJS9gM').first().evaluate(e=>({
    animation:getComputedStyle(e,'::after').animationName,
    fill:getComputedStyle(e).backgroundColor,
    shadow:getComputedStyle(e).boxShadow,
  }));
  assert.equal(ultra.animation,'axhub-ultra-sweep');
  assert.notEqual(ultra.fill,'rgba(0, 0, 0, 0)');
  assert.notEqual(ultra.shadow,'none');
  const persistent=await page.locator('#persistent-range').evaluate(e=>({
    animation:getComputedStyle(e,'::after').animationName,
    shadow:getComputedStyle(e).boxShadow,
  }));
  assert.equal(persistent.animation,'none');
  assert.equal(persistent.shadow,'none');
  assert.equal(await page.evaluate(()=>document.compatMode),'CSS1Compat');
  await page.emulateMedia({reducedMotion:'reduce'});
  const reduced=await page.locator('[data-axhub-ultra="true"] .Range-CJS9gM').evaluate(e=>({
    animation:getComputedStyle(e,'::after').animationName,shadow:getComputedStyle(e).boxShadow,
    rect:e.getBoundingClientRect().toJSON(),
  }));
  assert.equal(reduced.animation,'none');
  assert.notEqual(reduced.shadow,'none');
  assert.equal(reduced.rect.width,140);assert.equal(reduced.rect.height,24);
});
