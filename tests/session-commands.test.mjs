import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {verifySessionCommands} from '../scripts/verify-session-commands.mjs';

const binary=process.env.AXHUB_TEST_BACKEND;
test('compiled backend messages and waits across active, cold and resumed sessions and executes native PowerShell', {
  skip:!binary||!fs.existsSync(binary),
},async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-session-command-'));
  const proof=await verifySessionCommands(binary,directory);
  fs.writeFileSync(path.join(directory,'proof.json'),JSON.stringify(proof,null,2));
  assert.deepEqual(proof.sessions.map(item=>item.state),['active','on-disk','resumed']);
  if(process.platform==='win32')assert.deepEqual(proof.commands.map(item=>[item.mode,item.escalated]),
    [['full',false],['request',false],['guardian',false],['request',true],['guardian',true]]);
});
