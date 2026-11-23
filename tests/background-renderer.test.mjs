import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { patchBackgroundCsp } from '../scripts/lib/desktop-integration-patches.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { mediaCspHeaders } = require('../desktop/local-media.cjs');
const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');
const available = fs.existsSync(archive);

test('native Appearance controls show full-window local image/video and restore original surfaces', {
  skip: !available, timeout: 60_000,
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
  control = await startControl(store);
  const names = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = name => asar.extractFile(archive, name.split('/').join(path.sep));
  const shared = names.find(name => name.startsWith('webview/assets/app-shared-') && name.endsWith('.js')).replace('webview', '');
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
<div class="_ComposerLayoutRoot_15oep_2" data-composer-surface-variant="opaque" data-region="composer">Composer</div></main>
<section class="bg-surface-tertiary" data-region="diff">Diff</section></div>
<script type="module" src="/fixture.js"></script></body></html>`;
  const fixtureCss = `html,body,#root{margin:0;width:100%;height:100%;overflow:hidden}
#root{display:grid;grid-template-columns:220px 1fr 220px;grid-template-rows:48px 1fr;background:var(--app-color-background-shell)}
header{grid-column:1/4;background:var(--app-color-background-application-menu)}
aside{grid-column:1;grid-row:2;background:var(--app-color-background-surface-under)}
main{grid-column:2;grid-row:2;display:flex;flex-direction:column;background:var(--app-color-background-surface)}
#settings{flex:1;padding:24px;background:var(--color-surface)}
[data-region=composer]{min-height:96px;padding:24px}
[data-region=diff]{grid-column:3;grid-row:2}
[data-region]{color:var(--color-text);font-size:14px}`;
  const fixtureJs = `
import {ggn as react,pnn as initReact,$fn as client} from ${JSON.stringify(shared)};
import {BackgroundSettings} from '/assets/axhub-appearance.js';
import {mountBackground} from '/assets/axhub-background.js';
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
initReact();const React=react();window.disposeBackground=mountBackground();
window.settingsRoot=client().createRoot(document.getElementById('settings'));
window.settingsRoot.render(React.createElement(BackgroundSettings));`;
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/Content Security Policy|Not allowed to load local resource/i.test(message.text())) errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Choose media', exact: true }).waitFor({ timeout: 5000 }).catch(error => {
    throw new Error(`${error.message}\n${errors.join('\n')}\n${page.url()}`);
  });
  const surfaces = () => page.evaluate(() => Object.fromEntries(
    ['html', 'body', '#root', '[data-region=titlebar]', '[data-region=sidebar]', '[data-region=chat]', '[data-region=composer]', '[data-region=diff]', '[data-region=settings]']
      .map(selector => { const style = getComputedStyle(document.querySelector(selector)); return [selector, { background: style.backgroundColor, image: style.backgroundImage }]; })));
  const original = await surfaces();
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  await page.getByRole('button', { name: 'Choose media', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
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
  await page.getByRole('button', { name: 'Choose media', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => { const video = document.querySelector('#axhub-background-layer video'); return video?.readyState >= 2 && video.currentTime > 0; });
  const videoAttributes = await page.locator('#axhub-background-layer video').evaluate(video => ({ loop: video.loop, muted: video.muted, playsInline: video.playsInline }));
  assert.deepEqual(videoAttributes, { loop: true, muted: true, playsInline: true });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.locator('video').evaluate(video => video.paused), true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !document.querySelector('video').paused);
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.1);
  const videoScreenshot = await page.screenshot({ path: path.join(screenshots, 'native-video.png') });
  const videoPixels = await sampleScreenshot(videoScreenshot);
  assert(videoPixels.every(([r, g, b]) => b > r * 1.5 && b > g * 1.4), `Decoded video must be visible through every region: ${JSON.stringify(videoPixels)}`);
  await page.getByRole('button', { name: /Clear|Restore default/ }).click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('axhub-custom-background'));
  assert.deepEqual(await surfaces(), original);
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  assert.equal(await page.locator('#axhub-background-layer img,#axhub-background-layer video').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.style.cssText.includes('--axhub-background-')), false);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  const originalLight = await surfaces();
  await page.evaluate(() => { window.fixtureMedia = 'image'; });
  await page.getByRole('button', { name: 'Choose media', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#axhub-background-layer img')?.naturalWidth > 0);
  const enabled = page.getByRole('switch');
  await enabled.click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('axhub-custom-background'));
  assert.deepEqual(await surfaces(), originalLight);
  assert.equal(await page.locator('#axhub-background-layer').isVisible(), false);
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(screenshots, 'verification.json'), JSON.stringify({
    archive, boundary: 'Original native controls and CSS in a headless browser shell fixture; production loopback media/store and source renderer modules; no Electron launch.',
    fullWindowLayer: layer, originalSurfaces: original, activeSurfaces: active, imagePixels: pixels,
    video: { ...videoAttributes, decodedAndPlaying: true, pauseOnBlur: true, resumeOnFocus: true, pixels: videoPixels },
    debouncedSave: true, opacityAndBlurPreview: true, restoredSurfaces: ['dark', 'light'], cspErrors: errors,
  }, null, 2) + '\n');
});
