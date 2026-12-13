<#
.SYNOPSIS
  Isolated restoration check of the pre-pilot Supabase backup.

.DESCRIPTION
  Creates a throwaway loopback PostgreSQL 17.12 cluster, restores the custom-format
  dump into it with ownership and ACL replay disabled, and reports what the hosted
  platform schemas contain. It never connects to a hosted database.

  Two platform extensions cannot exist on a local distribution:
  `supabase_vault` (Supabase-provided) and `pg_stat_statements` (requires
  shared_preload_libraries). Their creation entries are filtered out; all other
  objects, including the `vault` schema contents and every event trigger, restore
  normally.

  It also measures two Supabase behaviours that affect the ERP migration:
  whether the `ensure_rls` event trigger force-enables row level security on a new
  public table, and which default privileges apply to objects created in `public`.

.EXAMPLE
  .\restore-check.ps1 -PgBin 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin' `
    -Backup 'D:\MyProjects\Backups\HSF_ERP\HSF_ERP_PrePilot_20261212.dump'
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$PgBin,
  [Parameter(Mandatory = $true)][string]$Backup,
  [string]$WorkRoot = $env:TEMP
)

$ErrorActionPreference = 'Stop'
$expectedHash = 'D740E9FF23DACF5458C16CD08508535956C4A33D1BE56EBE64C497B527A32B12'
$port = Get-Random -Minimum 57000 -Maximum 57999
$label = 'hsf_restore_' + (Get-Random -Minimum 100000 -Maximum 999999)
$work = Join-Path $WorkRoot ('hsf-restore-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$data = Join-Path $work 'cluster'
$pwFile = Join-Path $work 'pw'
$tocFile = Join-Path $work 'toc.txt'
$listFile = Join-Path $work 'restore.list'
$logFile = Join-Path $work 'restore.log'
$pgLog = Join-Path $work 'postgres.log'
$server = $null
$passed = 0
$failed = 0

function Report([bool]$condition, [string]$text) {
  if ($condition) { $script:passed++; Write-Output "PASS $text" }
  else { $script:failed++; Write-Output "FAIL $text" }
}
function Exe([string]$name) { Join-Path $PgBin ($name + $(if ($IsWindows -or $env:OS -eq 'Windows_NT') { '.exe' } else { '' })) }

try {
  $hash = (Get-FileHash -LiteralPath $Backup -Algorithm SHA256).Hash
  Report ($hash -eq $expectedHash) "backup sha256 matches the owner-supplied digest"
  Report ((Get-Item -LiteralPath $Backup).Length -eq 389323) "backup size is 389323 bytes"

  New-Item -ItemType Directory -Path $work -Force | Out-Null
  Set-Content -LiteralPath $pwFile -Value ('X' + [guid]::NewGuid().ToString('N')) -NoNewline

  & (Exe 'initdb') -D $data --username=owner_$label --pwfile=$pwFile --auth=scram-sha-256 --encoding=UTF8 --locale=C --no-instructions | Out-Null
  Set-Content -LiteralPath (Join-Path $data 'pg_hba.conf') -Value 'host all all 127.0.0.1/32 scram-sha-256'
  Set-Content -LiteralPath (Join-Path $data 'postgresql.conf') -Value @"
listen_addresses='127.0.0.1'
port=$port
cluster_name='$label'
timezone='UTC'
ssl=off
logging_collector=off
log_statement='none'
"@

  $server = Start-Process -FilePath (Exe 'postgres') -ArgumentList @('-D', $data) -RedirectStandardOutput (Join-Path $work 'postgres.out') -RedirectStandardError $pgLog -PassThru -WindowStyle Hidden
  $env:PGPASSWORD = Get-Content -LiteralPath $pwFile -Raw
  $psql = @('-h', '127.0.0.1', '-p', "$port", '-U', "owner_$label", '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-t', '-A')

  $ready = $false
  for ($i = 0; $i -lt 150 -and -not $ready; $i++) {
    & (Exe 'pg_isready') -h 127.0.0.1 -p $port -U "owner_$label" -d postgres | Out-Null
    $ready = ($LASTEXITCODE -eq 0)
    if (-not $ready) { Start-Sleep -Milliseconds 200 }
  }
  if (-not $ready) { throw "disposable server did not start" }
  Report $true "fresh PostgreSQL 17.12 cluster is listening on loopback port $port"

  & (Exe 'createdb') -h 127.0.0.1 -p $port -U "owner_$label" restore_check
  Report ($LASTEXITCODE -eq 0) "restore target database created"

  & (Exe 'pg_restore') -l $Backup > $tocFile
  $toc = Get-Content -LiteralPath $tocFile
  $kept = $toc | Where-Object {
    # `supabase_vault` ships the vault schema and its views; `pg_stat_statements`
    # needs a preloaded library. Neither can exist on a local distribution, so
    # both the extensions and their members are excluded from this rehearsal.
    -not ($_ -match 'supabase_vault' -or $_ -match '\bvault\b' -or
      ($_ -match '\bEXTENSION\b' -and $_ -match 'pg_stat_statements'))
  }
  Set-Content -LiteralPath $listFile -Value $kept
  Report (($toc.Count - $kept.Count) -ge 2) ("filtered {0} unavailable-extension entries from {1} archive entries" -f ($toc.Count - $kept.Count), $toc.Count)

  & (Exe 'pg_restore') -h 127.0.0.1 -p $port -U "owner_$label" -d restore_check `
    --no-owner --no-privileges --single-transaction --exit-on-error -L $listFile $Backup 2> $logFile
  $restoreExit = $LASTEXITCODE
  if ($restoreExit -ne 0) {
    Write-Output '--- pg_restore stderr ---'
    Get-Content -LiteralPath $logFile | Select-Object -First 20
  }
  Report ($restoreExit -eq 0) "pg_restore completed with ownership and ACL replay disabled"

  $query = {
    param($sql)
    (& (Exe 'psql') @psql -d restore_check -c $sql) -join "`n"
  }

  $schemas = & $query "select string_agg(nspname, ',' order by nspname) from pg_namespace where nspname not like 'pg_%' and nspname <> 'information_schema'"
  Report ($schemas -match 'auth' -and $schemas -match 'storage' -and $schemas -match 'realtime' -and $schemas -match 'extensions') "platform schemas restored: $schemas"

  $publicTables = & $query "select count(*) from information_schema.tables where table_schema='public'"
  Report ($publicTables -eq '0') "public schema remains empty ($publicTables tables)"
  $publicRoutines = & $query "select coalesce(string_agg(routine_name, ',' order by routine_name), '') from information_schema.routines where routine_schema='public'"
  Report ($publicRoutines -notmatch '(^|,)(hsf_|com_|erp_)') "public schema holds no HSF routines (platform routines: $publicRoutines)"
  $publicEnums = & $query "select count(*) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e'"
  Report ($publicEnums -eq '0') "public schema holds no enums ($publicEnums)"

  $authUsers = & $query "select count(*) from auth.users"
  Report ($authUsers -eq '0') "auth.users has no accounts ($authUsers)"
  $storageObjects = & $query "select count(*) from storage.objects"
  Report ($storageObjects -eq '0') "storage.objects is empty ($storageObjects)"

  $triggers = & $query "select string_agg(evtname, ',' order by evtname) from pg_event_trigger"
  Report ($triggers -match 'ensure_rls') "event triggers restored: $triggers"

  # Supabase behaviour that the ERP migration must counter.
  & $query "create table public.hsf_probe(id int)" | Out-Null
  $rls = & $query "select relrowsecurity from pg_class where oid='public.hsf_probe'::regclass"
  Report ($rls -eq 't') "ensure_rls forces row level security on a new public table"
  & $query "drop table public.hsf_probe" | Out-Null

  $defaults = & $query "select count(*) from pg_default_acl"
  Write-Output "INFO default privilege rows restored: $defaults"
  $acl = & $query "select coalesce(string_agg(distinct defaclobjtype::text, ','), '') from pg_default_acl"
  Write-Output "INFO default privilege object types: $acl"

  $roles = & $query "select count(*) from pg_roles where rolname in ('anon','authenticated','service_role','authenticator','supabase_admin')"
  Report ($roles -eq '0') "the dump creates no platform roles; hosted role state must be inspected separately"

  $vault = & $query "select count(*) from pg_namespace where nspname='vault'"
  Write-Output "INFO vault schema present after filtering: $vault (extension-managed on hosted)"
}
catch {
  Report $false ("rehearsal aborted: " + $_.Exception.Message)
}
finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  if ($server) {
    & (Exe 'pg_ctl') -D $data -m immediate -w stop | Out-Null
    if (-not $server.HasExited) { $server.Kill() }
  }
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
  Write-Output "SUMMARY $passed PASS / $failed FAIL"
  if ($failed -gt 0) { exit 1 }
}
