import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import {parse,parseExpressionAt} from 'acorn';
import * as asar from '@electron/asar';
import {patchSplitGuardianPolicy,patchSplitSpeedPolicy} from '../scripts/lib/split-desktop-patches.mjs';

const root=path.resolve(import.meta.dirname,'..');
const stageFile=path.join(root,'.artifacts/stage-manifest.json');
const patchesFile=path.join(root,'.build/desktop-patches.json');
test('26.1209 split renderer preserves AXHub surfaces, branding, effort tiers and update shutdown', {
  skip:!fs.existsSync(stageFile)||!fs.existsSync(patchesFile),
},t=>{
  const stage=JSON.parse(fs.readFileSync(stageFile,'utf8'));
  const patches=JSON.parse(fs.readFileSync(patchesFile,'utf8'));
  if(!stage.patchedWebviewArchiveSha256||!patches.sourceVersion.startsWith('26.1209')){
    t.skip('The staged runtime does not use the 26.1209 split renderer layout');
    return;
  }
  const webview=path.join(stage.resources,'webview.asar');
  const entries=new Set(patches.patches.map(item=>item.id));
  for(const id of [
    'split-native-settings-navigation-icon','split-native-settings-route-and-thread',
    'split-native-reasoning-language-setting','split-model-catalog-and-native-i18n',
    'split-native-menu-body-portal','split-native-settings-registry-and-portals',
    'axhub-split-renderer-branding','split-host-startup-and-updater',
    'split-ultra-slider-effect',
  ])assert(entries.has(id),`Missing required split-renderer patch ${id}`);
  const asset=name=>asar.extractFile(webview,path.join('webview','assets','async',name)).toString('utf8');
  const nav=asset('610328.76ea21ce4f.js');
  assert(nav.includes('eX=["axhub","general-settings"'),'AXHub settings must appear at the top of navigation ordering');
  assert(nav.includes('slugs:["axhub","general-settings","appearance"'),'AXHub must be grouped with prominent application settings');
  const settings=asset('925098.35be929f0b.js');
  const iconSource=asset('545487.b340e25ff0.js');
  const iconStart=iconSource.indexOf('function eG(e,t){if(globalThis.axhubBridge&&e==="axhub")');
  assert(iconStart>=0,'The shared icon resolver must register AXHub for every search result consumer');
  const iconNode=parseExpressionAt(iconSource,iconStart,{ecmaVersion:'latest'});
  const fixtureIcon={component:'native-settings-icon',commandAsset:'native-settings-asset'};
  const resolveIcon=vm.runInNewContext(`(${iconSource.slice(iconNode.start,iconNode.end)})`,
    {axhubBridge:{},eq:{'mcp-settings':fixtureIcon}});
  assert.equal(resolveIcon('axhub','windows'),fixtureIcon);
  assert.equal(resolveIcon('mcp-settings','windows'),fixtureIcon);
  assert(settings.includes('AxhubBackground'),'Split Appearance must render AXHub background controls');
  assert(settings.includes('ChatGPT Work')===false,'Split product-mode branding must not expose ChatGPT Work');
  assert(settings.includes('defaultMessage:"AXHub"'),'Split product-mode branding must name AXHub');
  const effort=asset('448563.36528c8104.js');
  assert(effort.includes('axhubAllEfforts:Boolean(globalThis.axhubBridge)&&r==="local"'));
  assert(effort.includes('if(globalThis.axhubBridge)return null;'),'Upstream update recovery must not render in AXHub');
  assert(effort.includes('new Proxy(D.d'),'Upstream update service calls must remain unavailable in AXHub');
  const composer=asset('440541.547c4916e6.js');
  assert(composer.includes('if(ta&&!(globalThis.axhubBridge&&l9==="local")){let e=new Intl.Collator'),
    'AXHub local model picker must preserve the backend catalog order rather than alphabetically sorting it');
  for(const [bridge,host,expected]of [[{},'local',false],[{},'remote',true],[undefined,'local',true]]){
    assert.equal(vm.runInNewContext('ta&&!(globalThis.axhubBridge&&l9==="local")',
      {axhubBridge:bridge,l9:host,ta:true}),expected);
  }
  const unlock='if(globalThis.axhubBridge&&l9==="local")nT=new Set(p._.options);';
  assert(composer.includes(unlock),'Local picker eligibility must include Max despite upstream four-stop preferences');
  for(const host of ['local','remote']){
    const context={axhubBridge:{},l9:host,nT:new Set(['low','medium','high','xhigh']),
      p:{_:{options:['low','medium','high','xhigh','max','persistent']}}};
    vm.runInNewContext(unlock,context);
    assert.equal(context.nT.has('max'),host==='local');
    assert.equal(context.nT.has('persistent'),host==='local');
  }
  for(const [file,name]of [['970561.2d4105351c.js','S'],['440541.547c4916e6.js','k']]){
    const picker=asset(file),groupStart=picker.indexOf(`function ${name}(`);
    assert(groupStart>=0,'The native effort grouping predicate must remain present');
    const groupNode=parseExpressionAt(picker,groupStart,{ecmaVersion:'latest'});
    const group=vm.runInNewContext(`(${picker.slice(groupNode.start,groupNode.end)})`,{axhubBridge:{}});
    const levels=['auto','none','minimal','low','medium','high','xhigh','max','ultra','persistent'];
    assert.deepEqual(levels.filter(reasoningEffort=>group({reasoningEffort})),
      levels.filter(level=>level!=='persistent'),'Nine efforts use the normal rail while Persistent keeps its native orbit');
    const nativeGroup=vm.runInNewContext(`(${picker.slice(groupNode.start,groupNode.end)})`,{});
    assert.equal(nativeGroup({reasoningEffort:'persistent'}),false,'The unmodified host retains its native grouping');
  }
  assert(asset('186717.f64aa26a00.js').includes('["auto","none","minimal","low","medium","high","xhigh","max","ultra"]'));
  assert(asset('491653.440caa1080.js').includes('let a={auto:r.A,none:r.A,minimal:r.A,'),
    'Selecting Auto must have a valid native effort icon component');
  assert(asset('491653.440caa1080.js').includes('"data-axhub-speed":J??"off"'),
    'The actual split popover must expose the unlocked native speed cycle');
  assert(asset('491653.440caa1080.js').includes('"aria-disabled":!1,"data-fast-mode-enabled":J!=null&&J!=="default","data-max-power-selection":J==="ultrafast"'),
    'The split speed cycle must expose an enabled control and synchronize both native state markers');
  assert(asset('491653.440caa1080.js').includes('"data-axhub-ultra":globalThis.axhubBridge&&tC?.reasoningEffort==="ultra"?"true":void 0'),
    'The Ultra fill must receive its visual-effect marker only at the final normal effort stop');
  assert(asset('526419.962d13c712.js').includes('/* AXHub local speed policy */'),
    'Local third-party speed choices must survive the service tier policy');
  for(const file of ['970561.2d4105351c.js','609687.8ccf759165.js','729004.69b3e97eb0.js','526419.962d13c712.js'])
    assert(asset(file).includes('composer.mode.local.reasoning.auto.label'),file);
  let dictionaries=0,guardianCopies=0,speedCopies=0;
  for(const entry of asar.listPackage(webview).filter(name=>name.endsWith('.js'))){
    const source=asar.extractFile(webview,entry.replace(/^[/\\]/,'')).toString();
    if(source.includes('guardian_approval===!0')&&source.includes('isGuardianApprovalEnabledByStatsig:')){
      guardianCopies++;
      const policy=source.match(/\/\* AXHub local Guardian \*\/if\(globalThis.axhubBridge&&([\w$]+)==="local"\)\{([\w$]+)=true;([\w$]+)=false\}/);
      assert(policy,`Unpatched lazy Guardian policy: ${entry}`);
      for(const host of ['local','remote'])for(const bridge of [undefined,{}]){
        const context={axhubBridge:bridge,[policy[1]]:host,[policy[2]]:false,[policy[3]]:true};
        vm.runInNewContext(policy[0],context);
        assert.equal(context[policy[2]],host==='local'&&Boolean(bridge));
        assert.equal(context[policy[3]],!(host==='local'&&Boolean(bridge)));
      }
      assert.equal(patchSplitGuardianPolicy(source),source);
      parse(source,{ecmaVersion:'latest',sourceType:'module'});
    }
    if(source.includes('Failed to set service tier')){
      speedCopies++;
      assert(source.includes('/* AXHub local speed policy */'),`Unpatched lazy speed policy: ${entry}`);
      assert(source.includes('/* AXHub local draft speed */'),`Local draft speed persistence missing: ${entry}`);
      assert.equal(patchSplitSpeedPolicy(source),source);
    }
    if(!source.includes('composer.mode.local.reasoning.none.label'))continue;
    dictionaries++;
    assert(!source.includes('({none:{id:"composer.mode.local.reasoning.none.label"'),`Unpatched lazy reasoning dictionary: ${entry}`);
    assert(source.includes('composer.mode.local.reasoning.auto.label'),`Missing Auto label: ${entry}`);
  }
  assert(dictionaries>=32,'Every duplicate dictionary in the pinned split runtime must be checked');
  assert.equal(guardianCopies,7,'All seven lazy Guardian hooks must retain the local policy');
  assert.equal(speedCopies,7,'All seven lazy speed hooks must retain the local policy');
  const settingsAndUpdates=asset('526419.962d13c712.js');
  assert(settingsAndUpdates.includes('updates:{section:"axhub-disabled",id:"classic-windows-updates"'));
  assert(settingsAndUpdates.includes('!globalThis.axhubBridge&&e(g.uf)&&t.push(B.updatesPolicy)'));
  assert(settingsAndUpdates.includes('!globalThis.axhubBridge&&e(g.h0)&&t.push(B.idleUpdates)'));
  const menu=asset('897228.23e5da3446.js');
  assert(menu.includes('container:globalThis.axhubBridge?document.body'));
  const bodyMenu=asset('667577.aea7d0a2b5.js');
  assert(bodyMenu.includes('container:globalThis.axhubBridge?document.body'));
  const css=asar.extractFile(webview,path.join('webview','assets','axhub.css')).toString('utf8');
  assert(css.includes('[data-axhub-ultra="true"] .Range-CJS9gM::after'));
  assert(css.includes('@keyframes axhub-ultra-sweep'));
  assert(css.includes('--axhub-speed-color:#8b5cf6'));
  assert(css.includes('body [data-radix-popper-content-wrapper]'));
  assert(css.includes('color-mix(in srgb,var(--axhub-surface-base) 72%,transparent)'));
  assert(css.includes('accent-color:var(--color-accent,var(--color-ring,currentColor))'));
  const file=patches.patches.find(item=>item.id==='axhub-split-renderer-branding')?.file;
  assert(file,'Simplified Chinese composer placeholder resource must be patched');
  const locales=path.join(stage.resources,'webview.asar');
  const localeRelative=path.normalize(file);
  const compressed=asar.extractFile(locales,localeRelative);
  const messages=JSON.parse(zlib.gunzipSync(compressed).toString('utf8'));
  const keysFile=asar.listPackage(locales).find(item=>item.endsWith('\\locales\\keys.b37e71ccc17e4b44.json.codex-gzip'));
  assert(keysFile,'Pinned renderer translation key table must exist');
  const keysBuffer=asar.extractFile(locales,keysFile.replace(/^\\/,''));
  const keys=JSON.parse(zlib.gunzipSync(keysBuffer).toString('utf8'));
  assert.equal(messages[keys.indexOf('composer.placeholder.workWithCodex')],'和 AXHub 一起工作');
  assert.equal(messages.length,keys.length,'Compressed locale values must stay aligned to their key table');
  assert.equal(messages[keys.indexOf('appServerCrash.recoveryTitle')],'AXHub 遇到了问题');
  assert(!messages[keys.indexOf('appServerCrash.recoveryDescription')].includes('ChatGPT'));
  for(const key of ['composer.permissionsDropdown.guardianApproval.optionLabel','composer.permissionsDropdown.guardianApproval.triggerLabel'])
    assert.equal(messages[keys.indexOf(key)],'替我审批');
});
