$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$go = Join-Path $root '.build\toolchains\go\bin\go.exe'
if (!(Test-Path -LiteralPath $go)) { $go = (Get-Command go -ErrorAction Stop).Source }
$env:PATH = "$(Split-Path -Parent $go);$env:PATH"
$env:GOTOOLCHAIN = 'local'
New-Item -ItemType Directory -Force -Path '.build\bin' | Out-Null
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
Push-Location -LiteralPath '.references\proxy'
try {
    & $go build -trimpath -ldflags "-s -w -X main.Version=axhub-$version" -o "$root\.build\bin\CLIProxyAPI.exe" ./cmd/server
    if ($LASTEXITCODE -ne 0) { throw "CLIProxyAPI build failed: $LASTEXITCODE" }
} finally { Pop-Location }
Get-FileHash -LiteralPath '.build\bin\CLIProxyAPI.exe' -Algorithm SHA256
