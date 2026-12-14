import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { parseExpressionAt } from 'acorn';
import { patchNativeLocaleProvider, patchNativeLanguageSettings, selectNativeLanguageBundle } from '../scripts/lib/language-patches.mjs';
import { effortMessages, subscribeLanguage, readEnglishEfforts, saveEnglishEfforts, normalizeLocale } from '../desktop/renderer/language-preferences.js';
import { reasoningLabels } from '../desktop/renderer/effort-labels.js';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const asar = require('@electron/asar');
const archive = process.env.AXHUB_TEST_ASAR || path.resolve('.build/upstream/runtime/resources/app.asar');
const available = fs.existsSync(archive);
const entries = available ? asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, '')) : [];
const readEntry = name => asar.extractFile(archive, name.split('/').join(path.sep)).toString();
function source(prefix) {
  const name = entries.find(name => name.startsWith(`webview/assets/${prefix}`) && name.endsWith('.js'));
  assert(name, prefix);
  return readEntry(name);
}
test('built-in workflow is off by default and persists independently from label language', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-workflow-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const open = () => new HubStore(dir, {isEncryptionAvailable:()=>false});
  const store = open();
  assert.equal(store.state().ui_preferences.analyze_confirm_develop, false);
  store.saveUiPreferences({ analyze_confirm_develop: true });
  store.saveUiPreferences({ reasoning_labels_english: true });
  assert.deepEqual(open().state().ui_preferences, {
    reasoning_labels_english:true, analyze_confirm_develop:true, model_selector_order:[],
  });
  assert.throws(() => store.saveUiPreferences({ analyze_confirm_develop: 'false' }));
  store.saveUiPreferences({ analyze_confirm_develop: false });
  assert.equal(open().state().ui_preferences.analyze_confirm_develop, false);
  assert(!fs.existsSync(new URL('../backend/native/assets/analyze-confirm-develop/SKILL.md', import.meta.url)));
});

function functionText(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert(start >= 0, name);
  const node = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  return source.slice(node.start, node.end);
}

test('reasoning label overrides preserve UI translations and all actual effort IDs', () => {
  assert.equal(normalizeLocale('zh_Hans_SG'), 'zh-CN');
  assert.equal(normalizeLocale('zh-Hant-HK'), 'zh-HK');
  assert.equal(normalizeLocale('zh-Hant'), 'zh-TW');
  const messages = { 'settings.general': '通用', unrelated: '未改动' };
  const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  for (const locale of Object.keys(reasoningLabels)) {
    const localized = effortMessages(messages, locale, false);
    const english = effortMessages(messages, locale, true);
    efforts.forEach((effort, index) => {
      assert.equal(localized[`composer.mode.local.reasoning.${effort}.label`], reasoningLabels[locale][index]);
      assert.equal(english[`composer.mode.local.reasoning.${effort}.label`], ['None','Minimal','Light','Medium','High','Extra high','Max','Ultra','Persistent'][index]);
    });
    assert.equal(english['settings.general'], '通用');
    assert.equal(english.unrelated, '未改动');
    assert.equal(effortMessages(messages, locale, true), english, 'Memoized to avoid unnecessary native Intl rerenders');
  }
  assert.equal(effortMessages(messages, 'it-IT', false), messages);
  assert.equal(Object.keys(messages).length, 2);
});

test('reasoning label language is isolated, validates input and never rewrites the model catalog', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-language-'));
  try {
    const store = new HubStore(home, { isEncryptionAvailable: () => false });
    const catalog = fs.readFileSync(store.catalogFile), modified = fs.statSync(store.catalogFile).mtimeMs;
    assert.equal(store.state().ui_preferences.reasoning_labels_english, false);
    assert.equal(store.saveUiPreferences({ reasoning_labels_english: true }).ui_preferences.reasoning_labels_english, true);
    assert.equal(new HubStore(home, { isEncryptionAvailable: () => false }).state().ui_preferences.reasoning_labels_english, true);
    assert.deepEqual(fs.readFileSync(store.catalogFile), catalog);
    assert.equal(fs.statSync(store.catalogFile).mtimeMs, modified);
    for (const invalid of ['true', null, 1, undefined])
      assert.throws(() => store.saveUiPreferences({ reasoning_labels_english: invalid }));
    assert.equal(fs.existsSync(path.join(home, 'config.toml')), false);
  } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('shared renderer preference hydrates, responds to other windows and unsubscribes cleanly', async () => {
  let listener, unsubscribed = 0, notifications = 0;
  let state = { ui_preferences: { reasoning_labels_english: true } };
  const previous = globalThis.axhubBridge;
  globalThis.axhubBridge = {
    invoke: async (action, data) => {
      if (action === 'save-ui-preferences') state = { ui_preferences: data };
      return state;
    },
    subscribe: callback => { listener = callback; return () => { unsubscribed++; }; },
  };
  const dispose = subscribeLanguage(() => { notifications++; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readEnglishEfforts(), true);
    await saveEnglishEfforts(false);
    assert.equal(readEnglishEfforts(), false);
    state = { ui_preferences: { reasoning_labels_english: true } };
    listener();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readEnglishEfforts(), true);
    assert.equal(notifications, 3);
  } finally { dispose(); globalThis.axhubBridge = previous; }
  assert.equal(unsubscribed, 1);
});

