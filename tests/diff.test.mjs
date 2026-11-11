import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDiffViewport} from '../desktop/renderer/diff-viewport.js';
import {virtualDiffLimits, virtualSummaryTooLarge, virtualMetadataTooLarge} from '../desktop/renderer/diff-limits.js';
import {patchDiffRoute, patchDiffLimits} from '../scripts/lib/diff-patches.mjs';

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
  const metrics = {lineHeight: 21.59375, hunkLineCount: 20};
  const Viewport = createDiffViewport({React, jsx, Virtualizer, Context, measureMetrics: () => metrics});
  const children = [Symbol('first'), Symbol('last')];
  const view = Viewport({children, className: 'overflow-y-auto', id: 'preview'});
  assert.equal(view.type, 'div');
  assert.match(view.props.className, /min-h-0 flex-1.*overflow-y-auto/);
  assert.equal(view.props.id, 'preview');
  assert.equal(view.props.children.type, Context.Provider);
  assert.equal(view.props.children.props.value, instances[0]);
  assert.deepEqual(instances[0].config, {overscrollSize: 200, intersectionObserverMargin: 1000});
  assert.equal(instances[0].axhubLargeView, false);
  assert.equal(instances[0].axhubMetrics, metrics);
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
