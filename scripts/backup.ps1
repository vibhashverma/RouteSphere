<#
  Logical backup of the RouteSphere database (pg_dump custom format) + uploaded proof-of-delivery files.
  Usage: .\scripts\backup.ps1 [-Db routesphere] [-Port 5433] [-Keep 14]
  Output: backups\routesphere-<UTC timestamp>.dump (+ .uploads.zip) and a SHA-256 manifest. Old backups beyond -Keep are pruned.
  Schedule (Windows Task Scheduler) daily; in the Docker stack run the same pg_dump from a cron container.
#>
param([string]$Db = 'routesphere', [int]$Port = 5433, [int]$Keep = 14)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName + '\bin'
$dir = Join-Path $root 'backups'; New-Item -ItemType Directory -Force $dir | Out-Null
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$file = Join-Path $dir "$Db-$stamp.dump"
& "$pgBin\pg_dump.exe" -h localhost -p $Port -U routesphere -d $Db -Fc -Z 6 -f $file
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
$uploads = Join-Path $root 'storage\uploads'
if (Test-Path $uploads) { Compress-Archive -Path "$uploads\*" -DestinationPath "$file.uploads.zip" -Force }
$hash = (Get-FileHash $file -Algorithm SHA256).Hash
"$hash  $(Split-Path $file -Leaf)" | Add-Content (Join-Path $dir 'MANIFEST.sha256')
Get-ChildItem $dir -Filter "$Db-*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep | ForEach-Object { Remove-Item $_.FullName -Force; Remove-Item "$($_.FullName).uploads.zip" -Force -ErrorAction SilentlyContinue }
Write-Host ("backup OK: {0} ({1:N0} KB) sha256={2}" -f $file, ((Get-Item $file).Length / 1KB), $hash.Substring(0, 16))
Write-Output $file
