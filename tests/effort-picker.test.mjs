import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { parseExpressionAt } from 'acorn';
import { patchNativeModels, patchLegacyEffortSchema } from '../scripts/lib/desktop-ui-patches.mjs';
import { patchSettingsRegistry, patchEffortPicker } from '../scripts/lib/desktop-integration-patches.mjs';
import { reasoningLabels } from '../desktop/renderer/effort-labels.js';
import { Rpc } from '../scripts/verify-backend.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { HubStore } = require('../desktop/store.cjs');
const root = path.resolve(import.meta.dirname, '..');
const efforts = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const labels = locale => ['Auto', ...reasoningLabels[locale]];
const pickerEfforts = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const nativePreferenceEfforts = ['low', 'medium', 'high', 'xhigh', 'persistent'];
const baseline = path.join(root, '.build/upstream/runtime/resources/app.asar');
const archive = process.env.AXHUB_TEST_ASAR || baseline;
const binary = process.env.AXHUB_TEST_BACKEND || path.join(root, '.build/bin/codex.exe');
const nativeAvailable = fs.existsSync(archive);
const entries = nativeAvailable ? asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, '')) : [];
const asset = prefix => {
  const name = entries.find(name => name.startsWith(`webview/assets/${prefix}`) && name.endsWith('.js'));
  assert(name, prefix);
  return { name, source: asar.extractFile(archive, name.split('/').join(path.sep)).toString() };
};
const functionSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert(start >= 0, name);
  const node = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  return source.slice(node.start, node.end);
};
const patched = nativeAvailable ? {
  initial: patchSettingsRegistry(patchNativeModels(asset('app-initial-').source)),
  primary: patchEffortPicker(asset('app-primary-').source),
} : null;

function project(models, { local = true, hostId = 'local', source = patched.initial } = {}) {
  const queryStart = source.indexOf('Qli=Ot(') + 4;
  const query = parseExpressionAt(source, queryStart, { ecmaVersion: 'latest', sourceType: 'module' });
  const context = vm.createContext({
    axhubBridge: local ? {} : undefined, X: {}, Ot: (_store, options) => options, wu: null,
    oHe: () => ['models'], Gli: 'enabled', Bli: 'available', ul: 'flags', Lu: 'hosts',
    wn: { FIVE_MINUTES: 300_000 },
    kee: effort => efforts.includes(effort),
  });
  const callback = vm.runInContext(`(${source.slice(query.start, query.end)})`, context);
  for (const name of ['Ali', 'jli']) vm.runInContext(functionSource(source, name), context);
  const options = callback({
    additionalAvailableModels: [], authMethod: 'apikey', hostId, limit: 100,
    enabledReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    hasConfiguredModelCatalog: true, isCustomModelProvider: true, includeUltraReasoningEffort: false,
  }, {
    get: key => ({
      enabled: new Set(['low', 'medium', 'high', 'xhigh']),
      available: { availableModels: new Set(), defaultModel: models[0]?.model, useHiddenModels: false },
      flags: false, hosts: ['local', 'remote'],
    })[key],
    queryClient: {}, scope: {},
  });
  return JSON.parse(JSON.stringify(options.select({ data: models })));
}

function nativeSelections(models) {
  const context = vm.createContext({ axhubBridge: {}, kee: value => efforts.includes(value), xsi: value => value });
  for (const name of ['Esi', 'Asi', 'Csi']) vm.runInContext(functionSource(patched.initial, name), context);
  return JSON.parse(JSON.stringify(context.Csi(models)));
}

