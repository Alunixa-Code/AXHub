import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries, localeFor } from '../desktop/renderer/i18n.js';
import { activeLocalThread } from '../desktop/renderer/thread-route.js';
import { reasoningLabels } from '../desktop/renderer/effort-labels.js';
import { patchEffortLocale } from '../scripts/lib/desktop-integration-patches.mjs';
import { parseImagegen } from '../desktop/renderer/axhub-media.js';

test('native effort labels cover current and legacy levels in every supported language',()=>{
  for(const locale of Object.keys(dictionaries)){
    assert.equal(reasoningLabels[locale].length,9);
    assert.equal(new Set(reasoningLabels[locale]).size,9);
    const source='"composer.mode.local.reasoning.max.label":`Max`,"composer.mode.local.reasoning.ultra.label":`Ultra`,"composer.mode.local.reasoning.persistent.label":`Persistent`';
    const patched=patchEffortLocale(source,locale);
    assert(patched.includes(JSON.stringify(reasoningLabels[locale][6])));
    assert(patched.includes(JSON.stringify(reasoningLabels[locale][7])));
    assert(patched.includes(JSON.stringify(reasoningLabels[locale][8])));
  }
});

test('every supported locale contains all AXHub UI translation keys',()=>{
  assert.equal(Object.keys(dictionaries).length,8);
  for(const [locale,strings] of Object.entries(dictionaries)) {
    assert.deepEqual(Object.keys(strings),Object.keys(dictionaries.en),locale);
    for(const value of Object.values(strings))assert(value.trim().length>0,locale);
  }
  assert.equal(localeFor('zh-Hant-HK'),'zh-TW');
  assert.equal(localeFor('zh-Hans-SG'),'zh-CN');
  assert.equal(localeFor('fr-CA'),'fr');
});

test('OAuth account-pool controls are translated in every supported locale',()=>{
  for(const locale of ['en','zh-CN','zh-TW','ja','ko','es','fr','de']){
    const strings=dictionaries[locale];
    for(const key of ['accounts','addOAuthAccount','oauthProvider','oauthWaiting','oauthCancel','oauthRefresh',
      'oauthRefreshAll','oauthEnable','oauthDisable','oauthDelete','poolStrategy','poolRoundRobin',
      'poolWeighted','poolFillFirst','accountWeight','oauthBrowserWaiting','oauthSessionExpired',
      'oauthUserCode','oauthCancelled','accountOperationFailed','connectGatewayProvider',
      'gatewayProviderAdded','gatewayProviderExists','gatewayProviderKeyStored']){
      assert(strings[key]?.trim().length>0,`${locale}:${key}`);
    }
  }
  assert.equal(dictionaries['zh-CN'].accounts,'OAuth 账号');
  assert.equal(dictionaries['zh-TW'].accounts,'OAuth 帳號');
});

test('session switcher is scoped to a valid active local thread only',()=>{
  const id='01a1c5ef-7828-7512-89f6-c101d8eb6494';
  assert.equal(activeLocalThread(id,{pathname:'/'}),id);
  assert.equal(activeLocalThread(undefined,{pathname:`/local/${id}`}),id);
  assert.equal(activeLocalThread(undefined,{pathname:'/',hash:`#/local/${id}`}),id);
  assert.equal(activeLocalThread(undefined,{pathname:`/remote/${id}`}), '');
  assert.equal(activeLocalThread('',{pathname:`/local/${id}`}), '');
  assert.equal(activeLocalThread(undefined,{pathname:'/local/nope'}), '');
});

test('imagegen tool output can be parsed into a renderable result',()=>{
  const parsed=parseImagegen('tool result: {"axhub_imagegen":true,"model":"fixture","images":[{"path":"C:/fixture.png","data_url":"data:image/png;base64,AA=="}],"prompt":"draw"}');
  assert.deepEqual(parsed,{
    axhub_imagegen:true,model:'fixture',
    images:[{path:'C:/fixture.png',data_url:'data:image/png;base64,AA=='}],
    prompt:'draw',
  });
});
