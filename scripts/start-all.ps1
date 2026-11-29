<#
  Start the whole RouteSphere stack locally on Windows WITHOUT Docker.
  Usage:  .\scripts\start-all.ps1 [-NoWeb] [-Seed]
  Starts: PostgreSQL (project-local cluster, port 5433), API :4000, tracking :8001, route :8002, worker, web :3000
  Logs:   .\logs\*.log     PIDs: .\logs\pids.json     Stop: .\scripts\stop-all.ps1
#>
param([switch]$NoWeb, [switch]$Seed)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
New-Item -ItemType Directory -Force logs | Out-Null

# load .env (placeholders in .env.example; real values stay local and git-ignored)
if (-not (Test-Path .env)) { Copy-Item .env.example .env; Write-Host 'Created .env from .env.example' }
Get-Content .env | Where-Object { $_ -match '^\s*[^#\s][^=]*=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2; [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim(), 'Process')
}

$pgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName + '\bin'
if (-not (Test-Path .pgdata)) {
  Write-Host 'Initialising project-local PostgreSQL cluster (.pgdata)...'
  & "$pgBin\initdb.exe" -D .pgdata -U routesphere --auth=trust -E UTF8 | Out-Null
}
& "$pgBin\pg_isready.exe" -h localhost -p 5433 | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Starting PostgreSQL on :5433...'
  Start-Process -WindowStyle Hidden -FilePath "$pgBin\pg_ctl.exe" -ArgumentList '-D', '.pgdata', '-o', '"-p 5433"', '-l', '.pgdata.log', 'start' | Out-Null
  1..30 | ForEach-Object { Start-Sleep 1; & "$pgBin\pg_isready.exe" -h localhost -p 5433 | Out-Null; if ($LASTEXITCODE -eq 0) { return } }
}
foreach ($db in 'routesphere', 'routesphere_test') {
  $exists = & "$pgBin\psql.exe" -h localhost -p 5433 -U routesphere -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'"
  if (-not $exists) { & "$pgBin\createdb.exe" -h localhost -p 5433 -U routesphere $db }
}

Push-Location apps\api
npm run migrate | Out-Null
if ($Seed) { npm run seed -- --reset } else { npm run seed }
Pop-Location

$py = Join-Path $root '.venv\Scripts\python.exe'
$procs = @{}
function Launch($name, $file, $argList, $dir) {
  $p = Start-Process -PassThru -WindowStyle Hidden -FilePath $file -ArgumentList $argList -WorkingDirectory $dir `
    -RedirectStandardOutput "$root\logs\$name.log" -RedirectStandardError "$root\logs\$name.err.log"
  $procs[$name] = $p.Id; Write-Host ("started {0} (pid {1})" -f $name, $p.Id)
}
Launch 'tracking' $py @('-m', 'uvicorn', 'app.main:app', '--port', $env:TRACKING_PORT) "$root\apps\tracking-service"
Launch 'route'    $py @('-m', 'uvicorn', 'app.main:app', '--port', $env:ROUTE_PORT) "$root\apps\route-service"
Launch 'api'      'npm.cmd' @('start') "$root\apps\api"
Launch 'worker'   'npm.cmd' @('start') "$root\apps\worker"
if (-not $NoWeb) {
  # production build when available (what gets deployed); otherwise the dev server
  $webCmd = if (Test-Path "$root\apps\web\.next\BUILD_ID") { @('run', 'start') } else { @('run', 'dev') }
  Launch 'web' 'npm.cmd' $webCmd "$root\apps\web"
}
$procs | ConvertTo-Json | Set-Content logs\pids.json

Write-Host 'Waiting for health...'
foreach ($u in "http://localhost:$($env:API_PORT)/ready", "http://localhost:$($env:TRACKING_PORT)/ready", "http://localhost:$($env:ROUTE_PORT)/ready") {
  $ok = $false
  1..40 | ForEach-Object { if (-not $ok) { try { Invoke-RestMethod $u -TimeoutSec 2 | Out-Null; $ok = $true } catch { Start-Sleep 1 } } }
  Write-Host ("{0} -> {1}" -f $u, $(if ($ok) { 'UP' } else { 'DOWN (see logs\)' }))
}
Write-Host "`nWeb: http://localhost:$($env:WEB_PORT)   API docs: http://localhost:$($env:API_PORT)/api/v1/docs"
Write-Host 'Demo login: dispatcher@routesphere.test / Passw0rd!demo  (see README for all roles)'
