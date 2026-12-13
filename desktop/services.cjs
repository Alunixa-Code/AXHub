'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');

const OAUTH_PROVIDERS = new Set(['codex','claude','antigravity','kimi','kimi-ai','xai','devin','meta']);
const ROUTING_STRATEGIES = ['round-robin','weighted-round-robin','fill-first'];
const ACCOUNT_PAGE_SIZE = 100;
const ACCOUNT_PAGE_LIMIT = 20;
const OAUTH_HOSTS = Object.freeze({
  codex:new Set(['auth.openai.com']),
  claude:new Set(['claude.ai']),
  antigravity:new Set(['accounts.google.com']),
  kimi:new Set(['auth.kimi.com']),
  'kimi-ai':new Set(['auth.kimi.ai']),
  xai:new Set(['auth.x.ai','accounts.x.ai']),
  devin:new Set(['app.devin.ai']),
  meta:new Set(['auth.meta.com']),
});
const SINGLE_PENDING_OAUTH_PROVIDERS=new Set(['codex','claude','antigravity']);

function validateOAuthAuthorizationUrl(provider,rawUrl){
  const allowed=OAUTH_HOSTS[provider];
  if(!allowed||typeof rawUrl!=='string')throw new Error('The gateway returned an invalid sign-in URL');
  let url;
  try{url=new URL(rawUrl);}catch{throw new Error('The gateway returned an invalid sign-in URL');}
  if(url.protocol!=='https:'||!allowed.has(url.hostname.toLowerCase())||url.username||url.password
    ||(url.port&&url.port!=='443')||url.hash)throw new Error('The gateway returned an untrusted sign-in URL');
  return url.href;
}

