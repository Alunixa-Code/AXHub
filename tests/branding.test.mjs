import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync,gzipSync} from 'node:zlib';
import {parse} from 'acorn';
import * as asar from '@electron/asar';
import {
  patchUnifiedSearchPlaceholder,patchGzippedSearchLocale,
  patchNativeAboutAndMenu,patchSplitSidebarBrand,
} from '../scripts/lib/desktop-ui-patches.mjs';

const root=path.resolve(import.meta.dirname,'..');
const stageFile=path.join(root,'.artifacts/stage-manifest.json');
const read=(archive,file)=>asar.extractFile(archive,path.normalize(file)).toString('utf8');
const names=archive=>asar.listPackage(archive).map(file=>file.replaceAll('\\','/').replace(/^\//,''));

test('search branding changes the display placeholder and preserves unrelated locale values',()=>{
  const source='const labels={unifiedSearchPlaceholder:{id:"codex.commandMenu.unifiedSearchPlaceholder",defaultMessage:"Search ChatGPT"}};const route="chatgpt";';
  const patched=patchUnifiedSearchPlaceholder(source);
  assert(patched.includes('defaultMessage:"Search AXHub"'));
  assert(patched.includes('const route="chatgpt"'));
  assert.equal(patchUnifiedSearchPlaceholder(patched),patched);
  assert.throws(()=>patchUnifiedSearchPlaceholder(source.replace('Search ChatGPT','Changed upstream')),/anchor changed/);
  const keys=['unrelated','codex.commandMenu.unifiedSearchPlaceholder'];
  for(const [before,after]of [['搜索 ChatGPT','搜索 AXHub'],['Search ChatGPT','Search AXHub']]){
    const bytes=gzipSync(JSON.stringify(['ChatGPT account',before]));
    const result=patchGzippedSearchLocale(bytes,keys);
    assert.deepEqual(JSON.parse(gunzipSync(result)),['ChatGPT account',after]);
    assert.equal(patchGzippedSearchLocale(result,keys),null);
  }
  assert.equal(patchGzippedSearchLocale(Buffer.alloc(0),['unrelated']),null);
  assert.throws(()=>patchGzippedSearchLocale(gzipSync('[]'),keys),/index is invalid/);
});

test('split header replaces only the visible SVG slot and keeps its theme and alignment classes',()=>{
  const source='const heading=(0,r.jsx)(J,{"aria-hidden":"true",className:h,"data-no-autosize":!0});const kernels=[["codex","Codex"]];';
  const patched=patchSplitSidebarBrand(source);
  assert(patched.includes('children:"AXHub"'));
  assert(patched.includes('className:h'));
  assert(patched.includes('"data-axhub-wordmark":!0'));
  assert(!patched.includes('(0,r.jsx)(J,'));
  assert(patched.includes('["codex","Codex"]'));
  assert.equal(patchSplitSidebarBrand(patched),patched);
  assert.throws(()=>patchSplitSidebarBrand('changed upstream'),/anchor changed/);
  parse(patched,{ecmaVersion:'latest'});
});

test('native About and File menus are patched in both pinned host layouts',()=>{
  const provenance=path.join(root,'.build/upstream/provenance.json');
  const candidates=[path.join(root,'.build/upstream/runtime/resources/app.asar')];
  if(fs.existsSync(provenance))candidates.push(JSON.parse(fs.readFileSync(provenance)).archive);
  let checked=0;
  for(const archive of new Set(candidates.filter(file=>file&&fs.existsSync(file)))){
    for(const file of names(archive).filter(file=>file.startsWith('.vite/build/')&&file.endsWith('.js'))){
      const source=read(archive,file);
      if(!source.includes('Powered by Codex & OWL'))continue;
      const patched=patchNativeAboutAndMenu(source);
      checked++;
      assert(patched.includes('desktop/assets/axhub.png'));
      assert(!patched.includes('Powered by Codex & OWL'));
      assert(!patched.includes('© OpenAI')&&!patched.includes(String.raw`\xa9 OpenAI`));
      assert(patched.includes('Alunixa'));
      assert(!patched.includes('e7.append(new tm.MenuItem(et))'));
      assert(!patched.includes('Ht.append(new m.MenuItem(ce))'));
      assert(patched.includes('Ctrl+Q'));
      assert(patched.includes('codex.aboutDialog.title'),'Native localization keys must remain intact');
      assert.equal(patchNativeAboutAndMenu(patched),patched);
      parse(patched,{ecmaVersion:'latest',sourceType:'module'});
    }
  }
  assert(checked>0,'A pinned native host is required for About and menu regression coverage');
});

test('packaged split resources contain AXHub wordmark, search, native menus and About branding',{
  skip:!fs.existsSync(stageFile),
},t=>{
  const stage=JSON.parse(fs.readFileSync(stageFile));
  if(!stage.patchedWebviewArchiveSha256){t.skip('This platform uses the legacy desktop host');return;}
  const app=path.join(stage.resources,'app.asar'),web=path.join(stage.resources,'webview.asar');
  const header=read(web,'webview/assets/async/925098.35be929f0b.js');
  assert(header.includes('"data-axhub-wordmark":!0'));
  assert(!header.includes('(0,r.jsx)(J,{"aria-hidden":"true",className:h,"data-no-autosize":!0})'));
  const search=read(web,'webview/assets/async/78564.a667c7b948.js');
  assert(search.includes('defaultMessage:"Search AXHub"'));
  assert(!search.includes('Search ChatGPT'));
  const host=read(app,'.vite/build/early-bootstrap-916-e757f8dcf84b8754.js');
  assert(host.includes('desktop/assets/axhub.png'));
  assert(host.includes('Alunixa'));
  assert(!host.includes(String.raw`\xa9 OpenAI`));
  assert(!host.includes('e7.append(new tm.MenuItem(et))'));
  assert(host.includes('accelerator:"Ctrl+Q"'));
  assert(read(app,'.vite/build/early-bootstrap-719-53eb3f84c2a5ec2a.js').includes('o.app.setName("AXHub")'));
  assert.equal(asar.extractFile(app,path.normalize('desktop/assets/axhub.png')).equals(fs.readFileSync(path.join(root,'desktop/assets/axhub.png'))),true);
  const schemas=new Map(),files=names(web);
  for(const file of files.filter(file=>/\/locales\/keys\.[^.]+\.json\.codex-gzip$/.test(file))){
    const keys=JSON.parse(gunzipSync(asar.extractFile(web,path.normalize(file))));
    schemas.set(file.match(/keys\.([^.]+)\./)[1],keys);
  }
  let checked=0,permissionsChecked=0;
  for(const file of files.filter(file=>file.includes('/locales/')&&file.endsWith('.codex-gzip'))){
    const match=/\/([^/]+)\.keys\.([^.]+)\.[^.]+\.json\.codex-gzip$/.exec(file);
    if(!match)continue;
    const keys=schemas.get(match[2]),index=keys?.indexOf('codex.commandMenu.unifiedSearchPlaceholder');
    if(!keys)continue;
    const messages=JSON.parse(gunzipSync(asar.extractFile(web,path.normalize(file))));
    const heading=keys.indexOf('composer.permissionsDropdown.title.chatgptDesktop');
    if(heading>=0){
      assert.equal(typeof messages[heading],'string');
      assert(!messages[heading].includes('ChatGPT'),file);
      if(match[1]==='zh-CN')assert.equal(messages[heading],'应如何批准 AXHub 操作？');
      permissionsChecked++;
    }
    if(index==null||index<0)continue;
    assert.equal(typeof messages[index],'string');
    assert(!messages[index].includes('ChatGPT'),file);
    if(match[1]==='zh-CN')assert.equal(messages[index],'搜索 AXHub');
    checked++;
  }
  assert(checked>=58,'All compressed global-search translations must be checked');
  assert(permissionsChecked>=58,'All compressed permission headings must be checked');
});
