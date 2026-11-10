param(
    [Parameter(Mandatory=$true)][ValidateSet('dependencies','proxy','cargo-fetch','backend')][string]$Job
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
New-Item -ItemType Directory -Force -Path '.build\jobs' | Out-Null
$commands = @{
    dependencies = "Set-Location -LiteralPath '$root'; & npm.cmd install --no-audit --no-fund; exit `$LASTEXITCODE"
    proxy = "& '$root\scripts\build-proxy.ps1'"
    'cargo-fetch' = "Set-Location -LiteralPath '$root\.references\codex\codex-rs'; & cargo +1.95.0 fetch; exit `$LASTEXITCODE"
    backend = "& '$root\scripts\build-backend.ps1'"
}
$jobScript = Join-Path $root ".build\jobs\$Job.ps1"
Set-Content -LiteralPath $jobScript -Value $commands[$Job] -Encoding utf8
$process = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$jobScript`"") -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput "$root\.build\jobs\$Job.out.log" -RedirectStandardError "$root\.build\jobs\$Job.err.log" -PassThru
@{job=$Job;pid=$process.Id;started=(Get-Date).ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath ".build\jobs\$Job.json"
Write-Output "$Job started: PID $($process.Id)"
