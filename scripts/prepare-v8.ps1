$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = 'x86_64-pc-windows-msvc'
$version = '152.2.0'
$profile = 'ptrcomp_sandbox_release'
$directory = Join-Path $root '.build\v8'
New-Item -ItemType Directory -Force -Path $directory | Out-Null
function Get-Sha256Hex([string]$file) {
    $algorithm = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($file)
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $algorithm.Dispose()
    }
}
$manifest = "rusty_v8_${profile}_${target}.sha256"
$url = "https://github.com/openai/codex/releases/download/rusty-v8-v$version"
$manifestPath = Join-Path $directory $manifest
if (!(Test-Path -LiteralPath $manifestPath)) { Invoke-WebRequest "$url/$manifest" -OutFile $manifestPath }
$trusted = Join-Path $root '.references\codex\third_party\v8\rusty_v8_152_2_0_release_manifests.sha256'
$entry = Get-Content -LiteralPath $trusted | Where-Object { $_.EndsWith("  $manifest") }
if (!$entry) { throw "V8 manifest is not pinned by the upstream trusted checksum file" }
$expected = ($entry -split '\s+')[0]
if ((Get-Sha256Hex $manifestPath) -ne $expected) { throw 'V8 manifest checksum mismatch' }
foreach ($line in (Get-Content -LiteralPath $manifestPath)) {
    $parts = $line.Trim() -split '\s+',2
    if ($parts.Count -ne 2) { throw 'Invalid V8 checksum manifest' }
    $file = $parts[1].TrimStart('*')
    if ([IO.Path]::GetFileName($file) -ne $file) { throw 'Unexpected V8 artifact filename' }
    $filePath = Join-Path $directory $file
    if (!(Test-Path -LiteralPath $filePath)) { Invoke-WebRequest "$url/$file" -OutFile $filePath }
    if ((Get-Sha256Hex $filePath) -ne $parts[0]) { throw "V8 artifact checksum mismatch: $file" }
}
$env:RUSTY_V8_ARCHIVE = Join-Path $directory "rusty_v8_${profile}_${target}.lib.gz"
$env:RUSTY_V8_SRC_BINDING_PATH = Join-Path $directory "src_binding_${profile}_${target}.rs"
Write-Output 'Verified pinned V8 archive and Rust bindings'
