import {ggn as react, npn as jsx} from './app-shared-40678a67f0e3.js';
import {dHn as Virtualizer, fHn as initializeVirtualizer} from './app-initial-25361a10f2bf.js';
import {a as initializeContext, i as Context} from './codex-diff-css-7ed82a278fa1.js';
import {createDiffViewport} from './diff-viewport.js';

initializeVirtualizer();
initializeContext();
let metricsKey, metrics;
function measureMetrics(changedLines = 0) {
  const parent = document.getElementById('root') ?? document.body;
  const css = getComputedStyle(parent);
  const hunkLineCount = changedLines > 2000 ? 10 : 20;
  const key = [css.getPropertyValue('--diffs-font-size'), css.getPropertyValue('--diffs-line-height'), hunkLineCount].join('|');
  if (metrics && key === metricsKey) return metrics;
  // The host CSS uses 1.8× the user's code font while Pierre defaults to 20px.
  // Measure a single isolated row once per font setting, not on scroll.
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;contain:layout style;'
    + 'font-size:var(--diffs-font-size,12px);line-height:var(--diffs-line-height,20px);';
  probe.textContent = 'M';
  parent.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  metrics = Object.freeze({lineHeight: height || 20, hunkLineCount});
  metricsKey = key;
  return metrics;
}
export const DiffViewport = createDiffViewport({
  React: react(), jsx: jsx(), Virtualizer, Context, measureMetrics,
});
