import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { dictionaries } from '../desktop/renderer/i18n.js';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');
test('native About renders eight languages, private/public updates, contacts and packaged sponsor images', {
  skip: !fs.existsSync(archive), timeout: 90_000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-about-renderer-'));
  let browser, server;
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const files = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = name => asar.extractFile(archive, name.split('/').join(path.sep));
  const shared = files.find(name => /^webview\/assets\/app-shared-.*\.js$/.test(name)).replace('webview', '');
  const css = files.filter(name => /^webview\/assets\/(?:app-shared-|app-initial-|app-primary-).*\.css$/.test(name));
  const csp = read('webview/index.html').toString().match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/i)[0];
  const html = `<!doctype html><html lang="en" data-theme="dark" data-codex-window-type="electron"><head>
${csp}
${css.map(file => `<link rel="stylesheet" href="${file.replace('webview', '')}">`).join('')}
<link rel="stylesheet" href="/assets/axhub.css"></head><body style="background:var(--color-background-primary);color:var(--color-text)"><div id="root"></div>
<script type="module" src="/fixture.js"></script></body></html>`;
  const script = `
import {ggn as react,pnn as initReact,$fn as client} from ${JSON.stringify(shared)};
import {AxhubSettings} from '/assets/axhub-settings.js';
initReact();const React=react();window.calls=[];let callbacks=new Set();window.updateFixture={status:'idle',assets:[]};
window.axhubBridge={
invoke:async(action,data={})=>{
 window.calls.push({action,data});
 if(action==='state')return {version:'0.1.10',providers:[],models:[],kernels:['codex','claude','dsh'],gateway:{state:'stopped'},proxy:{port:8317}};
 if(action==='about-info')return {version:'0.1.10',qq:'1093394496',discord:'https://discord.gg/Ch3spfD9',update:window.updateFixture};
 if(action==='github-update-state')return window.updateFixture;
 if(action==='check-github-update'){window.updateFixture={status:window.updateMode??'private',latest:window.updateMode?'v0.1.11':undefined,notes:window.updateMode?'Release notes fixture':'',assets:window.updateMode?[{id:1,name:'AXHub-0.1.11-Setup-x64.exe',size:1024}]:[]};return window.updateFixture}
 if(action==='download-github-update'){window.updateFixture={...window.updateFixture,status:'downloading',progress:40,received:400,total:1024};callbacks.forEach(cb=>cb());await new Promise(r=>setTimeout(r,400));window.updateFixture={...window.updateFixture,status:'downloaded',asset_id:1,progress:100};callbacks.forEach(cb=>cb());return window.updateFixture}
 return true;
},subscribe:cb=>{callbacks.add(cb);return()=>callbacks.delete(cb)}};
client().createRoot(document.getElementById('root')).render(React.createElement(AxhubSettings));`;
  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end(html); return; }
    if (pathname === '/fixture.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(script); return; }
    let name = path.basename(pathname);
    const sponsor = pathname.startsWith('/assets/axhub-sponsor/');
    const local = sponsor ? path.join(root, 'desktop/assets/sponsor', name) : path.join(root, 'desktop/renderer', name);
    response.setHeader('Content-Type', /\.png$/.test(name) ? 'image/png' : /\.jpg$/.test(name) ? 'image/jpeg' :
      /\.css$/.test(name) ? 'text/css' : /\.woff2$/.test(name) ? 'font/woff2' : 'application/javascript');
    if (!process.env.AXHUB_TEST_ASAR && fs.existsSync(local)) { response.end(fs.readFileSync(local)); return; }
    const entry = `webview${pathname}`;
    if (!files.includes(entry)) { response.writeHead(404).end(); return; }
    response.end(read(entry));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    .find(file => fs.existsSync(file));
  assert(executablePath);
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/Content Security Policy|Not allowed to load local resource/i.test(message.text())) errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'About', exact: true }).click();
  await page.getByRole('button', { name: 'Check for updates', exact: true }).waitFor();
  await page.getByRole('link', { name: 'GitHub', exact: true }).click();
  await page.getByRole('button', { name: 'GitHub repository', exact: true }).click();
  await page.getByRole('button', { name: 'Open Discord', exact: true }).click();
  await page.getByRole('button', { name: 'Copy QQ', exact: true }).click();
  await page.getByText('QQ number copied.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await page.getByText(dictionaries.en.updatePrivate, { exact: true }).waitFor();
  await page.evaluate(() => { window.updateMode = 'available'; });
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await page.getByText('Release notes fixture', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByRole('progressbar', { name: 'Download progress', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Show in folder', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Show in folder', exact: true }).click();
  await page.getByRole('button', { name: 'Run installer', exact: true }).click();
  const calls = await page.evaluate(() => window.calls);
  for (const action of ['open-about-link', 'copy-contact', 'check-github-update', 'download-github-update', 'show-update-download', 'install-github-update'])
    assert(calls.some(call => call.action === action), action);
  assert.equal(calls.filter(call => call.action === 'open-about-link' && call.data.kind === 'repository').length, 2);
  const evidence = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    for (const [locale, labels] of Object.entries(dictionaries)) {
      await page.evaluate(locale => { document.documentElement.lang = locale; }, locale);
      await page.getByRole('button', { name: labels.about, exact: true }).waitFor();
      await page.getByText(labels.contactPurpose, { exact: true }).waitFor();
      const images = page.locator('.axhub-sponsors img');
      await images.first().scrollIntoViewIfNeeded();
      await page.waitForFunction(() => [...document.querySelectorAll('.axhub-sponsors img')].every(image => image.complete && image.naturalWidth > 0));
      assert.equal(await images.count(), 2);
      evidence.push({ theme, locale, images: 2 });
    }
  }
  assert.deepEqual(errors, []);
  const output = path.join(root, '.artifacts/about');
  fs.mkdirSync(output, { recursive: true });
  await page.evaluate(() => { document.documentElement.lang = 'zh-CN'; document.documentElement.dataset.theme = 'dark'; });
  await page.getByRole('button', { name: '关于', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'native-about.png'), fullPage: true });
  fs.writeFileSync(path.join(output, 'verification.json'), JSON.stringify({ evidence, errors, source: 'Original native setting components with a controlled IPC fixture' }, null, 2));
});
