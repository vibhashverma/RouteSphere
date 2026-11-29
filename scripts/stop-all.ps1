# Stop services started by start-all.ps1 (leaves the PostgreSQL cluster running unless -Db is given).
param([switch]$Db)
$root = Split-Path -Parent $PSScriptRoot
$f = Join-Path $root 'logs\pids.json'
if (Test-Path $f) {
  (Get-Content $f | ConvertFrom-Json).PSObject.Properties | ForEach-Object {
    # taskkill /T also stops child processes (npm -> node, uvicorn workers)
    taskkill /PID $_.Value /T /F 2>$null | Out-Null; Write-Host "stopped $($_.Name)"
  }
  Remove-Item $f
}
if ($Db) {
  $pgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName + '\bin'
  & "$pgBin\pg_ctl.exe" -D (Join-Path $root '.pgdata') stop -m fast
}