function visibleSelections(selections, selected) {
  const context = vm.createContext({
    axhubBridge: {}, he: false, jt: 'default',
    t8e: { c: count => Array(count).fill(Symbol.for('react.memo_cache_sentinel')) },
    Le: () => ({ get: () => false }),
    dW: { useRef: () => ({ current: null }), useEffectEvent: callback => callback, useEffect() {} },
    $Fe: () => selected,
  });
  for (const name of ['e8e', '$6e']) vm.runInContext(functionSource(patched.primary, name), context);
  const anchor = 'skipExperimentExposure:Boolean(globalThis.axhubBridge)';
  assert(patched.primary.includes(anchor));
  const start = patched.primary.indexOf(anchor) + 'skipExperimentExposure:'.length;
  const expression = parseExpressionAt(patched.primary, start, { ecmaVersion: 'latest', sourceType: 'module' });
  const skipExperimentExposure = vm.runInContext(patched.primary.slice(expression.start, expression.end), context);
  return context.$6e({
    canRenderPowerPickerSurface: true, fallbackPowerSelection: selected,
    isModelSettingsLoading: false, menuView: 'simple', onReset() {},
    powerSelectionsWithXHigh: selections, resetContextKey: 'fixture',
    selectedPowerSelectionWithXHigh: selected, skipExperimentExposure,
  });
}

function triggerText(selection, locale = 'en', open = false) {
  const start = patched.primary.indexOf('Fn=zt?{openLabel:') + 'Fn=zt?'.length;
  const config = parseExpressionAt(patched.primary, start, { ecmaVersion: 'latest', sourceType: 'module' });
  const property = config.properties.find(node => node.key.name === (open ? 'openLabel' : 'selectedLabel'));
  assert(property);
  const jsx = (type, props) => ({ type, props });
  const descriptors = Object.fromEntries(efforts.map((effort, index) => [effort, { defaultMessage: labels(locale)[index] }]));
  const context = vm.createContext({
    axhubBridge: {}, hW: { jsx, jsxs: jsx }, q: 'message', tU: 'model', cV: 'effort',
    Ae: selection.model, ke: { displayName: selection.modelLabel }, axhubModelName: selection.modelLabel,
    wt: selection.reasoningEffort,
    IH: descriptors, he: false, We: true, jt: 'model',
  });
  const element = vm.runInContext(`(${patched.primary.slice(property.value.start, property.value.end)})`, context);
  function text(node) {
    if (node == null) return '';
    if (Array.isArray(node)) return node.map(text).filter(Boolean).join(' ');
    if (typeof node === 'string') return node;
    if (node.type === 'message') return node.props.defaultMessage;
    if (node.type === 'model') return node.props.displayName;
    return text(node.props?.children);
  }
  return text(element);
}

function sliderProps(selections, selected) {
  const jsx = (type, props) => ({ type, props });
  const formatter = { formatMessage: descriptor => descriptor.defaultMessage };
  const context = vm.createContext({
    axhubBridge: {}, t3e: { c: count => Array(count).fill(Symbol.for('react.memo_cache_sentinel')) },
    GH: { useId: () => 'fixture', useState: value => [value, () => {}] },
    Ve: () => formatter, KH: { jsx, jsxs: jsx, Fragment: 'fragment' },
    UH: {}, q: 'message', RH: {}, Ud: { Item: 'item' }, VH: 'slider', KR: 'fixture',
    S4e: Object.fromEntries(efforts.map((effort, index) => [effort, { defaultMessage: labels('en')[index] }])),
  });
  for (const name of ['$4e', 'X4e', 'Z4e', 'Q4e', 'e3e', 'Y4e']) vm.runInContext(functionSource(patched.primary, name), context);
  vm.runInContext(`var nbe=(${functionSource(patched.initial, 'Tsi')});`, context);
  let selection = selected;
  const rendered = context.Y4e({
    active: true, powerSelections: selections, selectedPowerSelection: selected,
    onSelectPower: value => { selection = value; }, shouldReduceMotion: true, transitionsReady: true,
  });
  function find(node, predicate) {
    if (node == null || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat()) {
      const result = find(child, predicate);
      if (result) return result;
    }
  }
  const slider = find(rendered, node => node.type === 'slider');
  const control = find(rendered, node => node.props?.['data-reasoning-slider']);
  assert(slider);
  assert(control);
  if(selected.reasoningEffort!=='persistent')
    control.props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} });
  return { options: JSON.parse(JSON.stringify(slider.props.options)), next: selection };
}

