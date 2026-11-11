import assert from 'node:assert/strict';

export function assertDiffPerformance(report, stage, version) {
  assert(report?.ok && report.performancePass && report.mode === 'verify', 'Run the native diff performance gate first');
  assert.equal(report.version, version, 'Performance evidence belongs to another application version');
  for (const key of ['stage', 'patchedArchiveSha256', 'backendSha256']) {
    assert.equal(report[key], stage[key], `Performance evidence does not match this stage: ${key}`);
  }
  assert.equal(report.fixtureSource, 'git diff');
  assert.equal(report.gpu?.gpu_compositing, 'enabled');
  for (const [id, files, changedLines] of [['single-large',1,24_000], ['multi-large',20,40_000]]) {
    const sample = report.cases?.find(item => item.id === id);
    assert(sample?.contentReachable && sample.renderedAllFiles && sample.performancePass, `Incomplete native diff fixture: ${id}`);
    assert.equal(sample.files, files);
    assert.equal(sample.changedLines, changedLines);
    assert.equal(new Set(sample.fileCoverage).size, files);
    assert(sample.nativeWheel?.focused && sample.nativeWheel.moved, `Native scrolling failed: ${id}`);
    assert(sample.scroll?.frames > 0 && sample.scroll.durationMs >= 4000);
    assert(sample.scroll.p95FrameMs <= 34 && sample.scroll.maxFrameMs <= 150, `Diff frame budget failed: ${id}`);
    for (const count of [sample.expandedSnapshot?.renderedLines, sample.finalSnapshot?.renderedLines,
      sample.scroll.maximumRenderedLines]) assert(Number.isFinite(count) && count <= 2000);
    assert(sample.scroll.maximumScroll > sample.scroll.clientHeight * 5);
    assert(sample.interactions?.selection && sample.interactions?.unifiedContent, `Native diff interaction failed: ${id}`);
  }
}
