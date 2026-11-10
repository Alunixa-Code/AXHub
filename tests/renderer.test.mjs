import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries, localeFor } from '../desktop/renderer/i18n.js';
import { activeLocalThread } from '../desktop/renderer/thread-route.js';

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

test('session switcher is scoped to a valid active local thread only',()=>{
  const id='01a1c5ef-7828-7512-89f6-c101d8eb6494';
  assert.equal(activeLocalThread(id,{pathname:'/'}),id);
  assert.equal(activeLocalThread(undefined,{pathname:`/local/${id}`}),id);
  assert.equal(activeLocalThread(undefined,{pathname:'/',hash:`#/local/${id}`}),id);
  assert.equal(activeLocalThread(undefined,{pathname:`/remote/${id}`}), '');
  assert.equal(activeLocalThread('',{pathname:`/local/${id}`}), '');
  assert.equal(activeLocalThread(undefined,{pathname:'/local/nope'}), '');
});
