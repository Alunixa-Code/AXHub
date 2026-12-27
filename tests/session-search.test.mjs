import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import {patchBrandStrings,patchGzippedSearchLocale} from '../scripts/lib/desktop-ui-patches.mjs';

test('search and recovery locale edits preserve every unrelated index and ICU message',()=>{
  const keys=['other','codex.commandMenu.unifiedSearchPlaceholder','appServerCrash.recoveryTitle',
    'errorBoundary.title','errorPage.heading','unrelated'];
  const messages=['{count, plural, one {# item} other {# items}}','搜索 ChatGPT','ChatGPT 遇到了问题',
    'ChatGPT ran into a problem','Something went wrong in ChatGPT','API ChatGPT'];
  const result=patchGzippedSearchLocale(gzipSync(JSON.stringify(messages)),keys);
  const decoded=JSON.parse(gunzipSync(result));
  assert.deepEqual(decoded,[messages[0],'搜索 AXHub','AXHub 遇到了问题','AXHub ran into a problem',
    'Something went wrong in AXHub',messages[5]]);
  assert.equal(patchGzippedSearchLocale(result,keys),null);
  assert.throws(()=>patchGzippedSearchLocale(gzipSync('["short"]'),keys),/locale index/);
});

test('recovery fallback branding leaves API endpoints and account identifiers intact',()=>{
  const source='const error="ChatGPT ran into a problem",title="ChatGPT 遇到了问题",endpoint="https://chatgpt.com/api",header="ChatGPT-Account-ID";';
  const result=patchBrandStrings(source);
  assert(result.includes('AXHub ran into a problem'));
  assert(result.includes('AXHub 遇到了问题'));
  assert(result.includes('https://chatgpt.com/api'));
  assert(result.includes('ChatGPT-Account-ID'));
  assert.equal(patchBrandStrings(result),result);
});
