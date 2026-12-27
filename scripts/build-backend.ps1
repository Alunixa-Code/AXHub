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
# Keep standalone local builds as private-path neutral as hosted release builds.
if (!$env:CARGO_ENCODED_RUSTFLAGS -and !$env:RUSTFLAGS) {
    $upstreamRoot = (Get-Item -LiteralPath (Join-Path $root '.references\codex')).Target
    if (!$upstreamRoot) { $upstreamRoot = Join-Path $root '.references\codex' }
    $env:CARGO_ENCODED_RUSTFLAGS = @('-C', 'link-arg=/STACK:8388608', '-C', 'target-feature=+crt-static',
        '-C', 'target-cpu=x86-64', "--remap-path-prefix=$env:USERPROFILE=/axhub/toolchain",
        "--remap-path-prefix=$root=/axhub/source",
        "--remap-path-prefix=$upstreamRoot=/axhub/source/.references/codex") -join [char]31
}
# Rust path remapping cannot sanitize __FILE__ constants in AWS-LC's C objects.
# Keep filenames for diagnostics while trimming the private user-home prefix.
$nativeFlags = $env:AWS_LC_SYS_CFLAGS_x86_64_pc_windows_msvc
$escapedFlags = $env:CC_SHELL_ESCAPED_FLAGS
$privatePrefix = $env:USERPROFILE.Replace('\', '/').TrimEnd('/') + '/'
$env:AWS_LC_SYS_CFLAGS_x86_64_pc_windows_msvc = ($nativeFlags + ' "/d1trimfile:' + $privatePrefix + '"').Trim()
$env:CC_SHELL_ESCAPED_FLAGS = '1'
# Preserve upstream release optimization and static MSVC runtime configuration.
Push-Location -LiteralPath '.references\codex\codex-rs'
try {
    cargo +1.99.1 build --release -j $Jobs -p codex-cli --bin codex -p codex-windows-sandbox --bin codex-command-runner --bin codex-windows-sandbox-setup
    if ($LASTEXITCODE -ne 0) { throw "codex-rs release build failed: $LASTEXITCODE" }
} finally {
    Pop-Location
    $env:AWS_LC_SYS_CFLAGS_x86_64_pc_windows_msvc = $nativeFlags
    $env:CC_SHELL_ESCAPED_FLAGS = $escapedFlags
}
Copy-Item -LiteralPath '.build\cargo-target\release\codex.exe' -Destination '.build\bin\codex.exe' -Force
foreach ($helper in @('codex-command-runner', 'codex-windows-sandbox-setup')) {
    Copy-Item -LiteralPath ".build\cargo-target\release\$helper.exe" -Destination ".build\bin\$helper.exe" -Force
}
Get-Sha256Hex (Join-Path $root '.build\bin\codex.exe')
