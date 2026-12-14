import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import {
  patchNativeEdit, patchSettingsRegistry, patchLocalSettings, patchSettingsNavigation,
  patchEffortPicker, patchWindowsPipe, patchWindowsTray, patchWindowsDatabase, localSettings,
  patchLocalPlugins, patchLocalPluginSwitch, patchLocalFeatureSwitches,
  patchNativeDraftBindings, patchNativeActivity, patchBackgroundResponseHeaders,
  patchLocalConfiguration,
} from '../scripts/lib/desktop-integration-patches.mjs';
import { patchNativeModels } from '../scripts/lib/desktop-ui-patches.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { APP_ID, TRAY_GUID, instanceNamespace, installWindowsTray } = require('../desktop/windows-integration.cjs');
const originalEdit = fs.readFileSync(new URL('./fixtures/native-edit-handler.js', import.meta.url), 'utf8');
const patchedEdit = patchNativeEdit(originalEdit);

test('editing and resending completed, failed HTTP 400 and interrupted messages uses native revert for every kernel', async () => {
  for (const kernel of ['codex', 'claude', 'dsh']) {
    for (const historyMode of ['legacy', 'paginated']) {
      for (const status of ['completed', 'failed', 'inProgress']) {
        const calls = [];
        const turn = {
          turnId: 'turn-1', status, error: status === 'failed' ? { message: 'HTTP 400: unsupported effort' } : null,
          params: { input: [{ type: 'text', text: 'Original message' }, { type: 'localImage', path: 'fixture.png' }] },
        };
        const conversation = { historyMode, cwd: 'H:/fixture', turns: [turn], latestReasoningEffort: 'low' };
        const manager = {
          hostId: 'local',
          getConversation: () => conversation,
          getStreamRole: () => ({ role: 'owner' }),
          sendThreadFollowerRequest: async () => false,
          waitForPendingThreadSettingsUpdate: async () => calls.push('settings'),
          interruptConversation: async () => { calls.push('interrupt'); turn.status = 'interrupted'; },
          requestClient: { getAppServerVersion: () => '0.143.0' },
          sendRequest: async (method, params) => {
            assert.equal(method, 'thread/revert');
            assert.equal(params.beforeTurnId, 'turn-1');
            calls.push('revert');
            return { thread: { id: 'thread-1', cwd: conversation.cwd, historyMode: 'paginated' }, turnsBackwardsCursor: null, itemsBackwardsCursor: null };
          },
          applyRevertResponseToConversation: response => {
            assert.equal(response.revertedTurns[0], turn);
            calls.push('apply');
            conversation.turns = [];
          },
        };
        const context = vm.createContext({
          axhubBridge: {}, Ez: (state, id) => state.turns.find(turn => turn.turnId === id),
          Tz: state => state.turns, Foe: (_previous, message) => message,
          CM: () => false, bin: () => { throw new Error('Legacy compatibility branch must not run'); },
        });
        const edit = vm.runInContext(`(${patchedEdit})`, context);
        await edit({
          manager, conversationId: 'thread-1',
          options: { turnId: 'turn-1', message: `Edited message via ${kernel}`, shouldSendPermissionOverrides: false },
          startTurn: async (params, previous) => {
            assert.equal(params.turnTrigger, 'edit_user_message');
            assert.equal(params.input[0].text, `Edited message via ${kernel}`);
            assert.equal(params.input[1].path, 'fixture.png');
            assert.equal(previous.turnId, 'turn-1');
            assert.equal(conversation.turns.length, 0);
            calls.push('send');
          },
        });
        assert.deepEqual(calls, status === 'inProgress' ? ['settings', 'interrupt', 'revert', 'apply', 'send'] : ['settings', 'revert', 'apply', 'send']);
      }
    }
  }
  assert.equal(patchNativeEdit(patchedEdit), patchedEdit);
});

test('editing an earlier message reverts its suffix and never sends when revert fails', async () => {
  const turns = [
    { turnId: 'one', status: 'completed', params: { input: [] } },
    { turnId: 'two', status: 'failed', params: { input: [{ type: 'text', text: 'later' }] } },
  ];
  const context = vm.createContext({ axhubBridge: {}, Ez: state => state.turns[0], Tz: state => state.turns, CM: () => false });
  const edit = vm.runInContext(`(${patchedEdit})`, context);
  let sent = false;
  const manager = {
    hostId: 'local', getConversation: () => ({ turns, historyMode: 'legacy' }),
    getStreamRole: () => ({ role: 'owner' }), sendThreadFollowerRequest: async () => false,
    waitForPendingThreadSettingsUpdate: async () => {}, requestClient: { getAppServerVersion: () => null },
    sendRequest: async () => { throw new Error('Fixture storage conflict'); },
  };
  await assert.rejects(() => edit({
    manager, conversationId: 'thread', options: { turnId: 'one', message: 'replacement' },
    startTurn: async () => { sent = true; },
  }), /Fixture storage conflict/);
  assert.equal(sent, false);
});

