'use strict';
// Opt-in verification only: use the host's real navigation IPC and diff renderer.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(read, predicate, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (predicate(last)) return last;
    await pause(100);
  }
  throw new Error(`${description}: ${JSON.stringify(last)}`);
}

const snapshotScript = `(() => {
  const hosts = [...document.querySelectorAll('diffs-container')];
  const roots = hosts.map(host => host.shadowRoot).filter(Boolean);
  return {
    title: document.title,
    visibility: document.visibilityState,
    hostCount: hosts.length,
    renderedLines: roots.reduce((n, root) => n + root.querySelectorAll('[data-line]').length, 0),
    shadowNodes: roots.reduce((n, root) => n + root.querySelectorAll('*').length, 0),
    selectedLines: roots.reduce((n, root) => n + root.querySelectorAll('[data-selected-line]').length, 0),
    layouts: roots.map(root => root.querySelector('[data-diff]')?.getAttribute('data-diff-type')).filter(Boolean),
    documentNodes: document.querySelectorAll('*').length,
    tailText: roots.map(root => root.textContent.slice(-1000)).join('\\n').slice(-5000),
    text: document.getElementById('root')?.innerText.slice(0, 2000) ?? '',
    buttons: [...document.querySelectorAll('#root button')].filter(button => button.textContent.includes('axhub-perf-')).map(button => ({
      expanded: button.getAttribute('aria-expanded'), text: button.textContent.slice(0, 180),
      html: button.outerHTML.slice(0,1600),
    })),
    viewport: {width: innerWidth, height: innerHeight, devicePixelRatio},
  };
})()`;

