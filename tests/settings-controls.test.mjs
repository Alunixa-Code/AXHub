import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { patchNativeFloatingLayers } from '../scripts/lib/desktop-integration-patches.mjs';
import { dictionaries } from '../desktop/renderer/i18n.js';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');

test('original native settings menus remain clickable above inputs and save validates live in both themes', {
  skip: !fs.existsSync(archive), timeout: 120000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-settings-controls-'));
  const store = new HubStore(directory, { isEncryptionAvailable: () => false });
  const p = { id: 'one', name: 'Provider One', base_url: 'https://example.test/v1', protocol: 'responses', auto_compact_percent: 99 };
  store.saveProvider(p);
  store.saveModel({ id: 'model-one', name: 'Model One', model: 'fixture-model', provider_id: p.id, kernel: 'codex', context_window: 1000000 });
  const protocolCases = [
    ['claude-sonnet-5-5', 'anthropic_messages'],
    ['gpt-6.2-sol', 'responses'],
    ['deepseek-v4.1-flash', 'chat_completions'],
    ['gemini-4-hydrogen', 'gemini_native'],
  ];
  for (const [model, protocol] of protocolCases)
    store.saveProvider({ ...p, id: model, name: `DeepSeek Gemini Anthropic Gateway ${model}`, protocol });
  let browser, server, gatewayRunning = true, builtinHasKey = false;
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const names = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = name => asar.extractFile(archive, name.split('/').join(path.sep));
  const shared = names.find(name => /^webview\/assets\/app-shared-.*\.js$/.test(name)).replace('webview', '');
  const initial = names.find(name => /^webview\/assets\/app-initial-.*\.js$/.test(name));
  const patchedInitial = patchNativeFloatingLayers(read(initial).toString());
  assert.equal(patchNativeFloatingLayers(patchedInitial), patchedInitial);
  const styles = names.filter(name => /^webview\/assets\/(?:app-shared-|app-initial-|app-primary-).*\.css$/.test(name));
  const html = `<!doctype html><html lang="en" data-theme="dark"><head>
${styles.map(name => `<link rel="stylesheet" href="${name.replace('webview', '')}">`).join('')}
<link rel="stylesheet" href="/assets/axhub.css"><style>
html,body,#root{margin:0;min-height:100%;width:100%}
#root{position:relative;z-index:1;padding:24px;box-sizing:border-box}
#fixture-host{width:960px;max-width:100%;margin:auto}
#fixture-composer{position:fixed;bottom:0;right:0}
</style></head><body><div id="root"><div id="fixture-host"></div>
<form id="fixture-composer" data-codex-composer-root><div contenteditable="true" role="textbox"></div></form></div>
<script type="module" src="/fixture.js"></script></body></html>`;
  const script = `import {ggn as react,pnn as initReact,$fn as client} from ${JSON.stringify(shared)};
import {AxhubSettings} from '/assets/axhub-settings.js';
import {BackgroundSettings} from '/assets/axhub-appearance.js';
import {LocalRules} from '/assets/axhub-local-rules.js';
import {mountComposerRoute} from '/assets/composer-route.js';
const callbacks=new Set();
window.axhubBridge={invoke:async(action,data={})=>{
 const response=await fetch('/fixture/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
 if(!response.ok)throw Error(await response.text());
 const result=await response.json();if(action.startsWith('save-')||action==='select')for(const cb of callbacks)cb();return result;
},subscribe:cb=>{callbacks.add(cb);return()=>callbacks.delete(cb)}};
initReact();const React=react();const view=client().createRoot(document.getElementById('fixture-host'));
window.showSettings=()=>view.render(React.createElement(AxhubSettings));
window.showAppearance=()=>view.render(React.createElement(BackgroundSettings));
window.showRules=()=>view.render(React.createElement(LocalRules));
window.showSettings();window.disposeComposer=mountComposerRoute();`;
  const calls = [];
  server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end(html); return; }
      if (pathname === '/fixture.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(script); return; }
      if (pathname.startsWith('/fixture/')) {
        let body = '';
        for await (const chunk of request) body += chunk;
        const data = JSON.parse(body || '{}'), action = pathname.slice('/fixture/'.length);
        calls.push({ action, data });
        let result = { ...store.state(), version: 'test', gateway: { state: gatewayRunning ? 'running' : 'stopped' } };
        if (action === 'save-model') store.saveModel(data);
        if (action === 'save-provider') store.saveProvider(data);
        if (action === 'save-background') result = store.saveBackground(data);
        if (action === 'save-image-generation') store.saveImageGeneration(data);
        if (action === 'select') store.select(data);
        if (action === 'stop-proxy') gatewayRunning = false;
        if (['fetch-models', 'test-provider'].includes(action)) result = { models: ['fetched-model'], latency_ms: 1 };
        if (action === 'read-instructions') result = store.instructions(data.scope);
        if (action === 'save-instructions') result = store.instructions(data.scope, data.content);
        if (action === 'builtin-save') builtinHasKey=true;
        if (action === 'builtin-state' || action === 'builtin-measure' || action === 'builtin-save') result = { nodes: ['https://cdn.9527.codes','https://9527.codes'], node: 'https://9527.codes', probes: [{ node:'https://9527.codes',ok:true,ms:12 }], user_id:'42',has_key:builtinHasKey };
        if (action === 'builtin-account') result = { quota:123,groups:{default:{},special:{}},tokens:[{id:1,name:'Fixture token',status:1,group:'default',remain_quota:100}],models:['gpt-fixture','gemini-fixture'] };
        if (action === 'builtin-models') result = data.group==='special'?['gemini-fixture']:['gpt-fixture','gemini-fixture'];
        if (action === 'builtin-sync') result = {configured:data.models.length};
        if (action === 'proxy-accounts') result = { files: [] };
        if (action === 'proxy-oauth-pending') result = [];
        if (action === 'proxy-routing-strategy') result = { strategy: 'round-robin' };
        if (action === 'confirm') result = true;
        if (action === 'proxy-config') result = { content: '{}' };
        if (action === 'repair-shared-history') result = { files_scanned: 3, files_repaired: 2, database_rows_repaired: 1, busy: 0, parse_errors: 0 };
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result)); return;
      }
      if (pathname === initial.replace('webview', '')) {
        response.setHeader('Content-Type', 'application/javascript'); response.end(patchedInitial); return;
      }
      const asset = pathname.startsWith('/assets/') ? path.basename(pathname) : '';
      const local = path.join(root, 'desktop/renderer', asset);
      if (asset && fs.existsSync(local) && !process.env.AXHUB_TEST_ASAR) {
        response.setHeader('Content-Type', asset.endsWith('.css') ? 'text/css' : 'application/javascript');
        response.end(fs.readFileSync(local)); return;
      }
      const name = `webview${decodeURIComponent(pathname)}`;
      if (!names.includes(name)) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : name.endsWith('.woff2') ? 'font/woff2' : 'application/javascript');
      response.end(read(name));
    } catch (error) { response.writeHead(400).end(error.message); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
  assert(executablePath, 'A local Chromium browser is required');
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  const tr = dictionaries.en, results = [];
  const tab = name => page.locator('nav[aria-label=AXHub]').getByRole('button', { name, exact: true });
  async function select(current, next, scope = page) {
    await scope.getByRole('button', { name: current, exact: true }).click();
    const item = page.getByRole('menuitemradio', { name: next, exact: true });
    await item.waitFor({ state: 'visible', timeout: 5000 });
    await item.scrollIntoViewIfNeeded();
    const metrics = await item.evaluate(element => {
      const menu = element.closest('[role=menu]'), style = getComputedStyle(menu);
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
      context.fillStyle = style.backgroundColor; context.fillRect(0, 0, 1, 1);
      const backgroundAlpha = context.getImageData(0, 0, 1, 1).data[3] / 255;
      const box = element.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const ancestors = [];
      for (let node = menu; node && node !== document.body; node = node.parentElement) ancestors.push({ tag: node.tagName, id: node.id, className: node.className });
      return { clickable: element === hit || element.contains(hit), background: style.backgroundColor, backgroundAlpha, ancestors,
        outsideRoot: !document.querySelector('#root').contains(menu), pointerEvents: style.pointerEvents };
    });
    assert(metrics.clickable, `${current} → ${next} is covered: ${JSON.stringify(metrics)}`);
    assert(metrics.outsideRoot, 'Menus must portal outside settings cards to body');
    assert.equal(metrics.pointerEvents, 'auto');
    if (await page.locator('html.axhub-custom-background').count())
      assert(metrics.backgroundAlpha > 0.5 && metrics.backgroundAlpha < 1,
        `Menus must use a translucent readable surface: ${metrics.background} (${metrics.backgroundAlpha})`);
    if (current === tr.chooseProvider) await page.screenshot({ path: path.join(root, '.artifacts/settings-controls', `provider-menu-${await page.locator('html').getAttribute('data-theme')}.png`) });
    await item.click();
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    results.push({ current, next, ...metrics });
  }
  const screenshotDirectory = path.join(root, '.artifacts/settings-controls');
  fs.mkdirSync(screenshotDirectory, { recursive: true });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.add('axhub-custom-background');
      document.documentElement.style.setProperty('--axhub-surface-overlay-opacity', '0');
    }, theme);
    await tab(tr.providers).click();
    await page.getByRole('button', { name: tr.addProvider, exact: true }).click();
    let form = page.locator('form[data-axhub-record-form]');
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isDisabled());
    await form.getByRole('alert').filter({ hasText: tr.saveBlocked }).waitFor();
    await form.locator('[name=id]').fill(`p-${theme}`);
    await form.locator('[name=name]').fill(`Provider ${theme}`);
    await select('OpenAI Responses', 'Chat Completions');
    await select(tr.autoCompactDefault, tr.autoCompactCustom);
    await form.locator('[name=auto_compact_percent]').fill('');
    assert(await form.locator('[name=auto_compact_percent]').isVisible(), 'Clearing a number while typing must not hide the field');
    await form.locator('[name=auto_compact_percent]').fill('0');
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isDisabled());
    await form.locator('[name=auto_compact_percent]').fill('101');
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isDisabled());
    await form.locator('[name=auto_compact_percent]').fill('99');
    await form.getByText(/990,000/).waitFor();
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isEnabled());
    await form.getByRole('button', { name: tr.save, exact: true }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(store.state().providers.find(p => p.id === `p-${theme}`).auto_compact_percent, 99);
    assert.equal(store.state().providers.find(p => p.id === `p-${theme}`).protocol, 'chat_completions');
    await tab(tr.models).click();
    await page.getByRole('button', { name: tr.addModel, exact: true }).click();
    form = page.locator('form[data-axhub-record-form]');
    await form.locator('[name=id]').fill(`m-${theme}`);
    await form.locator('[name=name]').fill(`Model ${theme}`);
    await form.locator('[name=model]').fill('fixture-model');
    assert(await form.getByRole('button', { name: tr.fetchModels, exact: true }).isDisabled());
    await select(tr.chooseProvider, 'Provider One');
    assert(await form.getByRole('button', { name: tr.fetchModels, exact: true }).isEnabled());
    await select('Codex', 'Claude Code');
    await form.locator('[name=context_window]').fill('0');
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isDisabled());
    await form.locator('[name=context_window]').fill('1000000');
    assert(await form.getByRole('button', { name: tr.save, exact: true }).isEnabled());
    await form.getByRole('button', { name: tr.fetchModels, exact: true }).click();
    await form.getByText(/1.*ms/).waitFor();
    await page.screenshot({ path: path.join(screenshotDirectory, `model-form-${theme}.png`) });
    await form.getByRole('button', { name: tr.save, exact: true }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(store.state().models.find(m => m.id === `m-${theme}`).context_window, 1000000);
  }
  const confirmationsBefore = calls.filter(call => call.action === 'confirm').length;
  for (const [model] of protocolCases) {
    await page.getByRole('button', { name: tr.addModel, exact: true }).click();
    const form = page.locator('form[data-axhub-record-form]');
    await form.locator('[name=id]').fill(`matched-${model}`);
    await form.locator('[name=name]').fill(model);
    await form.locator('[name=model]').fill(model);
    await select(tr.chooseProvider, `DeepSeek Gemini Anthropic Gateway ${model}`);
    await form.getByRole('button', { name: tr.save, exact: true }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(store.state().models.find(item => item.id === `matched-${model}`).provider_id, model);
    assert.equal(calls.filter(call => call.action === 'confirm').length, confirmationsBefore, model);
  }
  await page.getByRole('button', { name: tr.addModel, exact: true }).click();
  const wrongForm = page.locator('form[data-axhub-record-form]');
  await wrongForm.locator('[name=id]').fill('mismatched-claude');
  await wrongForm.locator('[name=name]').fill('Claude mismatch');
  await wrongForm.locator('[name=model]').fill('claude-sonnet-5-5');
  await select(tr.chooseProvider, 'Provider One');
  await wrongForm.getByRole('button', { name: tr.save, exact: true }).click();
  await wrongForm.waitFor({ state: 'hidden' });
  assert.equal(calls.filter(call => call.action === 'confirm').length, confirmationsBefore + 1);
  await tab(tr.imageGeneration).click();
  await page.getByText(tr.mediaLegacyImage, { exact: true }).click();
  const legacyImage = page.locator('details.axhub-legacy-image-settings');
  await select('OpenAI Images', 'Gemini Native', legacyImage);
  await select('Auto', 'High', legacyImage);
  await tab(tr.instructions).click();
  await select(tr.global, 'Claude Code');
  await page.locator('[name=instructions]').fill('Fixture instruction');
  assert(await page.getByRole('button', { name: tr.save, exact: true }).isEnabled());
  await tab(tr.accounts).click();
  await select(tr.providerCodex, tr.providerClaude);
  await select(tr.poolRoundRobin, tr.poolFillFirst);
  await tab(tr.runtime).click();
  const repairButton = page.getByRole('button', { name: tr.repairSharedHistory, exact: true });
  await repairButton.click();
  await page.getByText(tr.historyRepairResult.replace('{files}', '2').replace('{rows}', '1').replace('{busy}', '0'), { exact: true }).waitFor();
  assert(await repairButton.isEnabled());
  assert.equal(calls.filter(call => call.action === 'repair-shared-history').length, 1);
  const port = page.getByRole('spinbutton');
  assert(await port.first().isDisabled());
  assert(await page.getByText(tr.gatewayStopHint, { exact: true }).count());
  await page.getByRole('button', { name: tr.stop, exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[name=proxy-port]').disabled);
  assert(await port.first().isEnabled());
  await port.first().fill('65536');
  assert(await page.getByRole('button', { name: tr.save, exact: true }).isDisabled());
  await port.first().fill('8318');
  assert(await page.getByRole('button', { name: tr.save, exact: true }).isEnabled());
  await page.locator('.axhub-kernel').selectOption('dsh');
  await page.waitForFunction(() => !document.querySelector('.axhub-kernel').disabled);
  assert.equal(store.state().default_kernel, 'dsh');
  await page.locator('.axhub-kernel').selectOption('agy');
  await page.waitForFunction(() => !document.querySelector('.axhub-kernel').disabled);
  assert.equal(store.state().default_kernel, 'agy');
  const loadedInstructions=page.waitForResponse(response=>response.url().endsWith('/fixture/read-instructions')&&response.ok());
  await page.getByRole('button', { name: tr.instructions, exact: true }).click();
  await loadedInstructions;
  await page.waitForFunction(()=>document.querySelector('textarea[name=instructions]')?.value==='');
  await page.locator('textarea[name=instructions]').fill('Local engineering fixture instructions');
  const savedInstruction=page.waitForResponse(response=>response.url().endsWith('/fixture/save-instructions')&&response.ok());
  await page.getByRole('button', { name: tr.save, exact: true }).click();
  await savedInstruction;
  await page.waitForFunction(() => !document.querySelector('[aria-busy=true]'));
  assert.equal(store.instructions('global').content,'Local engineering fixture instructions');
  await page.getByRole('button', { name: tr.builtins, exact: true }).click();
  await page.getByRole('button', { name: tr.measureNodes, exact: true }).waitFor();
  assert(await page.getByRole('button', { name: tr.loadAccount, exact: true }).isDisabled());
  await page.getByRole('button', { name: tr.save, exact: true }).click();
  await page.getByRole('button', { name: tr.loadAccount, exact: true }).click();
  await select(tr.apiToken, 'Fixture token · 1');
  await select('default', 'special');
  await page.getByText('gpt-fixture', {exact:true}).waitFor({state:'hidden'});
  await page.getByRole('switch',{name:'gemini-fixture',exact:true}).click();
  await page.getByRole('button', {name:tr.syncBuiltin,exact:true}).click();
  await page.getByText(tr.syncedModels.replace('{count}','1'),{exact:true}).waitFor();
  assert.deepEqual(calls.find(call=>call.action==='builtin-sync').data.models,['gemini-fixture']);
  await page.evaluate(() => window.showRules());
  await page.getByRole('textbox',{name:tr.markdown,exact:true}).fill('Native personalization local rule');
  const savedRule=page.waitForResponse(response=>response.url().endsWith('/fixture/save-instructions')&&response.ok());
  await page.getByRole('button',{name:tr.save,exact:true}).click();
  await savedRule;
  await page.waitForFunction(() => document.querySelector('textarea')?.disabled===false);
  assert.equal(store.instructions('global').content,'Native personalization local rule');
  await page.evaluate(() => window.showAppearance());
  await page.getByRole('switch').first().waitFor();
  assert(await page.getByRole('switch').first().isEnabled());
  assert(await page.locator('input[type=range]').first().isEnabled());
  await page.evaluate(() => {
    document.documentElement.classList.remove('axhub-custom-background');
    window.showSettings();
  });
  await page.getByRole('button', { name: tr.addProvider, exact: true }).click();
  await select('OpenAI Responses', 'Anthropic Messages');
  const nativeProvider = page.locator('form[data-axhub-record-form]');
  await nativeProvider.locator('[name=id]').fill('anthropic-ui');
  await nativeProvider.locator('[name=name]').fill('Anthropic API');
  await nativeProvider.getByRole('button', { name: tr.save, exact: true }).click();
  await nativeProvider.waitFor({ state: 'hidden' });
  assert.equal(store.state().providers.find(provider => provider.id === 'anthropic-ui').protocol, 'anthropic_messages');
  const persisted = new HubStore(directory, { isEncryptionAvailable: () => false });
  assert.equal(persisted.state().providers.find(provider => provider.id === 'anthropic-ui').protocol, 'anthropic_messages');
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(screenshotDirectory, 'verification.json'), JSON.stringify({
    archive, themes: ['dark', 'light'], panelOpacity: 0, nativeMenuMetrics: results,
    providerAndModelSaved: true, liveValidation: true, nativeKernelSelect: true, appearanceEnabled: true, errors,
    boundary: 'Original native React settings/Select/CSS, production forms and HubStore in one headless Chromium fixture; no Electron launch.',
  }, null, 2));
});
