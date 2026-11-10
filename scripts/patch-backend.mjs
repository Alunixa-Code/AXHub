import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const upstream = path.join(root,'.references/codex');
const base = path.join(upstream,'codex-rs');
const lock = JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8'));
const actual = execFileSync('git',['-C',upstream,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(actual!==lock.codex.commit) throw new Error('Codex source revision does not match upstream.lock.json');
const changes=[];
function writeChanged(file, content) {
  const data=Buffer.isBuffer(content)?content:Buffer.from(content);
  if(!fs.existsSync(file)||!fs.readFileSync(file).equals(data)) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  }
}
function patch(file,transform) {
  const relative=`codex-rs/${file}`;
  const original=execFileSync('git',['-C',upstream,'show',`HEAD:${relative}`],{encoding:'utf8',maxBuffer:16*1024*1024});
  const updated=transform(original);
  if(updated===original) throw new Error(`Patch produced no change: ${file}`);
  writeChanged(path.join(base,file),updated);
  changes.push({file,sourceSha256:createHash('sha256').update(original).digest('hex'),patchedSha256:createHash('sha256').update(updated).digest('hex')});
}
function once(s,from,to) {
  if(s.split(from).length!==2) throw new Error(`Expected a unique source anchor: ${from.slice(0,100)}`);
  return s.replace(from,to);
}
function copyChanged(source, destination) {
  for(const entry of fs.readdirSync(source,{withFileTypes:true})) {
    if(entry.name==='target')continue;
    const from=path.join(source,entry.name),to=path.join(destination,entry.name);
    if(entry.isDirectory())copyChanged(from,to);
    else if(entry.isFile())writeChanged(to,fs.readFileSync(from));
  }
}
copyChanged(path.join(root,'backend/native'),path.join(base,'axhub-native'));
patch('Cargo.toml',s=>{
  s=once(s,'[workspace]','[workspace]\nexclude = ["axhub-native"]');
  return once(s,'v8 = { git = "https://github.com/openai-oss-forks/rusty_v8.git", rev = "90a65f887a0c0f048f3784afbcb320b373c8a2e0" }','v8 = { path = "../axhub-v8" }');
});
for(const [source,dest] of [['axhub.rs','core/src/axhub.rs'],['axhub_tools.rs','core/src/tools/handlers/axhub_tools.rs']]) {
  writeChanged(path.join(base,dest),fs.readFileSync(path.join(root,'backend/overlay',source)));
}
patch('core/Cargo.toml',s=>once(s,'[dependencies]','[dependencies]\naxhub-native = { path = "../axhub-native" }'));
patch('core/src/lib.rs',s=>once(s,'mod client;','mod client;\nmod axhub;'));
patch('core/src/client.rs',s=>once(s,'        let wire_api = self.client.state.provider.info().wire_api;','        if std::env::var_os("AXHUB_MODE").is_some() {\n            return crate::axhub::stream(&self.client.state.thread_id.to_string(), &model_info.slug, prompt).await;\n        }\n        let wire_api = self.client.state.provider.info().wire_api;'));
patch('core/src/tools/handlers/mod.rs',s=>'pub(crate) mod axhub_tools;\n'+s);
patch('core/src/tools/spec_plan.rs',s=>once(s,'    add_core_tool_sources(&context, &mut registry);\n\n    let registered_mcp_tools',`    add_core_tool_sources(&context, &mut registry);
    if std::env::var_os("AXHUB_MODE").is_some() {
        let thread_id = session.thread_id.to_string();
        #[allow(deprecated)]
        axhub_native::config::remember_workspace(&thread_id, turn_context.cwd.to_path_buf());
        let kernel = axhub_native::config::configured_kernel(&thread_id, &model_info.slug);
        let visible = axhub_native::kernels::schemas(kernel);
        for schema in axhub_native::kernels::all_schemas() {
            let exposed = visible.iter().any(|v| v["name"] == schema["name"]);
            registry.add(crate::tools::handlers::axhub_tools::AxhubTool::new(schema, exposed));
        }
    }

    let registered_mcp_tools`));
// Independent filenames throughout both the public config layer and core edits.
for(const file of ['config/src/lib.rs','core/src/config/mod.rs']) {
  patch(file,s=>once(s,'pub const CONFIG_TOML_FILE: &str = "config.toml";','pub const CONFIG_TOML_FILE: &str = "axhub.config.toml";'));
}
// Keep project AGENTS.md support, but isolate both per-user instruction variants.
patch('codex-home/src/instructions/mod.rs',s=>{
  s=once(s,'"AGENTS.md"','"axhub.instructions.md"');
  return once(s,'"AGENTS.override.md"','"axhub.instructions.override.md"');
});
patch('config/src/config_toml.rs',s=>once(s,'pub struct ConfigToml {','pub struct ConfigToml {\n    /// AXHub model/provider/session bindings; provider secrets live in the desktop vault.\n    #[serde(default, skip_serializing_if = "Option::is_none")]\n    pub axhub: Option<JsonValue>,'));
// Build the complete upstream CLI, including its native app-server subcommand.
// Restore the previously generated standalone entry point, if present.
writeChanged(path.join(base,'app-server/src/main.rs'),execFileSync('git',['-C',upstream,'show','HEAD:codex-rs/app-server/src/main.rs'],{encoding:'utf8'}));
patch('app-server/Cargo.toml',s=>once(s,'[dependencies]','[dependencies]\naxhub-native = { path = "../axhub-native" }'));
patch('app-server/src/main.rs',s=>once(
  s,
  'fn main() -> anyhow::Result<()> {',
  `fn main() -> anyhow::Result<()> {
    match (
        std::env::var("AXHUB_CONTROL_URL").ok(),
        std::env::var("AXHUB_CONTROL_TOKEN").ok(),
    ) {
        (Some(endpoint), Some(token)) => {
            axhub_native::config::install_control_route(endpoint, token)
                .map_err(anyhow::Error::msg)?;
            // The route is consumed by this app-server process and never inherited by tools.
            unsafe {
                std::env::remove_var("AXHUB_CONTROL_URL");
                std::env::remove_var("AXHUB_CONTROL_TOKEN");
            }
        }
        (None, None) => {}
        _ => return Err(anyhow::anyhow!("Incomplete AXHub control capability")),
    }`,
));
fs.mkdirSync(path.join(root,'.build'),{recursive:true});
fs.writeFileSync(path.join(root,'.build/backend-patches.json'),JSON.stringify({upstream:actual,changes},null,2));
console.log(`Applied ${changes.length} source patches against ${actual}`);