async function runCase(app, window, fixture, directory, threadId, profile) {
  const contents = window.webContents;
  // Unmount the previous route, including its file-open state and observers.
  contents.send('codex_desktop:message-for-view', {type: 'navigate-to-route', path: '/', replace: true});
  await waitFor(() => contents.executeJavaScript(`Boolean(document.querySelector('#root [contenteditable="true"],#root textarea'))
    && !document.querySelector('diffs-container')`), Boolean, 20_000, 'Previous diff route did not unmount');
  const unifiedDiff = fs.readFileSync(fixture.diffFile, 'utf8');
  const result = {
    id: fixture.id, files: fixture.files, changedLines: fixture.changedLines,
    diffBytes: Buffer.byteLength(unifiedDiff), gitDiffSha256: fixture.sha256,
  };
  await contents.executeJavaScript(`(() => {
    window.__axhubDiffBenchmark?.observer?.disconnect();
    const state = {longTasks: [], messages: 0, started: performance.now()};
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries())
        if (entry.startTime >= state.started) state.longTasks.push({start: entry.startTime, duration: entry.duration});
    });
    observer.observe({type: 'longtask', buffered: true});
    state.observer = observer;
    window.__axhubDiffBenchmark = state;
  })()`);
  const started = performance.now();
  // This is the exact channel and message used by the pinned desktop preload,
  // not a second diff implementation or an externally injected CDP route.
  contents.send('codex_desktop:message-for-view', {
    type: 'navigate-to-route', path: '/diff', replace: true,
    state: {unifiedDiff, conversationId: threadId, cwd: fixture.workspace},
  });
  const loaded = await waitFor(
    () => contents.executeJavaScript(snapshotScript),
    state => state.buttons.length === fixture.files && state.text.includes(fixture.firstFile),
    30_000, 'The real diff route did not render all fixture headers',
  );
  await contents.executeJavaScript(`(() => {
    const split=[...document.querySelectorAll('#root button')]
      .find(button=>['Switch to split diff','切换到并排对比视图'].includes(button.getAttribute('aria-label')));
    if(!split)throw new Error('The pinned native split layout control is missing');
    split.click();
  })()`);
  result.routeReadyMs = performance.now() - started;
  result.collapsedSnapshot = loaded;
  const expandStarted = performance.now();
  await contents.executeJavaScript(`(() => {
    const buttons = [...document.querySelectorAll('#root button')]
      .filter(button => button.textContent.includes('axhub-perf-'));
    for (const button of buttons) button.click();
    return buttons.length;
  })()`);
  result.expandedSnapshot = await waitFor(
    () => contents.executeJavaScript(snapshotScript),
    state => state.hostCount > 0 && state.renderedLines > 0,
    45_000, 'The real diff renderer did not expand the fixture',
  );
  result.expandReadyMs = performance.now() - expandStarted;
  const location = await contents.executeJavaScript(`(() => {
    const candidates = [...document.querySelectorAll('#root [class*="overflow-y-auto"]')]
      .filter(element => element.querySelector('diffs-container') && element.clientHeight > 100
        && element.scrollHeight > element.clientHeight + 100);
    const scroller = candidates.sort((a,b) => b.scrollHeight-a.scrollHeight)[0];
    if (!scroller) return null;
    scroller.scrollTop = 0;
    window.__axhubDiffBenchmark.scroller = scroller;
    const rect = scroller.getBoundingClientRect();
    return {x: Math.round(rect.left+rect.width/2), y: Math.round(rect.top+Math.min(rect.height/2, 300)),
      scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight};
  })()`);
  if (!location) throw new Error('Expanded diff has no real scrolling surface');
  result.scrollSurface = location;
  // Offscreen files are deliberately mounted lazily by the host. Verify every
  // file's real content by visiting it, rather than requiring all files in DOM.
  result.fileCoverage = await contents.executeJavaScript(`(async () => {
    const markers=${JSON.stringify(fixture.markers)};
    const coverage=[];
    for(const marker of markers) {
      const button=[...document.querySelectorAll('#root button')]
        .find(button=>button.textContent.includes(marker.name));
      if(!button)throw new Error('Missing native file header: '+marker.name);
      button.scrollIntoView({block:'start'});
      const deadline=performance.now()+10000;
      let rendered=false;
      while(performance.now()<deadline) {
        rendered=[...document.querySelectorAll('diffs-container')]
          .some(host=>host.shadowRoot?.textContent.includes(marker.prefix));
        if(rendered)break;
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      if(!rendered)throw new Error('Native file content was not reachable: '+marker.name);
      coverage.push(marker.name);
    }
    window.__axhubDiffBenchmark.scroller.scrollTop=0;
    return coverage;
  })()`);
  window.show();
  app.focus();
  window.focus();
  contents.focus();
  await waitFor(()=>Promise.resolve(window.isFocused()),Boolean,5000,'The isolated benchmark window did not acquire native focus');
  await pause(150);
  const beforeWheel = await contents.executeJavaScript('window.__axhubDiffBenchmark.scroller.scrollTop');
  for (let index = 0; index < 12; index++) {
    contents.sendInputEvent({type: 'mouseWheel', x: location.x, y: location.y,
      deltaY: -140, deltaX: 0, canScroll: true});
    await pause(20);
  }
  await pause(100);
  const afterWheel = await contents.executeJavaScript('window.__axhubDiffBenchmark.scroller.scrollTop');
  result.nativeWheel = {focused: window.isFocused(), before: beforeWheel, after: afterWheel,
    moved: Math.abs(afterWheel-beforeWheel) > 20};
  if(profile) {
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Profiler.enable');
    await contents.debugger.sendCommand('Profiler.start');
  }
  result.scroll = await contents.executeJavaScript(`(async () => {
    const state = window.__axhubDiffBenchmark;
    const scroller = state.scroller;
    scroller.scrollTop = 0;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const start = performance.now();
    const gaps = [];
    let previous = start;
    let frames = 0;
    let maximumScroll = 0;
    let maximumRenderedLines = 0;
    await new Promise(resolve => {
      function frame(now) {
        gaps.push(now-previous);
        previous = now;
        frames++;
        if(frames%12===0) {
          let lines=0;
          for(const host of document.querySelectorAll('diffs-container'))
            lines+=host.shadowRoot?.querySelectorAll('[data-line]').length??0;
          maximumRenderedLines=Math.max(maximumRenderedLines,lines);
        }
        const elapsed = now-start;
        const maximum = scroller.scrollHeight-scroller.clientHeight;
        const progress = Math.min(elapsed/4000, 1);
        const fraction = progress < .5 ? progress*2 : 2-progress*2;
        scroller.scrollTop = maximum*fraction;
        maximumScroll = Math.max(maximumScroll,scroller.scrollTop);
        if (elapsed >= 4000) { resolve(); return; }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    const ordered = [...gaps].sort((a,b)=>a-b);
    const percentile = p => ordered[Math.min(ordered.length-1,Math.floor(ordered.length*p))];
    const end = performance.now();
    return {
      frames, durationMs: end-start, medianFrameMs: percentile(.5), p95FrameMs: percentile(.95),
      p99FrameMs: percentile(.99), maxFrameMs: ordered.at(-1), framesOver50Ms: gaps.filter(n=>n>50).length,
      maximumScroll, maximumRenderedLines, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
      longTasks: state.longTasks.filter(entry => entry.start >= start && entry.start <= end),
    };
  })()`);
  if(profile) {
    const {profile:cpu}=await contents.debugger.sendCommand('Profiler.stop');
    contents.debugger.detach();
    result.cpuProfile=path.join(directory,fixture.id+'.cpuprofile');
    fs.writeFileSync(result.cpuProfile,JSON.stringify(cpu));
  }
  await contents.executeJavaScript('window.__axhubDiffBenchmark.scroller.scrollTop=window.__axhubDiffBenchmark.scroller.scrollHeight');
  result.finalSnapshot = await waitFor(
    () => contents.executeJavaScript(snapshotScript),
    state => state.tailText.includes(fixture.lastMarker),
    20_000, 'The actual last changed line was not rendered at the bottom',
  );
  const selectionPoint = await contents.executeJavaScript(`(() => {
    for(const host of [...document.querySelectorAll('diffs-container')].reverse()) {
      const cells=[...host.shadowRoot?.querySelectorAll('[data-additions] [data-column-number]')??[]];
      for(const cell of cells) {
        const rect=cell.getBoundingClientRect();
        if(rect.height>0 && rect.top>100 && rect.bottom<innerHeight-30)
          return {x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)};
      }
    }
    return null;
  })()`);
  if(!selectionPoint)throw new Error('No real visible addition gutter was available for selection');
  contents.sendInputEvent({type:'mouseMove',...selectionPoint});
  contents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...selectionPoint});
  contents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...selectionPoint});
  await waitFor(() => contents.executeJavaScript(snapshotScript),
    state=>state.selectedLines>0, 5000, 'Native line selection did not survive virtualization');
  const cancelledDraft=await contents.executeJavaScript(`(() => {
    const cancel=[...document.querySelectorAll('#root button')]
      .find(button=>['Cancel','取消'].includes(button.textContent.trim()));
    if(!cancel)return false;
    cancel.click();
    return true;
  })()`);
  await contents.executeJavaScript(`(() => {
    const unified=[...document.querySelectorAll('#root button')]
      .find(button=>['Switch to unified diff','切换至统一差异视图'].includes(button.getAttribute('aria-label')));
    if(!unified)throw new Error('The pinned native unified layout control is missing');
    unified.click();
  })()`);
  await pause(150);
  await contents.executeJavaScript('window.__axhubDiffBenchmark.scroller.scrollTop=window.__axhubDiffBenchmark.scroller.scrollHeight');
  const unifiedSnapshot=await waitFor(() => contents.executeJavaScript(snapshotScript),
    // Pierre's actual DOM calls the native unified layout "single".
    state=>state.layouts.includes('single') && state.tailText.includes(fixture.lastMarker),
    15_000, 'Native unified layout did not render the last changed line');
  result.interactions={selection:true,cancelledCommentDraft:cancelledDraft,
    unifiedContent:true,unifiedRenderedLines:unifiedSnapshot.renderedLines};
  result.totalMs = performance.now() - started;
  result.lifecycleLongTasks = await contents.executeJavaScript(`(() => {
    const state=window.__axhubDiffBenchmark;
    state.observer.disconnect();
    return state.longTasks;
  })()`);
  fs.writeFileSync(path.join(directory, `${fixture.id}.png`), (await window.capturePage()).toPNG());
  result.renderedAllFiles = result.fileCoverage.length === fixture.files;
  result.contentReachable = true;
  // Functional and performance evidence are deliberately separate: a baseline
  // may render correctly while still violating a frame/DOM budget.
  result.budgets = {
    p95FrameMs: result.scroll.p95FrameMs <= 34,
    maxFrameMs: result.scroll.maxFrameMs <= 150,
    boundedLineDOM: Math.max(result.expandedSnapshot.renderedLines,result.finalSnapshot.renderedLines,
      result.scroll.maximumRenderedLines) <= 2000,
    nativeWheel: result.nativeWheel.moved && result.nativeWheel.focused,
    usefulScroll: result.scroll.maximumScroll > result.scroll.clientHeight * 5,
    nativeInteractions: result.interactions.selection && result.interactions.unifiedContent,
  };
  result.performancePass = Object.values(result.budgets).every(Boolean);
  return result;
}

