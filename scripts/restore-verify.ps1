<#
  Restore a backup into a THROWAWAY database and prove it is usable (row counts + constraints + a functional query),
  then drop the scratch database. Never touches the live database.
  Usage: .\scripts\restore-verify.ps1 [-Dump backups\x.dump] [-SourceDb routesphere] [-Port 5433]
#>
param([string]$Dump, [string]$SourceDb = 'routesphere', [int]$Port = 5433)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pgBin = (Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName + '\bin'
if (-not $Dump) { $Dump = (Get-ChildItem (Join-Path $root 'backups') -Filter "$SourceDb-*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName }
if (-not (Test-Path $Dump)) { throw "dump not found: $Dump" }
$expect = (Get-Content (Join-Path $root 'backups\MANIFEST.sha256') | Where-Object { $_ -match [regex]::Escape((Split-Path $Dump -Leaf)) } | Select-Object -Last 1).Split(' ')[0]
$actual = (Get-FileHash $Dump -Algorithm SHA256).Hash
"checksum: $(if ($expect -eq $actual) { 'MATCH' } else { 'MISMATCH' })  $($actual.Substring(0,16))"
if ($expect -ne $actual) { throw 'backup file corrupted' }

$scratch = 'restore_verify_' + (Get-Date -Format 'HHmmss')
& "$pgBin\createdb.exe" -h localhost -p $Port -U routesphere $scratch
try {
  & "$pgBin\pg_restore.exe" -h localhost -p $Port -U routesphere -d $scratch --no-owner $Dump
  $tables = 'users', 'shipments', 'shipment_status_history', 'assignments', 'gps_events', 'vehicle_latest_location', 'proof_of_delivery', 'notifications', 'audit_logs', 'vehicles', 'drivers'
  $bad = 0
  foreach ($t in $tables) {
    $a = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $SourceDb -tAc "SELECT count(*) FROM $t").Trim()
    $b = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $scratch -tAc "SELECT count(*) FROM $t").Trim()
    # live DB may have grown since the dump; the restored copy must not have MORE rows than live and must be non-empty where live is
    $ok = ([int]$b -le [int]$a) -and (([int]$a -eq 0) -or ([int]$b -gt 0))
    if (-not $ok) { $bad++ }
    "{0,-26} live={1,-6} restored={2,-6} {3}" -f $t, $a, $b, $(if ($ok) { 'ok' } else { 'MISMATCH' })
  }
  $fk = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $scratch -tAc "SELECT count(*) FROM pg_constraint WHERE contype='f'").Trim()
  $ix = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $scratch -tAc "SELECT count(*) FROM pg_indexes WHERE schemaname='public'").Trim()
  "constraints: $fk foreign keys, $ix indexes restored"
  $orph = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $scratch -tAc "SELECT count(*) FROM assignments a LEFT JOIN shipments s ON s.id=a.shipment_id WHERE s.id IS NULL").Trim()
  "referential check: $orph orphaned assignments (expected 0)"
  $proj = (& "$pgBin\psql.exe" -h localhost -p $Port -U routesphere -d $scratch -tAc "SELECT count(*) FROM vehicle_latest_location l WHERE l.recorded_at <> (SELECT max(recorded_at) FROM gps_events e WHERE e.vehicle_id=l.vehicle_id)").Trim()
  "capstone invariant on restored data: $proj projections differ from newest event (expected 0)"
  if ($bad -gt 0 -or $orph -ne '0' -or $proj -ne '0') { throw 'RESTORE VERIFICATION FAILED' }
  'RESTORE VERIFIED'
}
finally { & "$pgBin\dropdb.exe" -h localhost -p $Port -U routesphere --if-exists $scratch }
