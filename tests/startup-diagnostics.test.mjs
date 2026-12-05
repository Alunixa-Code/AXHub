import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRuntimeLog, diagnostic } from '../desktop/runtime-log.cjs';

test('reasoning diagnostics accept only known protocol fields and values', () => {
  const record = 'AXHUB_EFFORT ui=ultra resolved=ultra protocol=anthropic outbound=thinking.type=adaptive,output_config.effort=max';
  assert.equal(diagnostic(record), record);
  assert.equal(diagnostic(record + ',prompt=private-fixture'), 'unclassified stderr');
  assert.equal(diagnostic(record.replace('ui=ultra', 'ui=private-fixture')), 'unclassified stderr');
});
import { HubStore } from '../desktop/store.cjs';
import { accessViolation, astrillCatalogEntry, detectAstrill, astrillHint } from '../desktop/winsock-diagnostics.cjs';

test('only access violations qualify and Winsock detection is read-only and locale independent', async () => {
  assert(accessViolation(3221225477));
  assert(accessViolation(-1073741819));
  assert(!accessViolation(null));
  assert(!accessViolation(1));
  const output = '提供程序路径: C:\\Program Files\\Astrill\\ASProxy64.dll\r\n';
  assert(astrillCatalogEntry(output));
  assert(!astrillCatalogEntry(output.replace('.dll','.dll.bak')));
  const run = (file, args, options, cb) => {
    assert.equal(file, 'C:\\Windows\\System32\\netsh.exe');
    assert.deepEqual(args, ['winsock','show','catalog']);
    assert(options.timeout < 2000);
    cb(null, output);
  };
  assert(await detectAstrill({windows:true,systemRoot:'C:\\Windows',run}));
  assert.equal(await detectAstrill({windows:false,run}),false);
  assert.equal(await detectAstrill({windows:true,systemRoot:'C:\\Windows',run:(_f,_a,_o,cb)=>cb(new Error('timeout'))}),false);
  assert.match(astrillHint('zh-Hans'),/检测到.*netsh winsock reset/);
  assert.match(astrillHint('zh-Hant'),/偵測到/);
});

test('continuous backend diagnostics redact split stderr, retain exit status and rotate within the total budget', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-log-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const log = createRuntimeLog(dir, 512);
  const child = Object.assign(new EventEmitter(), {pid:42,stderr:new PassThrough()});
  log.watch(child);
  for(let i=0;i<150;i++) child.stderr.write('WARN sqlite: access is denied\n');
  child.stderr.write('ERROR authorization: Bear');
  child.stderr.write('er fixture-private-value user@example.test proxy connection refused\n');
  child.emit('close',3221225477,null);
  const files=fs.readdirSync(path.dirname(log.file)).map(name=>fs.readFileSync(path.join(path.dirname(log.file),name)));
  assert.equal(files.length,4);
  assert(files.reduce((sum,file)=>sum+file.length,0)<=2048);
  const contents=files.join('');
  assert(!/fixture-private|user@example|Bearer/.test(contents));
  assert.match(contents,/connection refused/i);
  assert.match(contents,/0xc0000005/i);
});

test('restart repairs legacy empty catalog alongside BOM-prefixed config and private routes', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-bom-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const encryption={isEncryptionAvailable:()=>false};
  const first=new HubStore(dir,encryption);
  for(const name of [first.file,first.threadsFile])fs.writeFileSync(name,'\uFEFF'+fs.readFileSync(name,'utf8'));
  fs.writeFileSync(first.catalogFile,'\uFEFF{"models":[]}');
  const next=new HubStore(dir,encryption);
  assert.equal(JSON.parse(fs.readFileSync(next.catalogFile)).models[0].slug,'axhub-setup');
  assert.equal(fs.existsSync(path.join(dir,'auth.json')),false);
});
