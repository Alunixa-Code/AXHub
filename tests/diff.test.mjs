import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDiffViewport} from '../desktop/renderer/diff-viewport.js';
import {virtualDiffLimits, virtualSummaryTooLarge, virtualMetadataTooLarge} from '../desktop/renderer/diff-limits.js';
import {patchDiffRoute, patchDiffLimits} from '../scripts/lib/diff-patches.mjs';
import {assertDiffPerformance} from '../scripts/lib/performance-evidence.mjs';

test('diff viewport uses one native virtualizer and cleans up on detach and remount', () => {
  const instances = [];
  const calls = [];
  const Context = {Provider: Symbol('Provider')};
  class Virtualizer {
    constructor(config) { this.config = config; instances.push(this); }
    setup(root, content) { calls.push(['setup', root, content]); }
    cleanUp() { calls.push(['cleanup']); }
  }
  let state, callback;
  const React = {
    useState: init => [state ??= init()],
    useCallback: next => callback ??= next,
  };
  const jsx = {jsx: (type, props) => ({type, props})};
  const metrics = {lineHeight: 21.59375, hunkLineCount: 10};
  let measuredChangedLines;
  const Viewport = createDiffViewport({React, jsx, Virtualizer, Context, measureMetrics: lines=>{
    measuredChangedLines=lines;return metrics;
  }});
  const children = [Symbol('first'), Symbol('last')];
  const view = Viewport({children, className: 'overflow-y-auto', id: 'preview', changedLines:24_000});
  assert.equal(view.type, 'div');
  assert.match(view.props.className, /min-h-0 flex-1.*overflow-y-auto/);
  assert.equal(view.props.id, 'preview');
  assert.equal(view.props.children.type, Context.Provider);
  assert.equal(view.props.children.props.value, instances[0]);
  assert.deepEqual(instances[0].config, {overscrollSize: 200, intersectionObserverMargin: 1000});
  assert.equal(instances[0].axhubLargeView, true);
  assert.equal(instances[0].axhubMetrics, metrics);
  assert.equal(measuredChangedLines,24_000);
  const content = view.props.children.props.children;
  assert.equal(content.props.children, children);
  const root = {}, node = {parentElement: root};
  content.props.ref(node);
  const renderedAgain = Viewport({children, className: 'overflow-y-auto', changedLines: 40_000});
  assert.equal(instances.length, 1);
  assert.equal(instances[0].axhubLargeView, true);
  assert.equal(renderedAgain.props.children.props.children.props.ref, content.props.ref);
  content.props.ref(null);
  content.props.ref(node);
  content.props.ref(null);
  assert.deepEqual(calls, [['setup',root,node],['cleanup'],['setup',root,node],['cleanup']]);
});

test('release gate rejects stale, incomplete or over-budget performance evidence', () => {
  const stage = {stage: 'managed-stage', patchedArchiveSha256: 'archive-hash', backendSha256: 'backend-hash'};
  const report = {...stage, ok: true, performancePass: true, mode: 'verify', version: '0.1.2',
    fixtureSource: 'git diff', gpu: {gpu_compositing: 'enabled'},
    cases: [['single-large',1,24_000],['multi-large',20,40_000]].map(([id,files,changedLines]) => ({
      id,files,changedLines,contentReachable: true,renderedAllFiles: true,performancePass: true,
      fileCoverage: Array.from({length:files},(_,i)=>'file-'+i),
      nativeWheel:{focused:true,moved:true},
      scroll:{frames:200,durationMs:4000,p95FrameMs:30,maxFrameMs:70,maximumRenderedLines:160,maximumScroll:50_000,clientHeight:776},
      expandedSnapshot:{renderedLines:160},finalSnapshot:{renderedLines:160},
      interactions:{selection:true,unifiedContent:true},
    }))};
  assert.doesNotThrow(() => assertDiffPerformance(report,stage,'0.1.2'));
  for(const mutate of [
    r=>{r.mode='baseline';}, r=>{r.stage='old-stage';}, r=>{r.version='0.1.1';},
    r=>{r.patchedArchiveSha256='old-archive';}, r=>{r.cases.pop();},
    r=>{r.cases[0].scroll.p95FrameMs=35;}, r=>{r.cases[0].scroll.maximumRenderedLines=2001;},
    r=>{r.cases[0].interactions.selection=false;}, r=>{r.cases[0].nativeWheel.moved=false;},
    r=>{r.cases[1].fileCoverage=['one-file'];},
  ]) {
    const invalid=structuredClone(report);
    mutate(invalid);
    assert.throws(() => assertDiffPerformance(invalid,stage,'0.1.2'));
  }
});

