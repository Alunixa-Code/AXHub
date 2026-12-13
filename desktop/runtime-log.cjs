'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

// Keep only diagnostic vocabulary, never arbitrary stderr (it may contain prompts or keys).
const signatures = /guardian review transport failed(?:: http [1-5]\d{2}\b)?|access violation|stack overflow|out of memory|panicked at|permission denied|access is denied|address already in use|connection refused|connection reset|invalid toml document|must contain at least one model|failed to load|no such file|os error \d{1,6}\b|0x[cC][0-9a-fA-F]{7}\b|\b(?:EPERM|EBUSY|EACCES|ENOENT|EADDRINUSE|ETIMEDOUT|ERROR|WARN|INFO|DEBUG|TRACE|websocket|sqlite|sandbox|proxy|rusty_v8)\b/gi;
function diagnostic(line) {
  const effort = /^AXHUB_EFFORT ui=(?:none|minimal|low|medium|high|xhigh|max|ultra|persistent|unset|unknown) resolved=(?:none|minimal|low|medium|high|xhigh|max|ultra|persistent|unset) protocol=(?:responses|chat|anthropic|gemini) outbound=(?:unset|(?:(?:reasoning\.effort|reasoning_effort|thinking\.type|output_config\.effort|thinking\.budget_tokens|thinkingLevel|thinkingBudget)=(?:none|minimal|low|medium|high|xhigh|max|ultra|persistent|enabled|disabled|adaptive|\d{1,10}))(?:,(?:reasoning\.effort|reasoning_effort|thinking\.type|output_config\.effort|thinking\.budget_tokens|thinkingLevel|thinkingBudget)=(?:none|minimal|low|medium|high|xhigh|max|ultra|persistent|enabled|disabled|adaptive|\d{1,10})){0,2})$/;
  if (effort.test(line) || /^AXHUB_UPSTREAM_REJECTED status=400 protocol=responses effort=persistent$/.test(line)) return line;
  return [...new Set(String(line).match(signatures) || [])].slice(0, 12).join(' ') || 'unclassified stderr';
}
function createRuntimeLog(home, segmentBytes = 25_000_000) {
  const file = path.join(home, 'axhub', 'app-server-crash.log');
  const tail = [];
  function write(message) {
    const record = new Date().toISOString() + ' ' + message + '\n';
    tail.push(record.trimEnd()); if (tail.length > 5) tail.shift();
    try {
      fs.mkdirSync(path.dirname(file), {recursive:true});
      let bytes = 0;
      try { bytes = fs.statSync(file).size; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (bytes + Buffer.byteLength(record) > segmentBytes) {
        fs.rmSync(file + '.3', {force:true});
        for (let i = 2; i >= 0; i--) {
          try { fs.renameSync(i ? file + '.' + i : file, file + '.' + (i + 1)); }
          catch (e) { if (e.code !== 'ENOENT') throw e; }
        }
      }
      if (Buffer.byteLength(record) <= segmentBytes) fs.appendFileSync(file, record, {mode:0o600});
    } catch { /* Diagnostics must never stop the application or exceed the size cap on lock errors. */ }
  }
  function watch(child, onExit = () => {}) {
    const decoder = new StringDecoder('utf8');
    let partial = '', dropped = false, lines = 0;
    function consume(text) {
      for (const piece of text.split(/(?<=\n)/)) {
        if (!dropped) partial += piece.slice(0, 8192 - partial.length);
        if (piece.endsWith('\n')) {
          write(`app-server pid=${child.pid} stderr#${++lines}: ${diagnostic(partial)}`);
          partial = ''; dropped = false;
        } else if (partial.length >= 8192) dropped = true;
      }
    }
    write(`app-server spawn pid=${child.pid ?? 0}`);
    child.stderr?.on('data', chunk => consume(decoder.write(chunk)));
    child.once('error', error => write(`app-server spawn error: ${diagnostic(error.code)}`));
    child.once('exit', (code, signal) => {
      write(`app-server exit pid=${child.pid ?? 0} code=${code} status=${code == null ? '-' : '0x'+(code>>>0).toString(16).padStart(8,'0')} signal=${signal ?? '-'}`);
      onExit(code);
    });
    child.once('close', (code, signal) => {
      consume(decoder.end()); if (partial) write(`app-server stderr: ${diagnostic(partial)}`);
      write(`app-server close pid=${child.pid ?? 0} code=${code} status=${code == null ? '-' : '0x'+(code>>>0).toString(16).padStart(8,'0')} signal=${signal ?? '-'}`);
    });
  }
  return {file, write, watch, details: () => tail.join('\n')};
}
module.exports = {createRuntimeLog, diagnostic};