async function benchmarkDesktop({app, BrowserWindow, backends, reportFile, fixtureFile, version}) {
  const input = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
  const report = {version, mode: input.mode, fixtureSource: 'git diff',
    backend: [], gpu: {}, cases: [], ok: false};
  const save = () => fs.writeFileSync(reportFile, JSON.stringify(report,null,2)+'\n');
  const watchdog = setTimeout(() => {
    report.ok = false;
    report.error = 'The isolated diff benchmark exceeded its bounded runtime';
    save();
    app.quit();
  }, 150_000);
  try {
    const window = await waitFor(async () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || !window.webContents.getURL().startsWith('app://')) continue;
        const ready = await window.webContents.executeJavaScript(`Boolean(window.axhubBridge
          && document.querySelector('.axhub-launch') && document.querySelector('#root [contenteditable="true"],#root textarea'))`);
        if (ready && backends.size) return window;
      }
      return null;
    }, value => Boolean(value), 35_000, 'The isolated native workspace was not ready');
    report.backend = [...backends].map(child => child.pid).filter(Boolean);
    report.gpu = app.getGPUFeatureStatus();
    window.show();
    window.focus();
    await pause(300);
    save();
    for (const fixture of input.cases) {
      report.cases.push(await runCase(app,window,fixture,path.dirname(reportFile),input.threadId,input.profile));
      save();
    }
    report.performancePass = report.cases.every(item => item.performancePass);
    report.ok = report.cases.length === input.cases.length && report.cases.every(item => item.contentReachable
      && item.renderedAllFiles && item.nativeWheel.moved);
    if(input.mode !== 'baseline')report.ok &&= report.performancePass;
  } catch (error) {
    report.error = error.message;
    const window = BrowserWindow.getAllWindows().find(window => !window.isDestroyed());
    if (window) {
      try {
        report.failureSnapshot = await window.webContents.executeJavaScript(snapshotScript);
        fs.writeFileSync(path.join(path.dirname(reportFile),'failure.png'),(await window.capturePage()).toPNG());
      } catch {}
    }
  } finally {
    clearTimeout(watchdog);
    save();
    app.quit();
  }
}

module.exports = {benchmarkDesktop};