class EmbeddedGateway {
  constructor(store, binDirectory, onChange = () => {}) {
    this.store = store; this.bin = binDirectory; this.onChange = onChange;
    this.child = null; this.pendingOAuth = new Map();
    this.status = { state: 'stopped', pid: null, error: null };
  }
  state() { return { ...this.status, port: Number(this.store.data.proxy.port) || 8317 }; }
  oauthSessions() {
    const now = Date.now();
    for (const [state, session] of this.pendingOAuth) if (now - session.startedAt > 30 * 60_000) this.pendingOAuth.delete(state);
    return [...this.pendingOAuth].map(([state, session]) => ({
      state,provider:session.provider,startedAt:session.startedAt,
      flow:session.flow,userCode:session.userCode,expiresAt:session.expiresAt,
    }));
  }
  async managementRequest(method, pathname, body) {
    if (this.status.state !== 'running') throw new Error('Start the embedded gateway before managing OAuth accounts');
    if (typeof pathname !== 'string' || !pathname.startsWith('/v8/management/')
      || pathname.includes('\\') || pathname.includes('#') || pathname.includes('\0')) {
      throw new Error('Invalid embedded gateway management route');
    }
    const url = new URL(pathname, `http://127.0.0.1:${this.state().port}`);
    if (url.origin !== `http://127.0.0.1:${this.state().port}` || !url.pathname.startsWith('/v8/management/')) {
      throw new Error('Embedded gateway management is restricted to its loopback API');
    }
    const routeKey=`${method} ${url.pathname}`;
    const allowedRoutes=new Set([
      'GET /v8/management/credentials',
      'DELETE /v8/management/credentials',
      'PATCH /v8/management/credentials/fields',
      'POST /v8/management/oauth/auth-url',
      'GET /v8/management/oauth/status',
      'DELETE /v8/management/oauth/session',
      'POST /v8/management/credentials/refresh',
      'PATCH /v8/management/credentials/status',
      'GET /v8/management/config/routing/strategy',
      'PUT /v8/management/config/routing/strategy',
    ]);
    if(!allowedRoutes.has(routeKey))throw new Error('Gateway management route is not exposed by AXHub');
    const managementKey = this.store.keys['proxy-management'];
    if (typeof managementKey !== 'string' || managementKey.length < 32) throw new Error('Gateway management credentials are unavailable');
    const encodedBody=body===undefined?null:Buffer.from(JSON.stringify(body));
    if(encodedBody&&encodedBody.length>16*1024)throw new Error('Gateway management request exceeded its size limit');
    const response=await new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(error,value)=>{
        if(settled)return;
        settled=true;
        clearTimeout(deadline);
        if(error)reject(error);else resolve(value);
      };
      const request=http.request({
        hostname:'127.0.0.1',port:this.state().port,path:`${url.pathname}${url.search}`,method,
        headers:{
          Accept:'application/json',
          Authorization:`Bearer ${managementKey}`,
          ...(encodedBody?{'Content-Type':'application/json','Content-Length':encodedBody.length}:{}),
        },
      },incoming=>{
        const chunks=[];let size=0;
        incoming.on('data',chunk=>{
          size+=chunk.length;
          if(size>1024*1024){incoming.destroy();finish(new Error('Gateway management response exceeded its size limit'));return;}
          chunks.push(chunk);
        });
        incoming.on('end',()=>finish(null,{status:incoming.statusCode??0,body:Buffer.concat(chunks).toString('utf8')}));
        incoming.on('error',error=>finish(error));
      });
      const deadline=setTimeout(()=>request.destroy(new Error('Gateway management request timed out')),5000);
      request.on('error',error=>finish(error));
      if(encodedBody)request.write(encodedBody);
      request.end();
    });
    if (response.status<200||response.status>=300) throw new Error(`Gateway account operation failed (HTTP ${response.status})`);
    let result;
    try { result = JSON.parse(response.body); } catch { throw new Error('Gateway management returned an invalid response'); }
    if (method === 'GET' && url.pathname === '/v8/management/config/routing/strategy'
      && typeof result === 'string') return {strategy:result};
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Gateway management returned an invalid response');
    return result;
  }
  async accounts() {
    const files = [];
    let total = 0;
    for (let page = 1; page <= ACCOUNT_PAGE_LIMIT; page++) {
      const result = await this.managementRequest('GET',
        `/v8/management/credentials?page=${page}&page_size=${ACCOUNT_PAGE_SIZE}`);
      if (!Array.isArray(result.files)) throw new Error('Gateway returned an invalid account list');
      total = Number.isSafeInteger(result.total) && result.total >= 0 ? result.total : files.length + result.files.length;
      for (const account of result.files) {
        if (!account || typeof account !== 'object') continue;
        files.push({
          name:typeof account.name === 'string' ? account.name : '',
          auth_index:typeof account.auth_index === 'string' ? account.auth_index : '',
          provider:typeof account.provider === 'string' ? account.provider : (typeof account.type === 'string' ? account.type : ''),
          email:typeof account.email === 'string' ? account.email.slice(0, 240) : '',
          status:typeof account.status === 'string' ? account.status.slice(0, 80) : 'unknown',
          disabled:account.disabled === true,
          unavailable:account.unavailable === true,
          success:Number.isSafeInteger(account.success) ? account.success : 0,
          failed:Number.isSafeInteger(account.failed) ? account.failed : 0,
          weight:Number.isSafeInteger(account.weight) && account.weight > 0 ? account.weight : 1,
          updated_at:typeof account.updated_at === 'string' ? account.updated_at : '',
          last_refresh:typeof account.last_refresh === 'string' ? account.last_refresh : '',
        });
      }
      if (files.length >= total || result.files.length < ACCOUNT_PAGE_SIZE) break;
    }
    return {files,total,hasMore:files.length<total};
  }
  async startOAuth(provider) {
    if (typeof provider !== 'string' || !OAUTH_PROVIDERS.has(provider)) throw new Error('Choose a supported OAuth provider');
    this.oauthSessions();
    if(SINGLE_PENDING_OAUTH_PROVIDERS.has(provider)
      &&[...this.pendingOAuth.values()].some(session=>session.provider===provider)){
      throw new Error('This provider already has a browser sign-in in progress');
    }
    const result = await this.managementRequest('POST','/v8/management/oauth/auth-url',{provider,is_webui:true});
    if (result.status !== 'ok' || typeof result.state !== 'string' || result.state.length < 16
      || typeof result.url !== 'string') throw new Error('The gateway could not start this sign-in');
    const startedAt=Date.now();
    const expiresIn=Number.isSafeInteger(result.expires_in)&&result.expires_in>0
      ?Math.min(result.expires_in,1800):300;
    this.pendingOAuth.set(result.state,{
      provider,startedAt,
      flow:typeof result.flow==='string'?result.flow:'browser',
      userCode:typeof result.user_code==='string'?result.user_code.slice(0,128):'',
      expiresAt:startedAt+expiresIn*1000,
    });
    let authorizationUrl;
    try{authorizationUrl=validateOAuthAuthorizationUrl(provider,result.url);}
    catch(error){
      await this.managementRequest('DELETE',`/v8/management/oauth/session?state=${encodeURIComponent(result.state)}`).catch(()=>{});
      this.pendingOAuth.delete(result.state);
      throw error;
    }
    return {state:result.state,provider,url:authorizationUrl};
  }
  async oauthStatus(state) {
    if (typeof state !== 'string' || !this.pendingOAuth.has(state)) throw new Error('This sign-in session is no longer active');
    const result = await this.managementRequest('GET',`/v8/management/oauth/status?state=${encodeURIComponent(state)}`);
    if (result.status === 'ok' || result.status === 'error') this.pendingOAuth.delete(state);
    return {
      status:typeof result.status === 'string' ? result.status : 'error',
      error:typeof result.error === 'string' ? result.error.slice(0,240) : '',
      saved:result.saved === true,
      adopted:result.adopted === true,
    };
  }
  async cancelOAuth(state) {
    if (typeof state !== 'string' || !this.pendingOAuth.has(state)) throw new Error('This sign-in session is no longer active');
    const result = await this.managementRequest('DELETE',`/v8/management/oauth/session?state=${encodeURIComponent(state)}`);
    this.pendingOAuth.delete(state);
    return {cancelled:result.cancelled === true};
  }
  async refreshAccount(name) {
    if (typeof name !== 'string' || !name.trim() || name.length > 512) throw new Error('Invalid account name');
    return this.managementRequest('POST','/v8/management/credentials/refresh',{name});
  }
  async refreshAllAccounts() {
    return this.managementRequest('POST','/v8/management/credentials/refresh',{all:true});
  }
  async setAccountDisabled(name, disabled) {
    if (typeof name !== 'string' || !name.trim() || name.length > 512 || typeof disabled !== 'boolean') throw new Error('Invalid account status');
    return this.managementRequest('PATCH','/v8/management/credentials/status',{name,disabled});
  }
  async deleteAccount(name, authIndex = '') {
    if (typeof name !== 'string' || !name.trim() || name.length > 512
      || (typeof authIndex !== 'string' || authIndex.length > 512)) throw new Error('Invalid account identity');
    const query = new URLSearchParams({name});
    if (authIndex) query.set('auth_index',authIndex);
    return this.managementRequest('DELETE',`/v8/management/credentials?${query}`);
  }
  async setAccountWeight(name,weight) {
    if(typeof name!=='string'||!name.trim()||name.length>512
      ||!Number.isInteger(weight)||weight<1||weight>1_000_000)throw new Error('Choose an account weight between 1 and 1,000,000');
    return this.managementRequest('PATCH','/v8/management/credentials/fields',{name,weight});
  }
  async routingStrategy() {
    const result = await this.managementRequest('GET','/v8/management/config/routing/strategy');
    if (!ROUTING_STRATEGIES.includes(result.strategy)) {
      throw new Error('The gateway returned an unsupported account-pool strategy');
    }
    return result.strategy;
  }
  async setRoutingStrategy(strategy) {
    if (!ROUTING_STRATEGIES.includes(strategy)) {
      throw new Error('Choose a supported account-pool strategy');
    }
    await this.managementRequest('PUT','/v8/management/config/routing/strategy',strategy);
    return strategy;
  }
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
    delete env.MANAGEMENT_PASSWORD;
    env.MANAGEMENT_PASSWORD = this.store.keys['proxy-management'];
    const child = spawn(binary, ['-config', config.file, '-local-model'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], cwd: path.dirname(config.file), env });
    this.child = child;
    this.store.gatewayReady = false;
    this.status.pid = child.pid;
    child.on('error', () => { if (this.child === child) this.store.gatewayReady = false; this.pendingOAuth.clear(); this.status = { state: 'failed', pid: null, error: 'Gateway process could not start' }; if (this.child === child) this.child = null; this.onChange(); });
    child.on('exit', code => { if (this.child === child) { this.store.gatewayReady = false; this.pendingOAuth.clear(); this.child = null; this.status = { state: code === 0 ? 'stopped' : 'failed', pid: null, error: code === 0 ? null : `Gateway exited (${code})` }; this.onChange(); } });
    for (let attempt = 0; attempt < 60; attempt++) {
      if (this.child !== child) throw new Error(this.status.error ?? 'Gateway exited during startup');
      try {
        const result = await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { Authorization: `Bearer ${this.store.keys['proxy-client']}` }, redirect:'error', signal: AbortSignal.timeout(500) });
        if (result.ok && this.child === child && child.exitCode === null) {
          this.store.gatewayReady = true;
          this.status.state = 'running'; this.onChange(); return this.state();
        }
      } catch { /* readiness retries are bounded and confined to this gateway */ }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    await this.stop();
    throw new Error('Gateway did not become ready on its configured loopback port');
  }
  async stop() {
    this.store.gatewayReady = false;
    const child = this.child;
    this.child = null;
    this.pendingOAuth.clear();
    if (child && child.exitCode === null) {
      child.kill();
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 2500))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    this.status = { state: 'stopped', pid: null, error: null }; this.onChange(); return this.state();
  }
}
module.exports = { EmbeddedGateway, OAUTH_PROVIDERS, ROUTING_STRATEGIES, validateOAuthAuthorizationUrl };