test('every model template includes the complete low through persistent range', () => {
  const template = JSON.parse(fs.readFileSync(path.join(root, 'desktop/model-template.json'), 'utf8'));
  for (const model of template.models) {
    const levels = model.supported_reasoning_levels.map(level => level.effort);
    for (const effort of pickerEfforts) assert(levels.includes(effort), `${model.slug}: ${effort}`);
  }
});

test('legacy effort validation accepts Auto only in AXHub and keeps the original host schema', {skip:!nativeAvailable},()=>{
  const original=asset('app-shared-').source;
  const patched=patchLegacyEffortSchema(original);
  assert.equal(patchLegacyEffortSchema(patched),patched);
  for(const bridge of [undefined,{}]){
    const valid=vm.runInNewContext(`(${functionSource(patched,'uZr')})`,{axhubBridge:bridge});
    assert.equal(valid('auto'),Boolean(bridge));
    for(const effort of efforts.slice(1))assert.equal(valid(effort),true);
    assert.equal(valid('unsupported-effort'),false);
  }
});

test('native model query preserves max/ultra/persistent locally despite four-stop preferences and a disabled ultra flag', { skip: !nativeAvailable }, () => {
  const models = [{
    model: 'fixture', displayName: 'Fixture', isDefault: true, hidden: false,
    supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })),
  }];
  const before = project(models, { source: asset('app-initial-').source });
  if (!process.env.AXHUB_TEST_ASAR) assert.deepEqual(before.models[0].supportedReasoningEfforts.map(option => option.reasoningEffort), nativePreferenceEfforts);
  const after = project(models);
  assert.deepEqual(after.models[0].supportedReasoningEfforts.map(option => option.reasoningEffort), efforts);
  assert(after.hasModelSupportingMaxReasoningEffort);
  assert(after.hasModelSupportingUltraReasoningEffort);
  const remote = project(models, { hostId: 'remote' });
  assert.deepEqual(remote.models[0].supportedReasoningEfforts.map(option => option.reasoningEffort), nativePreferenceEfforts);
  const selections = nativeSelections(after.models);
  assert.deepEqual(selections.map(selection => selection.reasoningEffort), efforts);
  for (const [index, selected] of selections.entries()) {
    assert.deepEqual(Array.from(visibleSelections(selections, selected), selection => selection.reasoningEffort), efforts);
    for (const locale of ['en', 'zh-CN']) for (const open of [false, true]) {
      const label = triggerText(selected, locale, open);
      assert(label.includes('Fixture'));
      assert(label.includes(labels(locale)[index]), label);
      assert(!/Select effort|选择强度/.test(label));
    }
    const rendered = sliderProps(selections, selected);
    assert.deepEqual(rendered.options.map(option=>option.id),selections.filter(option=>option.reasoningEffort!=='persistent').map(option=>option.id));
    if(selected.reasoningEffort!=='persistent')
      assert.equal(rendered.next.reasoningEffort, efforts[Math.min(index + 1, efforts.length - 2)]);
  }
  assert.equal(patchNativeModels(patched.initial), patched.initial);
  assert.equal(patchEffortPicker(patched.primary), patched.primary);
});