test('actual native locale provider loads Chinese even when remote i18n flags are absent or explicitly off', {
  skip: !available,
}, async () => {
  const initial = patchNativeLocaleProvider(source('app-initial-'));
  const nativeChinese = source('zh-CN-');
  const messages = vm.runInNewContext(
    nativeChinese.replace(/import\{[^}]+\}from"[^"]+";/, '').replace(/export\{[\s\S]*$/, '') + ';de();ue;',
    { ee: initialize => initialize },
  );
  assert(Object.keys(messages).length > 100);
  const localizedKey = Object.keys(messages).find(key => /settings\..*language\.description/.test(key));
  assert(localizedKey);
  assert(!String(messages[localizedKey]).includes('Language for the app UI'));
  for (const flag of [undefined, false]) {
    const effects = [];
    let saved = null, english = false;
    const context = vm.createContext({
      axhubBridge: {}, X: {}, qfs: {}, vf: () => ({}), J: () => ({ data: { systemLocale: 'en-US', ideLocale: 'en-US' } }),
      En: () => flag === undefined ? undefined : { get: (key, fallback) => key === 'enable_i18n' ? flag : fallback },
      BYs: { c: count => Array(count).fill(Symbol.for('react.memo_cache_sentinel')) },
      VYs: {
        useEffect: callback => effects.push(callback),
        useState: () => [saved, value => { saved = value; }],
        useSyncExternalStore: (_subscribe, read) => read(),
      },
      HYs: { jsx: (type, props) => ({ type, props }) }, MHe: 'direction', Ffe: 'IntlProvider',
      UYs: 'en-US', cK: value => /^en(?:-|$)/.test(value || ''), sK: value => value?.toLowerCase(),
      FYs: value => Intl.getCanonicalLocales(value)[0], PJi: locale => ({ locale }),
      Ks: () => 'ltr', FJi: async () => messages, rh: () => {}, abe: {}, zYs: () => {},
      document: { documentElement: {} }, Dp: { error: message => { throw new Error(message); } },
      axhubSubscribeLanguage: () => () => {}, axhubReadEnglishEfforts: () => english, axhubEffortMessages: effortMessages, axhubNormalizeLocale: normalizeLocale,
    });
    vm.runInContext(functionText(initial, 'RYs'), context);
    const render = () => context.RYs({ localeOverride: 'zh-Hans', children: 'settings' });
    render();
    effects.splice(0).forEach(effect => effect());
    await new Promise(resolve => setImmediate(resolve));
    const chinese = render();
    assert.equal(chinese.props.locale, 'zh-CN');
    assert.equal(chinese.props.messages[localizedKey], messages[localizedKey]);
    assert.equal(chinese.props.messages['composer.mode.local.reasoning.max.label'], '极限');
    assert.equal(chinese.props.messages['composer.mode.local.reasoning.persistent.label'], '持续');
    english = true;
    const withEnglish = render();
    assert.equal(withEnglish.props.messages[localizedKey], messages[localizedKey]);
    assert.equal(withEnglish.props.messages['composer.mode.local.reasoning.max.label'], 'Max');
    assert.equal(withEnglish.props.messages['composer.mode.local.reasoning.persistent.label'], 'Persistent');
    english = false;
    assert.equal(render().props.messages['composer.mode.local.reasoning.ultra.label'], '究极');
  }
  assert.equal(patchNativeLocaleProvider(initial), initial);
  const assets = entries.filter(name => name.startsWith('webview/assets/')).map(name => name.slice('webview/assets/'.length));
  const read = name => readEntry(`webview/assets/${name}`);
  const native = selectNativeLanguageBundle(assets, read);
  assert.equal(selectNativeLanguageBundle(assets.toReversed(), read), native);
  assert.throws(() => selectNativeLanguageBundle(['general-settings-client.js'], () => 'export { x } from "./impl.js"'), /matched 0/);
  assert.throws(() => selectNativeLanguageBundle(['general-settings-a.js','general-settings-b.js'], () => 'settings.ide.language.description'), /matched 2/);
  const general = patchNativeLanguageSettings(read(native));
  assert.equal(general.split('(0,$.jsx)(AxhubReasoningLanguage,{})').length - 1, 2);
  assert.equal(patchNativeLanguageSettings(general), general);
});
