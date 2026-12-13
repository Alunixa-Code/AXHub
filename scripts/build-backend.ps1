param([switch]$SkipPatch, [ValidateRange(1,16)][int]$Jobs = 4)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
if (!$SkipPatch) {
    node scripts/patch-backend.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Backend patch queue failed' }
}
. "$PSScriptRoot\prepare-v8.ps1"
$env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'core.longpaths'
$env:GIT_CONFIG_VALUE_0 = 'true'
$env:CARGO_TARGET_DIR = Join-Path $root '.build\cargo-target'
$env:CARGO_PROFILE_RELEASE_DEBUG = '0'
$env:CARGO_PROFILE_RELEASE_STRIP = 'symbols'
$env:CARGO_PROFILE_RELEASE_LTO = 'off'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL = '2'
$env:CARGO_PROFILE_RELEASE_PANIC = 'abort'
$env:CARGO_BUILD_JOBS = "$Jobs"
# Preserve upstream release optimization and static MSVC runtime configuration.
Push-Location -LiteralPath '.references\codex\codex-rs'
try {
    cargo +1.99.1 build --release -j $Jobs -p codex-cli --bin codex
    if ($LASTEXITCODE -ne 0) { throw "codex-rs release build failed: $LASTEXITCODE" }
} finally { Pop-Location }
Copy-Item -LiteralPath '.build\cargo-target\release\codex.exe' -Destination '.build\bin\codex.exe' -Force
Get-FileHash -LiteralPath '.build\bin\codex.exe' -Algorithm SHA256
