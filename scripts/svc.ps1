<#
  Stop / start ONE service of the local stack (used by incident drills).
  Usage: .\scripts\svc.ps1 -Action stop|start|status -Name api|tracking|route|worker|web
#>
param([Parameter(Mandatory)][ValidateSet('stop', 'start', 'status')]$Action, [Parameter(Mandatory)][ValidateSet('api', 'tracking', 'route', 'worker', 'web')]$Name)
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $root 'logs\pids.json'
$pids = if (Test-Path $pidFile) { Get-Content $pidFile | ConvertFrom-Json } else { [pscustomobject]@{} }
function Save() { $pids | ConvertTo-Json | Set-Content $pidFile }

Get-Content (Join-Path $root '.env') | Where-Object { $_ -match '^\s*[^#\s][^=]*=' } | ForEach-Object { $k, $v = $_ -split '=', 2; [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim(), 'Process') }
$py = Join-Path $root '.venv\Scripts\python.exe'
$def = @{
  tracking = @($py, @('-m', 'uvicorn', 'app.main:app', '--port', $env:TRACKING_PORT), 'apps\tracking-service')
  route    = @($py, @('-m', 'uvicorn', 'app.main:app', '--port', $env:ROUTE_PORT), 'apps\route-service')
  api      = @('npm.cmd', @('start'), 'apps\api')
  worker   = @('npm.cmd', @('start'), 'apps\worker')
  web      = @('npm.cmd', @('run', 'start'), 'apps\web')
}
if ($Action -eq 'stop') {
  $id = $pids.$Name; if ($id) { taskkill /PID $id /T /F 2>$null | Out-Null; $pids.PSObject.Properties.Remove($Name); Save }
  Write-Host "$Name stopped"
}
elseif ($Action -eq 'start') {
  $d = $def[$Name]
  $p = Start-Process -PassThru -WindowStyle Hidden -FilePath $d[0] -ArgumentList $d[1] -WorkingDirectory (Join-Path $root $d[2]) -RedirectStandardOutput "$root\logs\$Name.log" -RedirectStandardError "$root\logs\$Name.err.log"
  if ($pids.PSObject.Properties[$Name]) { $pids.$Name = $p.Id } else { $pids | Add-Member -NotePropertyName $Name -NotePropertyValue $p.Id }
  Save; Write-Host "$Name started (pid $($p.Id))"
}
else { $id = $pids.$Name; if ($id -and (Get-Process -Id $id -ErrorAction SilentlyContinue)) { Write-Host "$Name running (pid $id)" } else { Write-Host "$Name not running" } }