test('virtualized summary admits the large fixture but bounds input and line size', () => {
  const diff = {additions: 12_000, deletions: 12_000, changedBytes: 4_000_000, maxChangedLineBytes: 200};
  assert.equal(virtualSummaryTooLarge(diff), false);
  for (const mutation of [
    {additions: virtualDiffLimits.lines}, {changedBytes: virtualDiffLimits.textUnits + 1},
    {maxChangedLineBytes: virtualDiffLimits.lineUnits + 1}, {changedBytes: NaN},
    {deletions: -1}, {additions: undefined},
  ]) assert.equal(virtualSummaryTooLarge({...diff, ...mutation}), true);
});

test('full-file metadata is bounded independently, including unchanged content', () => {
  const metadata = {additionLines: Array(12_000).fill('new'), deletionLines: Array(12_000).fill('old')};
  assert.equal(virtualMetadataTooLarge(metadata), false);
  assert.equal(virtualMetadataTooLarge(metadata), false);
  assert.equal(virtualMetadataTooLarge({...metadata, additionLines: Array(virtualDiffLimits.lines).fill('x')}), true);
  assert.equal(virtualMetadataTooLarge({...metadata, additionLines: ['x'.repeat(virtualDiffLimits.lineUnits + 1)]}), true);
  assert.equal(virtualMetadataTooLarge({...metadata, additionLines: [null]}), true);
  assert.equal(virtualMetadataTooLarge({}), true);
  const longLines = Array(Math.ceil(virtualDiffLimits.textUnits / virtualDiffLimits.lineUnits) + 1)
    .fill('x'.repeat(virtualDiffLimits.lineUnits));
  assert.equal(virtualMetadataTooLarge({additionLines: longLines, deletionLines: []}), true);
});

test('static diff patches require exact source landmarks and retain ordinary limits', () => {
  const route = 'Q=(0,P.jsx)(`div`,{className:`flex flex-col gap-1 overflow-y-auto p-[var(--padding-panel)] pt-0`,children:Z})';
  const patchedRoute = patchDiffRoute(route);
  assert.match(patchedRoute, /jsx\)\(AxhubDiffViewport/);
  assert.match(patchedRoute, /changedLines:T\+E/);
  const diff = 'let V=Me,H=je>Gn;let rt=tt,at;fileDiff:ot,metrics:te,viewType:be';
  const patchedDiff = patchDiffLimits(diff);
  assert.match(patchedDiff, /Se==null\?Me:axhubVirtualSummaryTooLarge\(l\)/);
  assert.match(patchedDiff, /Se==null\?tt:axhubVirtualMetadataTooLarge\(\$e\)/);
  assert.match(patchedDiff, /H=je>Gn/);
  assert.match(patchedDiff, /Se\?\.axhubLargeView===!0/);
  assert.match(patchedDiff, /metrics:Se\?\.axhubMetrics\?\?te/);
  for (const [patch, source] of [[patchDiffRoute, route], [patchDiffLimits, diff]]) {
    assert.throws(() => patch(''), /anchor changed/);
    assert.throws(() => patch(source + source), /anchor changed/);
    assert.throws(() => patch(patch(source)), /anchor changed/);
  }
});
