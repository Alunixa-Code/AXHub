import fs from 'node:fs';
import path from 'node:path';
import { Rpc } from './verify-backend.mjs';
import { verifyCompaction } from './verify-compaction.mjs';

const root=path.resolve(import.meta.dirname,'..');
const binary=path.resolve(process.argv[2]??path.join(root,'.build/bin',process.platform==='win32'?'codex.exe':'codex'));
const artifacts=path.join(root,'.artifacts');
fs.mkdirSync(artifacts,{recursive:true});
const directory=fs.mkdtempSync(path.join(artifacts,'verify-compaction-'));
const report=await verifyCompaction(binary,directory,Rpc,process.argv[3]?path.resolve(process.argv[3]):null);
console.log(JSON.stringify({directory,...report},null,2));
