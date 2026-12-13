import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { patchBackgroundCsp, patchNativeFloatingLayers } from '../scripts/lib/desktop-integration-patches.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { mediaCspHeaders } = require('../desktop/local-media.cjs');
const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');
const available = fs.existsSync(archive);

test('native Appearance controls show full-window local image/video and restore original surfaces', {
  skip: !available, timeout: 120_000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-background-renderer-'));
  let control, server, browser;
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (control) await control.close();
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-background-renderer-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const fixture = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/background-media.json'), 'utf8'));
  const imageFile = path.join(directory, 'image 中文 #.png'), videoFile = path.join(directory, 'video 中文 #.webm');
  fs.writeFileSync(imageFile, Buffer.from(fixture.image, 'base64'));
  fs.writeFileSync(videoFile, Buffer.from(fixture.video, 'base64'));
  const store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveBackground({ surface_overlay_opacity: 0 });
  control = await startControl(store);
  const names = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = name => asar.extractFile(archive, name.split('/').join(path.sep));
  const shared = names.find(name => name.startsWith('webview/assets/app-shared-') && name.endsWith('.js')).replace('webview', '');
  const initial = names.find(name => /^webview\/assets\/app-initial-.*\.js$/.test(name)).replace('webview', '');
  const initialSource = patchNativeFloatingLayers(read(`webview${initial}`).toString());
  assert(initialSource.includes('MIt as Zzn') && initialSource.includes('IIt as Qzn'), 'Use the pinned original submit component');
  const userMessage = read(names.find(name => /^webview\/assets\/user-message-[a-f0-9]+\.js$/.test(name))).toString();
  assert(userMessage.includes('relative flex w-full flex-col rounded-3xl bg-text/5 dark:bg-primary-soft'));
  const styles = names.filter(name => /^webview\/assets\/(?:app-shared-|app-initial-|app-primary-).*\.css$/.test(name));
  const baselineHtml = read('webview/index.html').toString();
  const meta = patchBackgroundCsp(baselineHtml).match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/i)[0];
  const html = `<!doctype html><html lang="en" data-theme="dark" data-codex-window-type="electron"><head>${meta}
${styles.map(name => `<link rel="stylesheet" href="${name.replace('webview', '')}">`).join('')}
<link rel="stylesheet" href="/assets/axhub.css"><link rel="stylesheet" href="/fixture.css"></head><body>
<div id="root" data-app-shell-frame data-app-shell-unified-tab-strip="true">
<header data-app-shell-titlebar data-region="titlebar">AXHub</header>
<aside class="app-shell-left-panel" data-region="sidebar">Projects</aside>
<main data-app-shell-page-surface="true" data-app-shell-main-surface="default" class="_MainContentSurface_yl8z4_2" data-region="chat">
<section id="settings" data-region="settings"></section>
<div class="_ComposerLayoutRoot_15oep_2" data-composer-surface-variant="opaque" data-region="composer"><div id="submit-controls"></div></div></main>
<section class="bg-surface-tertiary" data-region="diff">Diff
<form id="message-edit" class="relative flex w-full flex-col rounded-3xl bg-text/5 dark:bg-primary-soft"><div contenteditable="true">Edited message</div><div id="edit-submit"></div></form>
<select class="axhub-kernel"><option>Claude</option></select>
<div id="tool-card" class="rounded-lg border">Tool call</div>
<div data-markdown-copy="code-block">Code block</div>
<div class="diffs-container">Diff card</div>
</section></div>
<div id="portals"><div role="menu">Model picker</div><div role="dialog">Reasoning slider</div><div role="alertdialog">Confirm</div><div data-sonner-toast role="alert">Error toast</div><div id="settings-card" class="rounded-2xl border">Settings card</div></div>
<script type="module" src="/fixture.js"></script></body></html>`;
  const fixtureCss = `html,body,#root{margin:0;width:100%;height:100%;overflow:hidden}
#root{display:grid;grid-template-columns:220px 1fr 220px;grid-template-rows:48px 1fr;background:var(--app-color-background-shell)}
header{grid-column:1/4;background:var(--app-color-background-application-menu)}
aside{grid-column:1;grid-row:2;background:var(--app-color-background-surface-under)}
main{grid-column:2;grid-row:2;display:flex;flex-direction:column;background:var(--app-color-background-surface)}
#settings{flex:1;min-height:0;overflow:auto;padding:24px;background:var(--color-surface)}
[data-region=composer]{min-height:96px;padding:24px}
[data-region=diff]{grid-column:3;grid-row:2}
[data-region]{color:var(--color-text);font-size:14px}
#submit-controls{display:flex;gap:12px}
#portals{position:fixed;top:80px;left:16px;width:185px;z-index:20}
#portals>*{margin-bottom:12px;padding:12px;border-radius:var(--radius-lg)}
[data-region=diff]>:is(div,form){margin:12px;padding:12px}`;
  const fixtureJs = `
import {ggn as react,pnn as initReact,$fn as client} from ${JSON.stringify(shared)};
import {BackgroundSettings} from '/assets/axhub-appearance.js';
import {mountBackground} from '/assets/axhub-background.js';
import {mountStartupAnimation} from '/assets/startup-animation.js';
import {Button} from '/assets/axhub-native-ui.js';
import {Zzn as SubmitButton,Qzn as initSubmitButton} from ${JSON.stringify(initial)};
const callbacks=new Set();window.fixtureMedia='image';window.savedBackgrounds=[];
window.axhubBridge={
 invoke:async(action,data={})=>{
  const response=await fetch('/fixture/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...data,fixtureMedia:window.fixtureMedia})});
  if(!response.ok)throw Error(await response.text());
  const state=await response.json();
  if(action==='save-background'){window.savedBackgrounds.push(data);for(const callback of callbacks)callback();}
  return state;
 },
 subscribe:callback=>{callbacks.add(callback);return()=>callbacks.delete(callback)}
};
initReact();initSubmitButton();const React=react();window.disposeBackground=mountBackground();
const icon=({className})=>React.createElement('svg',{className,viewBox:'0 0 20 20',width:20,height:20},React.createElement('path',{fill:'currentColor',d:'M4 4h12v12H4z'}));
client().createRoot(document.getElementById('submit-controls')).render(React.createElement(React.Fragment,null,
 React.createElement(SubmitButton,{ariaLabel:'Send',Icon:icon,onClick:()=>{window.sent=true}}),
 React.createElement(SubmitButton,{ariaLabel:'Stop',Icon:icon,onClick:()=>{window.stopped=true}}),
 React.createElement(SubmitButton,{ariaLabel:'Send disabled',disabled:true,Icon:icon})));
client().createRoot(document.getElementById('edit-submit')).render(React.createElement(Button,{type:'submit',color:'primary',size:'toolbar'},'Send edit'));
window.settingsRoot=client().createRoot(document.getElementById('settings'));
window.settingsRoot.render(React.createElement(BackgroundSettings));window.mountStartup=mountStartupAnimation;window.mountBackground=mountBackground;`;
  const saves = [];
  server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      if (pathname === '/') {
        response.writeHead(200, mediaCspHeaders({ 'Content-Type': 'text/html' }, control.url));
        response.end(html); return;
      }
      if (pathname.startsWith('/fixture/')) {
        let body = '';
        for await (const chunk of request) body += chunk;
        const input = JSON.parse(body || '{}');
        response.setHeader('Content-Type', 'application/json');
        if (pathname === '/fixture/choose-file') response.end(JSON.stringify(input.fixtureMedia === 'video' ? videoFile : imageFile));
        else {
          if (pathname === '/fixture/save-background') {
            saves.push(input);
            store.saveBackground(input);
          }
          response.end(JSON.stringify(store.state()));
        }
        return;
      }
      if (pathname === '/fixture.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(fixtureJs); return; }
      if (pathname === '/fixture.css') { response.setHeader('Content-Type', 'text/css'); response.end(fixtureCss); return; }
      if (pathname === initial) { response.setHeader('Content-Type','application/javascript'); response.end(initialSource); return; }
      const asset = pathname.startsWith('/assets/') ? path.basename(pathname) : '';
      const source = path.join(root, 'desktop/renderer', asset);
      if (asset && fs.existsSync(source) && !process.env.AXHUB_TEST_ASAR) {
        response.setHeader('Content-Type', asset.endsWith('.css') ? 'text/css' : 'application/javascript');
        response.end(fs.readFileSync(source)); return;
      }
      const name = `webview${decodeURIComponent(pathname)}`;
      if (!names.includes(name)) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : name.endsWith('.woff2') ? 'font/woff2' : 'application/javascript');
      response.end(read(name));
    } catch (error) { response.writeHead(500).end(error.message); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
  assert(executablePath, 'A local Chromium browser is required');
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', locale: 'en-US' });
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/Content Security Policy|Not allowed to load local resource/i.test(message.text())) errors.push(message.text()); });
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith('/fixture/')) requests.push({ action: pathname.slice('/fixture/'.length), status: response.status() });
  });
  page.on('requestfailed', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/fixture/') || pathname.endsWith('.js'))
      requests.push({ action: pathname.startsWith('/fixture/') ? pathname.slice('/fixture/'.length) : 'module', failed: true });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  // The native React root commits asynchronously after module/network readiness.
  // Share the normal bounded Playwright budget with the remaining UI assertions.
  await page.getByRole('button', { name: 'Choose media', exact: true }).first().waitFor({ timeout: 30_000 }).catch(async error => {
    const state = await page.evaluate(() => ({
      ready: document.readyState, locale: document.documentElement.lang,
      mounted: document.querySelector('#settings')?.childElementCount ?? 0,
      buttons: document.querySelectorAll('#settings button').length,
      alerts: document.querySelectorAll('#settings [role=alert]').length,
    })).catch(() => ({ unavailable: true }));
    throw new Error(`${error.message}\n${errors.join('\n')}\n${JSON.stringify({ state, requests })}`);
  });
  const surfaces = () => page.evaluate(() => Object.fromEntries(
    ['html', 'body', '#root', '[data-region=titlebar]', '[data-region=sidebar]', '[data-region=chat]', '[data-region=composer]', '[data-region=diff]', '[data-region=settings]']
      .map(selector => { const style = getComputedStyle(document.querySelector(selector)); return [selector, { background: style.backgroundColor, image: style.backgroundImage }]; })));
  const original = await surfaces();
  await page.evaluate(() => { window.disposeBackground(); window.disposeBackground=window.mountBackground(); });
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  await page.getByRole('button', { name: 'Choose media', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Crop & zoom' }).waitFor();
  const framingDialog = page.getByRole('dialog', { name: 'Crop & zoom' });
  await framingDialog.getByRole('button',{name:'Cover',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Contain',exact:true}).click();
  await framingDialog.getByRole('button',{name:'Contain',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Cover',exact:true}).click();
  await framingDialog.getByRole('slider', { name:'Zoom',exact:true }).fill('200');
  const previewRect = await framingDialog.locator('.axhub-framing-preview').boundingBox();
  await page.mouse.move(previewRect.x+previewRect.width/2,previewRect.y+previewRect.height/2);
  await page.mouse.down(); await page.mouse.move(previewRect.x+previewRect.width/2+80,previewRect.y+previewRect.height/2+35); await page.mouse.up();
  await page.getByRole('dialog', { name: 'Crop & zoom' }).getByRole('button', { name: 'Save changes' }).click();
  await page.waitForFunction(() => window.savedBackgrounds.at(-1)?.scale === 2);
  assert.equal(store.data.background.scale,2);
  assert(store.data.background.offsetX > 0);
  await page.getByRole('button', {name:'Crop & zoom',exact:true}).first().click();
  await framingDialog.getByRole('button',{name:'Center & reset'}).click();
  await framingDialog.getByRole('button',{name:'Save changes'}).click();
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
  // Cold-mount the persisted media, then simulate host class/layer replacement.
  await page.evaluate(() => { window.disposeBackground(); window.disposeBackground=window.mountBackground(); });
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
  await page.evaluate(() => { document.documentElement.classList.remove('axhub-custom-background'); document.querySelector('#axhub-background-layer').remove(); });
  await page.waitForFunction(() => document.documentElement.classList.contains('axhub-custom-background') && document.querySelector('#axhub-background-layer')?.isConnected);
  assert(!await page.locator('#axhub-background-layer img').getAttribute('src').then(value => value.startsWith('file:')));
  const layer = await page.locator('#axhub-background-layer').evaluate(element => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return { firstBodyChild: document.body.firstElementChild === element, x: rect.x, y: rect.y, width: rect.width, height: rect.height, position: style.position, pointerEvents: style.pointerEvents };
  });
  assert.deepEqual(layer, { firstBodyChild: true, x: 0, y: 0, width: 1440, height: 1000, position: 'fixed', pointerEvents: 'none' });
  const active = await surfaces();
  for (const [selector, style] of Object.entries(active)) {
    const alpha = style.background.startsWith('rgba(') ? Number(style.background.match(/,\s*([\d.]+)\)$/)[1])
      : style.background.includes('/') ? Number(style.background.match(/\/\s*([\d.]+)/)[1]) : 1;
    assert(alpha < 0.35, `${selector} still has an opaque background: ${style.background}`);
  }
  const screenshots = path.join(root, '.artifacts/background');
  fs.mkdirSync(screenshots, { recursive: true });
  const imageScreenshot = await page.screenshot({ path: path.join(screenshots, 'native-image.png') });
  const sampleScreenshot = data => page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return [[800, 30], [100, 800], [300, 820], [800, 960], [1300, 800], [1000, 700]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
  }, data.toString('base64'));
  const pixels = await sampleScreenshot(imageScreenshot);
  assert(pixels.every(([r, g, b]) => r > g * 1.4 && g > b * 1.15), `Image must be visible through every region: ${JSON.stringify(pixels)}`);
  await page.locator('input[type=range]').nth(0).evaluate(input => {
    for (const value of ['50', '65', '75']) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--axhub-background-overlay-opacity') === '0.75');
  await page.waitForFunction(() => window.savedBackgrounds.at(-1)?.overlay_opacity === 75);
  assert.equal(saves.filter(value => value.overlay_opacity === 75).length, 1);
  assert.equal(saves.some(value => [50, 65].includes(value.overlay_opacity)), false);
  await page.locator('input[type=range]').nth(1).evaluate(input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '70');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('input[type=range]').nth(2).evaluate(input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '12');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const style = getComputedStyle(document.querySelector('#axhub-background-layer img'));
    return style.opacity === '0.7' && style.filter === 'blur(12px)';
  });
  await page.waitForFunction(() => window.savedBackgrounds.at(-1)?.blur === 12 && window.savedBackgrounds.at(-1)?.background_opacity === 70);
  await page.evaluate(() => { window.fixtureMedia = 'video'; });
  await page.getByRole('button', { name: 'Choose media', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Crop & zoom' }).getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('dialog', { name: 'Crop & zoom' }).waitFor({ state: 'detached' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => { const video = document.querySelector('#axhub-background-layer video'); return video?.readyState >= 2 && video.currentTime > 0; });
  const videoAttributes = await page.locator('#axhub-background-layer video').evaluate(video => ({ loop: video.loop, muted: video.muted, playsInline: video.playsInline }));
  assert.deepEqual(videoAttributes, { loop: true, muted: true, playsInline: true });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.locator('#axhub-background-layer video').evaluate(video => video.paused), true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !document.querySelector('#axhub-background-layer video').paused);
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer video').currentTime > 0.1);
  const videoScreenshot = await page.screenshot({ path: path.join(screenshots, 'native-video.png') });
  const videoPixels = await sampleScreenshot(videoScreenshot);
  assert(videoPixels.every(([r, g, b]) => b > r * 1.5 && b > g * 1.4), `Decoded video must be visible through every region: ${JSON.stringify(videoPixels)}`);
  await page.getByRole('button', { name: /Clear|Restore default/ }).first().click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('axhub-custom-background'));
  assert.deepEqual(await surfaces(), original);
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  assert.equal(await page.locator('#axhub-background-layer img,#axhub-background-layer video').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.style.cssText.includes('--axhub-background-')), false);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  const originalLight = await surfaces();
  await page.evaluate(() => { window.fixtureMedia = 'image'; });
  await page.getByRole('button', { name: 'Choose media', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Crop & zoom' }).getByRole('button', { name: 'Save changes' }).click();
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
  const enabled = page.getByRole('switch').first();
  await enabled.click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('axhub-custom-background'));
  assert.deepEqual(await surfaces(), originalLight);
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  const independentSelectors = [
    '[data-region=composer]', '#message-edit', '.axhub-kernel', '#tool-card',
    '[data-markdown-copy=code-block]', '.diffs-container', '[role=menu]', '[role=dialog]',
    '[role=alertdialog]', '[data-sonner-toast]', '#settings-card',
  ];
  const inspectIndependent = () => page.evaluate(selectors => Object.fromEntries(selectors.map(selector => {
    const style = getComputedStyle(document.querySelector(selector));
    return [selector, { background: style.backgroundColor, color: style.color, border: style.borderColor,
      shadow: style.boxShadow, filter: style.backdropFilter }];
  })), independentSelectors);
  const inspectButtons = () => page.locator('#submit-controls button,#edit-submit button').evaluateAll(buttons => buttons.map(button => {
    const style = getComputedStyle(button), icon = button.querySelector('svg');
    return { label: button.getAttribute('aria-label') || button.textContent, background: style.backgroundColor,
      color: style.color, icon: icon ? getComputedStyle(icon).color : style.color, opacity: style.opacity,
      disabled: button.disabled, outline: style.outlineStyle, actionText: style.getPropertyValue('--axhub-action-text'),
      gray: style.getPropertyValue('--gray-0'), parentTheme: button.closest('[data-theme]')?.getAttribute('data-theme'),
      attributes: [button.type, button.getAttribute('data-color'), button.getAttribute('data-variant'), button.className] };
  }));
  const contrast = (a, b) => {
    const luminance = value => {
      const [r, g, b] = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => v / 255)
        .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  };
  const panelResults = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const beforePanels = await inspectIndependent(), beforeButtons = await inspectButtons();
    await page.getByRole('button', { name: 'Choose media', exact: true }).first().click();
    await page.getByRole('dialog', { name: 'Crop & zoom' }).getByRole('button', { name: 'Save changes' }).click();
    await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
    const panelSlider = page.locator('input[type=range]').nth(3);
    await panelSlider.evaluate(input => {
      for (const value of ['35', '60', '82']) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--axhub-surface-overlay-opacity') === '0.82');
    await page.waitForFunction(() => window.savedBackgrounds.at(-1)?.surface_overlay_opacity === 82);
    assert.equal(saves.some(value => [35, 60].includes(value.surface_overlay_opacity)), false, 'Surface drags must persist only the debounced value');
    const panels = await inspectIndependent(), buttons = await inspectButtons();
    for (const [selector, style] of Object.entries(panels)) {
      if (selector === '[role=menu]') assert.notEqual(style.background, 'rgba(0, 0, 0, 0)', `${theme}: menus must retain a readable frosted surface`);
      else assert.match(style.background, /0\.82\)$/, `${theme}:${selector} must use the independent opacity: ${style.background}`);
      assert.equal(style.filter, 'blur(10px)', `${theme}:${selector}`);
      assert.notEqual(style.shadow, 'none', `${theme}:${selector} needs a visible outline`);
    }
    for (const button of buttons) {
      assert(!button.background.startsWith('rgba'), `${theme}:${button.label} must remain solid`);
      assert(!button.icon.startsWith('rgba') && contrast(button.background, button.icon) >= 4.5, `${theme}:${button.label} lost icon contrast: ${JSON.stringify(button)}`);
      if (!button.disabled) assert.equal(button.opacity, '1');
    }
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await send.hover();
    await page.waitForFunction(color => getComputedStyle(document.querySelector('#submit-controls button')).backgroundColor !== color, buttons[0].background);
    const hovered = (await inspectButtons())[0];
    assert.notEqual(hovered.background, buttons[0].background);
    assert(contrast(hovered.background, hovered.icon) >= 4.5);
    await page.keyboard.press('Tab');
    await send.focus();
    await page.keyboard.press('Tab');
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    assert.equal(await stop.evaluate(button => getComputedStyle(button).outlineStyle), 'solid');
    await send.click();
    await stop.click();
    assert.equal(await page.evaluate(() => window.sent && window.stopped), true);
    await page.mouse.move(1, 1);
    await page.locator('input[type=range]').nth(0).evaluate(input => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '15');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.deepEqual(await inspectIndependent(), panels, 'Global overlay must not change independent panels');
    for (const value of ['0', '100']) {
      await panelSlider.fill(value);
      await page.waitForFunction(opacity => document.documentElement.style.getPropertyValue('--axhub-surface-overlay-opacity') === opacity,
        String(Number(value) / 100));
      const color = (await inspectIndependent())['#tool-card'].background;
      assert(value === '0' ? /(?:,\s*0\)|\/\s*0\))$/.test(color) : !color.startsWith('rgba'), `Panel opacity endpoint ${value}: ${color}`);
      assert(!(await inspectIndependent())['[role=menu]'].background.startsWith('rgba'), 'Floating menus stay opaque at every panel opacity');
    }
    await panelSlider.fill('82');
    await page.getByRole('switch').nth(1).click();
    for (const color of ['#ffffff', '#000000']) {
      await page.getByRole('textbox', { name: 'Surface overlay color' }).count().then(async count => {
        const picker = count ? page.getByRole('textbox', { name: 'Surface overlay color' }) : page.locator('input[type=color]').nth(1);
        await picker.fill(color);
      });
      await page.waitForFunction(color => document.documentElement.style.getPropertyValue('--axhub-surface-overlay-color') === color, color);
      const custom = (await inspectIndependent())['#tool-card'];
      assert(contrast(color === '#ffffff' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)', custom.color) >= 4.5);
    }
    await page.getByRole('switch').nth(1).click();
    await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--axhub-surface-overlay-color'));
    await page.screenshot({ path: path.join(screenshots, `native-surfaces-${theme}.png`) });
    panelResults.push({ theme, panels, buttons, hovered, restore: true });
    await enabled.click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('axhub-custom-background'));
    await send.evaluate(button => button.blur());
    assert.deepEqual(await inspectIndependent(), beforePanels, `${theme}: independent styles must restore exactly`);
    assert.deepEqual(await inspectButtons(), beforeButtons, `${theme}: submit styles must restore exactly`);
    assert.equal(await page.evaluate(() => /--axhub-(?:background|surface)-/.test(document.documentElement.style.cssText)), false);
  }
  // Startup uses the same scoped Range media; skip must immediately pause and remove it.
  store.saveStartupAnimation({enabled:true,source_path:videoFile,muted:true});
  await page.evaluate(() => { window.disposeStartup=window.mountStartup(); });
  await page.locator('.axhub-startup-animation video').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.axhub-startup-animation').waitFor({state:'detached'});
  store.saveStartupAnimation({enabled:true,source_path:path.join(directory,'missing.mp4')});
  await page.evaluate(async () => { window.disposeStartup(); window.disposeStartup=window.mountStartup(); await new Promise(resolve=>setTimeout(resolve,100)); });
  assert.equal(await page.locator('.axhub-startup-animation').count(),0);
  await page.evaluate(() => window.disposeStartup());
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(screenshots, 'verification.json'), JSON.stringify({
    archive, boundary: 'Original native controls and CSS in a headless browser shell fixture; production loopback media/store and source renderer modules; no Electron launch.',
    fullWindowLayer: layer, originalSurfaces: original, activeSurfaces: active, imagePixels: pixels,
    video: { ...videoAttributes, decodedAndPlaying: true, pauseOnBlur: true, resumeOnFocus: true, pixels: videoPixels },
    debouncedSave: true, opacityAndBlurPreview: true, panelResults, restoredSurfaces: ['dark', 'light'], cspErrors: errors,
  }, null, 2) + '\n');
});
