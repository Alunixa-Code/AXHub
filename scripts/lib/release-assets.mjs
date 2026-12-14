import fs from 'node:fs';
import path from 'node:path';
import {sha256} from './build-inputs.mjs';

export async function writePublicManifest(root,stage,files){
  const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version;
  const artifacts=await Promise.all(files.map(async file=>({name:path.basename(file),bytes:fs.statSync(file).size,sha256:await sha256(file)})));
  const report={version,sourceRevision:stage.sourceRevision,platform:stage.platform,arch:stage.arch,
    patchedArchiveSha256:stage.patchedArchiveSha256,backendSha256:stage.backendSha256,proxySha256:stage.proxySha256,artifacts};
  const file=path.join(root,'.artifacts/releases',`AXHub-${version}-${stage.platform}-${stage.arch}-manifest.json`);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  return report;
}
