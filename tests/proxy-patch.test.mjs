import {test} from 'node:test';
import assert from 'node:assert/strict';
import {patchCallbackBind} from '../scripts/lib/proxy-patch.mjs';

test('pinned OAuth callback forwarder patch binds only to loopback and fails closed on source drift',()=>{
  const anchor='addr := fmt.Sprintf("0.0.0.0:%d", port)';
  assert.equal(patchCallbackBind(`func start() { ${anchor} }`),
    'func start() { addr := fmt.Sprintf("127.0.0.1:%d", port) }');
  assert.throws(()=>patchCallbackBind('func start() {}'),/anchor changed/);
  assert.throws(()=>patchCallbackBind(`${anchor}; ${anchor}`),/anchor changed/);
  assert.throws(()=>patchCallbackBind(patchCallbackBind(anchor)),/anchor changed/);
});