test('the catalogue exposes max and persistent and removes legacy model effort overrides durably', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-effort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveProvider({ id: 'p', name: 'Provider', base_url: 'https://example.test/v1', protocol: 'chat_completions' });
  store.saveModel({ id: 'm', name: 'Model', provider_id: 'p', model: 'deepseek-reasoner', kernel: 'codex', reasoning_effort: 'ultra' });
  assert.equal(store.state().models[0].reasoning_effort, undefined);
  store.data.models[0].reasoning_effort = 'ultra';
  store.save();
  store = new HubStore(directory, { isEncryptionAvailable: () => false });
  assert.equal(store.runtime('', 'm').model.reasoning_effort, undefined);
  assert(!fs.readFileSync(store.file, 'utf8').includes('reasoning_effort'));
  const model = JSON.parse(fs.readFileSync(store.catalogFile, 'utf8')).models[0];
  assert.deepEqual(model.supported_reasoning_levels.map(level => level.effort), ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  store.select({ model_id: 'm', kernel: 'claude' });
  assert.equal(store.runtime('', 'm').model.kernel, 'claude');
  store.select({ model_id: 'm', kernel: null });
  assert.equal(store.runtime('', 'm').model.kernel, 'codex');
  assert.equal(store.data.models[0].kernel, 'codex');
  const created = '01a20262-3333-7777-aaaa-bb3983e47ec1', old = '01a20262-3333-7777-aaaa-bb3983e47ec2';
  store.select({ model_id: 'm', kernel: 'dsh' });
  store.claimDraft({ thread_id: old });
  assert.equal(store.runtime(old, 'm').model.kernel, 'codex');
  store.rememberDraft({ thread_id: created });
  store.claimDraft({ thread_id: created, model_id: 'm' });
  assert.equal(store.runtime(created, 'm').model.kernel, 'dsh');
  assert.equal(store.runtime(old, 'm').model.kernel, 'codex');
});

test('the native settings capability list exposes local extensions without spoofing cloud identity', () => {
  for (const key of ['axhub', 'plugins-settings', 'mcp-settings', 'skills-settings', 'hooks-settings', 'git-settings', 'local-environments', 'appearance']) assert(localSettings.includes(key));
  for (const key of ['billing', 'usage', 'cloud-environments', 'account', 'storage']) assert(!localSettings.includes(key));
  const source = fs.readFileSync(new URL('../desktop/renderer/axhub-settings.js', import.meta.url), 'utf8');
  assert(source.includes("from './axhub-native-ui.js'"));
  assert(!source.includes("field(tr('effort')"));
  assert(!source.includes("reasoning_effort"));
  const entry = fs.readFileSync(new URL('../desktop/renderer/axhub-entry.js', import.meta.url), 'utf8');
  assert(!entry.includes('axhub-backdrop'));
  assert(!entry.includes('axhub-launch'));
});

test('image generation and background modules are wired into the native renderer entry', () => {
  const entry = fs.readFileSync(new URL('../desktop/renderer/axhub-entry.js', import.meta.url), 'utf8');
  const media = fs.readFileSync(new URL('../desktop/renderer/axhub-media.js', import.meta.url), 'utf8');
  const appearance = fs.readFileSync(new URL('../desktop/renderer/axhub-appearance.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../desktop/renderer/axhub.css', import.meta.url), 'utf8');
  assert(entry.includes("from './axhub-background.js'"));
  assert(entry.includes("from './axhub-media.js'"));
  assert(entry.includes('mountBackground()'));
  assert(entry.includes('mountImagegenResults()'));
  assert(media.includes('imageCopy'));
  assert(media.includes('imageOpen'));
  assert(appearance.includes("invoke('save-background'"));
  assert(css.includes('#axhub-background-layer'));
  assert(css.includes('.axhub-imagegen-lightbox'));
});

test('Windows IPC and tray identities are separate and tray actions only operate on AXHub windows', () => {
  assert.equal(APP_ID, 'org.axhub.desktop');
  assert.notEqual(TRAY_GUID.toLowerCase(), 'e5768d8b-6936-4f45-b1ad-4c5fb414cb35');
  assert(instanceNamespace('H:/AXHub').startsWith('axhub-desktop-'));
  assert.notEqual(instanceNamespace('H:/AXHub'), instanceNamespace('H:/Codex'));
  const app = new EventEmitter(), window = new EventEmitter(), contents = new EventEmitter(), calls = [];
  app.quit = () => calls.push('quit-axhub');
  contents.getURL = () => 'app://-/';
  contents.send = channel => calls.push(channel);
  window.webContents = contents;
  window.isDestroyed = () => false; window.isVisible = () => true; window.isMinimized = () => false;
  window.setIcon = () => calls.push('icon'); window.hide = () => calls.push('hide');
  window.show = () => calls.push('show'); window.focus = () => calls.push('focus');
  let tray, menu, quitting = false;
  class Tray extends EventEmitter {
    constructor(_image, guid) { super(); assert.equal(guid, process.platform==='win32'?TRAY_GUID:undefined); tray = this; }
    setToolTip(value) { assert.equal(value, 'AXHub'); }
    setContextMenu(value) { menu = value; }
    destroy() { calls.push('destroy'); }
  }
  const integration = installWindowsTray({
    app, Tray, Menu: { buildFromTemplate: items => items },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false, setTemplateImage:()=>{}, resize(){return this;} }) },
    BrowserWindow: { getAllWindows: () => [window] },
  }, 'axhub.ico', () => quitting);
  contents.emit('did-finish-load');
  menu[0].click(); menu[1].click(); menu[3].click();
  assert(calls.includes('hide'));
  assert(calls.includes('axhub:open-settings'));
  assert(calls.includes('quit-axhub'));
  let prevented = false;
  window.emit('close', { preventDefault() { prevented = true; } });
  assert(prevented);
  quitting = true; prevented = false;
  window.emit('close', { preventDefault() { prevented = true; } });
  assert(!prevented);
  integration.dispose();
  assert.equal(tray.listenerCount('click'), 0);
});

