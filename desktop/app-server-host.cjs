'use strict';
const path = require('node:path');

function installAppServerHost(childProcess, environment = process.env) {
  const endpoint = environment.AXHUB_CONTROL_URL;
  const token = environment.AXHUB_CONTROL_TOKEN;
  delete environment.AXHUB_CONTROL_URL;
  delete environment.AXHUB_CONTROL_TOKEN;
  if (!endpoint || !token || !environment.CODEX_CLI_PATH) return;
  const expected = path.resolve(environment.CODEX_CLI_PATH).toLowerCase();
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = function (file, args, options) {
    if (typeof file === 'string' && path.resolve(file).toLowerCase() === expected
      && Array.isArray(args) && args.includes('app-server')) {
      const env = { ...(options?.env ?? environment),
        AXHUB_MODE: '1', CODEX_HOME: environment.CODEX_HOME,
        AXHUB_CONFIG: environment.AXHUB_CONFIG,
        AXHUB_CONTROL_URL: endpoint, AXHUB_CONTROL_TOKEN: token };
      env.NO_PROXY = env.no_proxy = [env.NO_PROXY, env.no_proxy, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
      delete env.OPENAI_API_KEY;
      delete env.CODEX_API_KEY;
      options = { ...options, env };
    }
    return originalSpawn.call(this, file, args, options);
  };
}

function attachHostControl(parentPort, childProcess, environment = process.env) {
  const originalOn = parentPort.on;
  let installed = false;
  const privateMessage = event => event?.data?.type === 'axhub-private-control';
  originalOn.call(parentPort, 'message', event => {
    if (!privateMessage(event) || installed) return;
    const value = event.data;
    installAppServerHost(childProcess, { ...environment,
      CODEX_CLI_PATH:value.binary, CODEX_HOME:value.home, AXHUB_CONFIG:value.config,
      AXHUB_CONTROL_URL:value.endpoint, AXHUB_CONTROL_TOKEN:value.token });
    installed = true;
  });
  parentPort.on = function (name, listener) {
    return originalOn.call(this, name, name === 'message'
      ? event => { if (!privateMessage(event)) listener(event); }
      : listener);
  };
}

if (process.parentPort) attachHostControl(process.parentPort, require('node:child_process'));
module.exports = { installAppServerHost, attachHostControl };
