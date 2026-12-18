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
$overlay = $null
try {
    $overlay = (& node (Join-Path $root 'scripts\proxy-overlay.mjs') create).Trim()
    if ($LASTEXITCODE -ne 0 -or !$overlay) { throw 'Could not prepare the pinned loopback OAuth callback patch' }
    & $go test -p 4 -overlay $overlay ./internal/registry ./internal/runtime/executor -run '^TestAXHubClaude' -count=1
    if ($LASTEXITCODE -ne 0) { throw 'Claude protocol gateway regressions failed' }
    & $go build -trimpath -overlay $overlay -ldflags "-s -w -X main.Version=axhub-$version" -o "$root\.build\bin\CLIProxyAPI.exe" ./cmd/server
    if ($LASTEXITCODE -ne 0) { throw "CLIProxyAPI build failed: $LASTEXITCODE" }
} finally {
    if ($overlay) {
        & node (Join-Path $root 'scripts\proxy-overlay.mjs') clean $overlay
        if ($LASTEXITCODE -ne 0) { throw 'Could not clean the managed CLIProxyAPI build overlay' }
    }
    Pop-Location
}
Get-FileHash -LiteralPath '.build\bin\CLIProxyAPI.exe' -Algorithm SHA256
