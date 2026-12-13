import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const { installAppServerHost, attachHostControl } = createRequire(import.meta.url)('../desktop/app-server-host.cjs');

test('utility host forwards private control only to its own app-server after filtering inherited environment', () => {
  const binary = path.resolve('fixture/codex');
  const environment = {
    CODEX_CLI_PATH: binary, CODEX_HOME: 'fixture-home', AXHUB_CONFIG: 'fixture-config',
    AXHUB_CONTROL_URL: 'http://127.0.0.1:12345', AXHUB_CONTROL_TOKEN: 'fixture-control-capability',
  };
  const calls = [];
  const childProcess = { spawn(...args) { calls.push(args); return { pid: 1 }; } };
  installAppServerHost(childProcess, environment);
  assert.equal(environment.AXHUB_CONTROL_TOKEN, undefined);
  assert.equal(environment.AXHUB_CONTROL_URL, undefined);
  const originalOptions = { env: { PATH: 'fixture-path', OPENAI_API_KEY: 'fixture-unrelated-key' } };
  childProcess.spawn(binary, ['-c', 'features.code_mode_host=true', 'app-server'], originalOptions);
  const forwarded = calls[0][2].env;
  assert.equal(forwarded.AXHUB_CONTROL_TOKEN, 'fixture-control-capability');
  assert.equal(forwarded.AXHUB_MODE, '1');
  assert.equal(forwarded.CODEX_HOME, 'fixture-home');
  assert.equal(forwarded.AXHUB_CONFIG, 'fixture-config');
  assert.equal(forwarded.PATH, 'fixture-path');
  assert.equal(forwarded.OPENAI_API_KEY, undefined);
  assert.match(forwarded.NO_PROXY, /127\.0\.0\.1/);
  assert.equal(originalOptions.env.AXHUB_CONTROL_TOKEN, undefined);
  childProcess.spawn(binary, ['--version'], originalOptions);
  childProcess.spawn(path.resolve('fixture/another'), ['app-server'], originalOptions);
  assert.equal(calls[1][2], originalOptions);
  assert.equal(calls[2][2], originalOptions);
});

test('utility private bootstrap arrives before the upstream bootstrap without entering its message parser', () => {
  const port = new EventEmitter(), calls = [], upstream = [];
  const childProcess = { spawn(...args) { calls.push(args); } };
  attachHostControl(port, childProcess, {});
  port.on('message', event => upstream.push(event.data.type));
  port.emit('message', { data: { type:'axhub-private-control', binary:path.resolve('fixture/codex'),
    home:'fixture-home', config:'fixture-config', endpoint:'http://127.0.0.1:12345', token:'fixture-private-token' } });
  port.emit('message', { data:{ type:'bootstrap' } });
  childProcess.spawn(path.resolve('fixture/codex'), ['app-server'], { env:{} });
  assert.equal(calls[0][2].env.AXHUB_CONTROL_TOKEN, 'fixture-private-token');
  assert.deepEqual(upstream, ['bootstrap']);
});