test('native picker speed button cycles through all three tiers', { skip: !nativeAvailable }, () => {
  const jsx = (type, props) => ({ type, props });
  const context = vm.createContext({
    axhubBridge: {}, Symbol,
    _3e: { c: count => Array(count).fill(Symbol.for('react.memo_cache_sentinel')) },
    v3e: { useId: () => 'speed-fixture' },
    Ve: () => ({ formatMessage: descriptor => descriptor.defaultMessage }),
    dU: { jsx, jsxs: jsx }, Ud: { Item: 'item' }, UH: {},
    q: 'message', tU: 'model', l3e: 'old-speed-control',
    Nne: value => value != null, Te: 'fast-icon', wc: 'off-icon', JH: 'ultrafast-icon',
    fo: 'expand', ete: 'reset', IH: {}, RH: {},
  });
  for (const name of ['m3e', 'h3e', 'g3e', 'p3e']) vm.runInContext(functionSource(patched.primary, name), context);
  const options = [
    { value: null, iconKind: null }, { value: 'priority', iconKind: 'fast' },
    { value: 'ultrafast', iconKind: 'ultrafast' },
  ];
  let selected = null;
  for (const [current, next, label] of [
    [null, 'priority', 'Standard'], ['priority', 'ultrafast', 'Fast'], ['ultrafast', null, 'UltraFast'],
  ]) {
    assert.equal(selected, current);
    const tree = context.p3e({
      serviceTierOptions: options, selectedServiceTier: selected, onSelectServiceTier: value => { selected = value; },
      onToggle() {}, selectedPowerSelection: { model: 'any-model', reasoningEffort: 'high', labels: {} },
    });
    const button = tree.props.children.find(child => child?.props?.['data-axhub-speed'] != null);
    assert(button, `missing speed button for ${current}`);
    assert.equal(button.props['aria-label'], label);
    assert.equal(button.props['data-axhub-speed'], current ?? 'off');
    button.props.onSelect({ preventDefault() {} });
    assert.equal(selected, next);
  }
});

test('local third-party sessions are allowed to select speed tiers', { skip: !nativeAvailable }, () => {
  function allowed(hostId, bridge) {
    const context = vm.createContext({
      axhubBridge: bridge, Symbol,
      Jfi: { c: count => Array(count).fill(Symbol.for('react.memo_cache_sentinel')) },
      J: () => hostId, jc: 'host', be: () => ({ authMethod: 'apikey' }),
      Zh: () => ({ data: null, isPending: false }), xp: 'requirements',
    });
    vm.runInContext(functionSource(patched.initial, 'qfi'), context);
    return context.qfi({ hostId }).isServiceTierAllowed;
  }
  assert.equal(allowed('local', {}), true);
  assert.equal(allowed('remote', {}), false);
  assert.equal(allowed('local', undefined), false);
});