test('pinned native bundles accept the integration patches and the adapter imports real components', { skip: !fs.existsSync(new URL('../.build/upstream/runtime/resources/app.asar', import.meta.url)) }, () => {
  const asar = require('@electron/asar');
  const archive = new URL('../.build/upstream/runtime/resources/app.asar', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const names = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = prefix => {
    const name = names.find(name => name.startsWith(prefix) && name.endsWith('.js'));
    assert(name, prefix);
    return asar.extractFile(archive, name.split('/').join(path.sep)).toString();
  };
  for (const [prefix, transform] of [
    ['.vite/build/browser-background-switches-', patchBackgroundResponseHeaders],
    ['.vite/build/bootstrap-', patchWindowsDatabase],
    ['.vite/build/application-network-startup-', patchWindowsPipe],
    ['.vite/build/main-', patchWindowsTray],
    ['webview/assets/app-initial-', patchSettingsRegistry],
    ['webview/assets/configuration-panel-', patchLocalConfiguration],
    ['webview/assets/app-shared-', patchNativeEdit],
    ['webview/assets/app-shared-', patchNativeDraftBindings],
    ['webview/assets/app-initial-', patchNativeModels],
    ['webview/assets/app-primary-', patchEffortPicker],
    ['webview/assets/use-visible-settings-sections-', patchLocalSettings],
    ['webview/assets/settings-page-', patchSettingsNavigation],
    ['webview/assets/plugins-settings-5b', patchLocalPlugins],
    ['webview/assets/plugins-settings-row-', patchLocalPluginSwitch],
    ['webview/assets/experimental-feature-visibility-', patchLocalFeatureSwitches],
  ]) {
    const source = read(prefix), patched = transform(source);
    assert.notEqual(patched, source, prefix);
    assert.equal(transform(patched), patched, prefix);
  }
  const initial = read('webview/assets/app-initial-'), shared = read('webview/assets/app-shared-');
  const patchedActivity=patchNativeActivity(patchNativeDraftBindings(patchNativeEdit(shared)));
  assert(patchedActivity.includes('axhub/turn-sent'));
  assert(patchedActivity.includes('globalThis.__axhubActivity?.(e,t,i)'));
  assert.equal(patchNativeActivity(patchNativeDraftBindings(patchNativeEdit(patchedActivity))),patchedActivity);
  assert(patchNativeModels(initial).includes('axhub:model-selected'));
  const permissions = patchSettingsRegistry(initial);
  const start = permissions.indexOf('function Ymi('), end = permissions.indexOf('function Xmi(',start);
  const source = permissions.slice(start,end);
  const base = {isConfigDataPending:false,resolvedConfig:{},requirements:null,defaultWorkspaceWriteMode:'auto',showFullAccessInComposer:true};
  const evaluate = bridge => vm.runInNewContext(`${source};Ymi(input)`, {
    input:base,globalThis:{axhubBridge:bridge},iTe:()=>['auto','guardian-approvals','full-access','custom'],
    owe:()=>true,en:()=> 'auto',qmi:()=> 'auto',zce:()=>false,G$e:()=> 'user',pa:()=>({approvalPolicy:'on-request',approvalsReviewer:'user'}),vge:()=> 'auto',
  });
  assert(!evaluate(null).availableAgentModes.includes('guardian-approvals'));
  const local = evaluate({});
  assert(local.isGuardianModeAvailable);
  assert.deepEqual(Array.from(local.availableAgentModes).slice(0,3),['auto','guardian-approvals','full-access']);
  for (const alias of ['Bk', 'Hk', 'Ow', 'kw', 'Gpn', 'Kpn', 'qpn', 'VP', 'HP']) assert(new RegExp(` as ${alias}(?:,|})`).test(initial), alias);
  for (const alias of ['ggn', 'pnn', 'wD', 'ED', 'yb', 'Sb', 'db', 'fb', 'tw', 'rw', 'ohn', 'xQt']) assert(new RegExp(` as ${alias}(?:,|})`).test(shared), alias);
});
