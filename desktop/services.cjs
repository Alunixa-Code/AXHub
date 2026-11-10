'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

class EmbeddedGateway {
  constructor(store, binDirectory, onChange = () => {}) { this.store = store; this.bin = binDirectory; this.onChange = onChange; this.child = null; this.status = { state: 'stopped', pid: null, error: null }; }
  state() { return { ...this.status, port: Number(this.store.data.proxy.port) || 8317 }; }
  async start() {
    if (this.child) return this.state();
    const port = this.state().port;
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', error => reject(new Error(error.code === 'EADDRINUSE' ? `Gateway port ${port} is already in use. Choose a different loopback port.` : `Gateway cannot use loopback port ${port}.`)));
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
    const config = this.store.gatewayProcessConfig();
    const binary = path.join(this.bin, process.platform === 'win32' ? 'CLIProxyAPI.exe' : 'CLIProxyAPI');
    if (!fs.existsSync(binary)) throw new Error('The bundled gateway binary is missing');
    this.status = { state: 'starting', pid: null, error: null };
    this.onChange();
    const env = { ...process.env };
    delete env.AXHUB_CONTROL_TOKEN;
    delete env.AXHUB_CONTROL_URL;
    const child = spawn(binary, ['-config', config.file, '-local-model'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], cwd: path.dirname(config.file), env });
    this.child = child;
    this.status.pid = child.pid;
    child.on('error', () => { this.status = { state: 'failed', pid: null, error: 'Gateway process could not start' }; if (this.child === child) this.child = null; this.onChange(); });
    child.on('exit', code => { if (this.child === child) { this.child = null; this.status = { state: code === 0 ? 'stopped' : 'failed', pid: null, error: code === 0 ? null : `Gateway exited (${code})` }; this.onChange(); } });
    for (let attempt = 0; attempt < 60; attempt++) {
      if (this.child !== child) throw new Error(this.status.error ?? 'Gateway exited during startup');
      try {
        const result = await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { Authorization: `Bearer ${this.store.keys['proxy-client']}` }, signal: AbortSignal.timeout(500) });
        if (result.ok) { this.status.state = 'running'; this.onChange(); return this.state(); }
      } catch { /* readiness retries are bounded and confined to this gateway */ }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    await this.stop();
    throw new Error('Gateway did not become ready on its configured loopback port');
  }
  async stop() {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) {
      child.kill();
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 2500))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    this.status = { state: 'stopped', pid: null, error: null }; this.onChange(); return this.state();
  }
}
module.exports = { EmbeddedGateway };
