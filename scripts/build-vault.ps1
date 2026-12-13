$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$crate = Join-Path $root 'backend\vault'
Push-Location -LiteralPath $crate
try {
    cargo +1.99.1 build --release -j 4
    if ($LASTEXITCODE -ne 0) { throw "Credential helper release build failed: $LASTEXITCODE" }
} finally { Pop-Location }
$bin = Join-Path $root '.build\bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
Copy-Item -LiteralPath (Join-Path $crate 'target\release\axhub-vault.exe') -Destination $bin -Force
Get-FileHash -LiteralPath (Join-Path $bin 'axhub-vault.exe') -Algorithm SHA256