test('actual app-server catalogue drives the native visual slider through Max and Persistent', {
  skip: process.platform !== 'win32' || !nativeAvailable || !fs.existsSync(binary), timeout: 60_000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-native-effort-'));
  let rpc, browser, server;
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (rpc) {
      const closed = rpc.child.exitCode === null && rpc.child.signalCode === null ? once(rpc.child, 'close') : null;
      await rpc.stop();
      if (closed) await closed;
      if (!rpc.log.closed) {
        const logClosed = once(rpc.log, 'close');
        rpc.log.destroy();
        await logClosed;
      }
    }
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-native-effort-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveProvider({ id: 'p', name: 'Fixture provider', base_url: 'http://127.0.0.1:1/v1', protocol: 'chat_completions' });
  for (const kernel of ['codex', 'claude', 'dsh']) {
    store.saveModel({ id: kernel, name: kernel, provider_id: 'p', model: `fixture-${kernel}`, kernel });
  }
  const env = { ...process.env, CODEX_HOME: directory, AXHUB_HOME: directory, AXHUB_MODE: '1', AXHUB_CONFIG: store.file };
  delete env.AXHUB_CONTROL_URL;
  delete env.AXHUB_CONTROL_TOKEN;
  rpc = new Rpc(binary, env, directory, path.join(directory, 'backend.log'));
  await rpc.init();
  const response = await rpc.call('model/list', { limit: 100, includeHidden: true });
  for (const kernel of ['codex', 'claude', 'dsh']) {
    const model = response.data.find(model => model.id === kernel);
    assert(model, kernel);
    assert.deepEqual(model.supportedReasoningEfforts.map(option => option.reasoningEffort), pickerEfforts, kernel);
  }
  store.saveModel({ id: 'live', name: 'Live catalogue', provider_id: 'p', model: 'fixture-live', kernel: 'codex' });
  const refreshed = await rpc.call('model/list', { limit: 100, includeHidden: true });
  assert.deepEqual(refreshed.data.find(model => model.id === 'live').supportedReasoningEfforts.map(option => option.reasoningEffort), pickerEfforts);
  const models = project(response.data).models;
  const selections = nativeSelections(models).filter(selection => selection.model === 'codex');
  const selected = selections.find(selection => selection.reasoningEffort === 'medium');
  const options = sliderProps(visibleSelections(selections, selected), selected).options;
  const shared = asset('app-shared-').name.replace(/^webview\//, '/');
  const impl = asset('impl-22b50bc').name.replace(/^webview\//, '/');
  const styles = entries.filter(name => /^webview\/assets\/(?:app-shared-|app-initial-|app-primary-|impl-).*\.css$/.test(name));
  const html = `<!doctype html><html><head>${styles.map(name => `<link rel="stylesheet" href="${name.replace(/^webview\//, '/')}">`).join('')}</head>
<body><div id="fixture" style="width:520px;margin:40px"></div><script type="module">
import {ggn as react,pnn as initReact,$fn as client} from ${JSON.stringify(shared)};
import {ModelPickerPowerSliderImpl as Slider} from ${JSON.stringify(impl)};
initReact();const React=react(),options=${JSON.stringify(options)};
function Fixture(){const [selected,setSelected]=React.useState(${JSON.stringify(selected.id)});
const select=option=>{window.selectedOption=option.id;setSelected(option.id)};
window.selectedOption=selected;
return React.createElement(Slider,{active:true,options,selectedOptionId:selected,shouldReduceMotion:true,transitionsReady:true,onSelectOption:select,onCommitOption:select,onDragToMax(){}})}
client().createRoot(document.getElementById('fixture')).render(React.createElement(Fixture));
</script></body></html>`;
  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(html); return; }
    const name = `webview${decodeURIComponent(pathname)}`;
    if (!entries.includes(name)) { response.writeHead(404).end(); return; }
    response.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'application/javascript');
    response.end(asar.extractFile(archive, name.split('/').join(path.sep)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [
    chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find(file => fs.existsSync(file));
  assert(executablePath, 'A local Chromium browser is required for native slider verification');
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 640, height: 240 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  assert.deepEqual(errors, []);
  const slider = page.getByRole('slider', { includeHidden: true });
  await slider.waitFor({ state: 'visible', timeout: 5000 }).catch(async error => {
    throw new Error(`${error.message}\n${(await page.locator('body').innerHTML()).slice(0, 6000)}\n${errors.join('\n')}`);
  });
  assert.equal(await slider.getAttribute('aria-valuemax'), String(efforts.length - 2));
  const renderedStops = await page.locator('[data-model-picker-power-slider] [data-selected]').count();
  assert.equal(renderedStops, efforts.length - 1);
  const track = page.locator('[data-model-picker-power-slider]').locator('[data-orientation="horizontal"]').first();
  const bounds = await track.boundingBox();
  assert(bounds?.width > 100);
  await slider.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => window.selectedOption.endsWith(':ultra'));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.selectedOption.endsWith(':max'));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.selectedOption.endsWith(':xhigh'));
  const thumb = await slider.boundingBox();
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.selectedOption.endsWith(':ultra'));
  assert.deepEqual(errors, []);
  const evidence = path.join(root, '.artifacts/effort-picker');
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'native-slider.png') });
  fs.writeFileSync(path.join(evidence, 'verification.json'), JSON.stringify({
    archive, binary, efforts, catalogueModels: response.data.map(model => model.id),
    liveCatalogueReload: true, nativeSliderMaximum: efforts.length - 2, renderedStops,
    keyboardSelected: ['ultra', 'max', 'xhigh'], dragSelected: 'ultra',
    english: selections.map(selection => triggerText(selection, 'en')),
    chinese: selections.map(selection => triggerText(selection, 'zh-CN')),
  }, null, 2) + '\n');
});
