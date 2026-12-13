import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import * as asar from '@electron/asar';
import {parse,parseExpressionAt} from 'acorn';
import {rendererSnapshot,observeRenderers} from '../desktop/startup-check.cjs';

function snapshot({splash=false,react=true,editor=true,unsupported=false}={}){
  const root={textContent:unsupported?'Update required':'Workspace',querySelector:()=>editor?{getBoundingClientRect:()=>({width:300,height:80})}:null};
  if(react)root.__reactContainerFixture={};
  return vm.runInNewContext(`(${rendererSnapshot.toString()})()`,{window:{axhubBridge:{}},getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),document:{getElementById:()=>root,querySelector:()=>splash?{getBoundingClientRect:()=>({width:600,height:400})}:null}});
}
test('startup readiness requires React, visible composer and a dismissed Splash',()=>{
  assert.equal(snapshot().ready,true);
  for(const options of [{splash:true},{react:false},{editor:false},{unsupported:true}])assert.equal(snapshot(options).ready,false);
});
test('renderer diagnostics observe early failures and distinguish optional telemetry',()=>{
  const app=new EventEmitter();const contents=Object.assign(new EventEmitter(),{id:1,debugger:Object.assign(new EventEmitter(),{attach(){},sendCommand:async()=>{}})});
  const capture=observeRenderers({app,webContents:{getAllWebContents:()=>[]}});
  app.emit('web-contents-created',{},contents);
  contents.emit('console-message',{}, {level:'error',message:'[Statsig] A networking error occurred'});
  contents.emit('did-fail-load',{},-3,'cancelled','private-url',true);
  assert.equal(capture.failures.length,0);
  contents.emit('console-message',{},3,'TypeError private secret',1,'private-url');
  contents.emit('preload-error',{},'private-path',Error('private secret'));
  contents.emit('did-fail-load',{},-6,'private secret','private-url',true);
  contents.debugger.emit('message',{},'Runtime.exceptionThrown',{exceptionDetails:{text:'private secret'}});
  assert.deepEqual(capture.failures.map(value=>value.kind),['console-error','preload-error','did-fail-load','uncaught-exception']);
  assert(!JSON.stringify(capture.failures).includes('private'));
});

const provenance=path.resolve('.build/upstream/provenance.json');
const renderer=fs.existsSync(provenance)?JSON.parse(fs.readFileSync(provenance)).webviewArchive:null;
test('split lifecycle ignores upstream sunset for AXHub and preserves the native guard otherwise',{skip:!renderer||!fs.existsSync(renderer)},()=>{
  const source=asar.extractFile(renderer,path.normalize('webview/assets/async/925098.35be929f0b.js')).toString();
  const guard='if((0,eU.Zj)("2929582856"))';
  assert.equal(source.split(guard).length,2);
  const patchSource=fs.readFileSync(new URL('../scripts/lib/split-desktop-patches.mjs',import.meta.url),'utf8');
  assert(patchSource.includes('if(!globalThis.axhubBridge&&(0,eU.Zj)("2929582856"))'));
  const ast=parseExpressionAt(source,source.indexOf('function ch('),{ecmaVersion:'latest'});
  const original=source.slice(ast.start,ast.end);
  const patched=original.replace(guard,'if(!globalThis.axhubBridge&&(0,eU.Zj)("2929582856"))');
  parse(patched,{ecmaVersion:'latest'});
  for(const axhub of [false,true]){
    const result=vm.runInNewContext(`(${patched})({children:"workspace"})`,{globalThis:{axhubBridge:axhub?{}:undefined},d:{c:()=>new Array(3).fill(Symbol.for('react.memo_cache_sentinel'))},eU:{Zj:()=>true},i:{jsx:(type,props)=>type==='fragment'?props.children:'upstream-sunset',Fragment:'fragment'},cu:()=>{}});
    assert.equal(result,axhub?'workspace':'upstream-sunset');
  }
});
