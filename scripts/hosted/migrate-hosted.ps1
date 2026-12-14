<#
.SYNOPSIS
  Prepared, hash-verified hosted migration runner for the HSF ERP COM pilot.

.DESCRIPTION
  Modes:
    VerifyOnly     Hash-verify the local package against manifest.json. No network.
    Preflight      Read-only target verification through the Supabase session pooler.
    Apply          Apply an ordered stage: baseline + scripts 01-06 (-Stage core),
                   or script 07 only (-Stage provision).
    SeedMasterData Insert the owner-approved organization, COM unit, Head Office
                   location and mapping between the core and provision stages.
    ApplyCorrection Apply the hash-pinned two-stage Google enrollment hook delta.
    Rollback       Disable and remove the pilot boundary.

  Safety:
    * every script is SHA-256 checked against manifest.json before any write;
    * the target is verified as PostgreSQL 17.12, database `postgres`, session
      user `postgres`, and the project reference must match the login name;
    * TLS uses sslmode=verify-full with the owner-supplied root certificate;
    * ON_ERROR_STOP=1 for every script and no implicit transaction wrapping
      except where the manifest marks the script single-transaction;
    * the password is read with Read-Host -AsSecureString, exported only to the
      child process environment, never logged and cleared in `finally`;
    * Apply, SeedMasterData and Rollback require the operator to type an exact
      confirmation phrase before the first write.

.EXAMPLE
  .\migrate-hosted.ps1 -Mode VerifyOnly

.EXAMPLE
  .\migrate-hosted.ps1 -Mode Preflight `
    -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'

.EXAMPLE
  .\migrate-hosted.ps1 -Mode Apply -Stage core -IncludeBaseline `
    -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'

.EXAMPLE
  .\migrate-hosted.ps1 -Mode SeedMasterData `
    -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt' `
    -OrganizationId <uuid> -OrgLegalName '<approved>' -OrgShortName '<approved>' `
    -UnitId <uuid> -UnitCode '<approved>' `
    -LocationId <uuid> -LocationCode '<approved>' -LocationName '<approved>' `
    -LocationType '<approved>'

.EXAMPLE
  .\migrate-hosted.ps1 -Mode Apply -Stage provision `
    -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt' `
    -OrganizationId <uuid> -UnitId <uuid> -LocationId <uuid>
#>
[CmdletBinding()]
param(
  [ValidateSet('VerifyOnly', 'Preflight', 'Apply', 'SeedMasterData', 'ApplyCorrection', 'Rollback')]
  [string]$Mode = 'VerifyOnly',
  [ValidateSet('core', 'provision')]
  [string]$Stage = 'core',
  [string]$PgBin = 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin',
  [string]$PackageDir = (Join-Path $PSScriptRoot '..\..\infrastructure\hosted-migration\dist'),
  [string]$LogDirectory = (Join-Path $PSScriptRoot '..\..\artifacts\hosted-migration-logs'),
  [string]$ProjectRef = 'pphowjtlaoojobpnnjit',
  [string]$DbHost = 'aws-1-ap-southeast-1.pooler.supabase.com',
  [int]$Port = 5432,
  [string]$Database = 'postgres',
  [string]$UserName = 'postgres.pphowjtlaoojobpnnjit',
  [string]$SslRootCert = '',
  [string]$OrganizationId = '',
  [string]$UnitId = '',
  [string]$LocationId = '',
  [string]$OrgLegalName = '',
  [string]$OrgShortName = '',
  [string]$UnitCode = '',
  [string]$LocationCode = '',
  [string]$LocationName = '',
  [string]$LocationType = '',
  [switch]$IncludeBaseline
)

$ErrorActionPreference = 'Stop'
$expectedVersion = '17.12'
$failures = 0
$logPath = $null
$masterVariables = @()

function Write-Log([string]$text) {
  Write-Host $text
  if ($logPath) { Add-Content -LiteralPath $logPath -Value $text -Encoding utf8 }
}
function Fail([string]$text) {
  $script:failures++
  Write-Log "FAIL $text"
}
function Ok([string]$text) { Write-Log "PASS $text" }
function Exe([string]$name) { Join-Path $PgBin ($name + '.exe') }

function Get-Text([string]$plainPassword, [string]$sql) {
  $env:PGPASSWORD = $plainPassword
  $env:PGSSLMODE = 'verify-full'
  $env:PGSSLROOTCERT = $SslRootCert
  try {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $result = & (Exe 'psql') '-h' $DbHost '-p' $Port '-U' $UserName '-d' $Database `
        '-X' '-q' '-t' '-A' '-v' 'ON_ERROR_STOP=1' '-c' $sql 2>&1
      $exit = $LASTEXITCODE
    }
    finally {
      $ErrorActionPreference = $previous
    }
    $text = @($result | ForEach-Object { [string]$_ })
    if ($exit -ne 0) { throw ($text -join ' ') }
    return ($text -join "`n").Trim()
  }
  finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
    Remove-Item Env:PGSSLROOTCERT -ErrorAction SilentlyContinue
  }
}

function Invoke-Script([string]$plainPassword, [string]$file, [bool]$singleTransaction) {
  $arguments = @('-h', $DbHost, '-p', $Port, '-U', $UserName, '-d', $Database,
    '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-v', "hsf_org=$OrganizationId", '-v', "hsf_unit=$UnitId", '-v', "hsf_location=$LocationId")
  $arguments += $masterVariables
  if ($singleTransaction) { $arguments += '-1' }
  $arguments += @('-f', $file)
  $env:PGPASSWORD = $plainPassword
  $env:PGSSLMODE = 'verify-full'
  $env:PGSSLROOTCERT = $SslRootCert
  try {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $output = & (Exe 'psql') @arguments 2>&1
      $exit = $LASTEXITCODE
    }
    finally {
      $ErrorActionPreference = $previous
    }
    foreach ($line in @($output)) { Write-Log ("  " + [string]$line) }
    if ($null -eq $exit) { $exit = 1 }
    return [int]$exit
  }
  finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
    Remove-Item Env:PGSSLROOTCERT -ErrorAction SilentlyContinue
  }
}

function Read-PlainPassword {
  $secure = Read-Host -AsSecureString -Prompt 'Hosted database password (not echoed, not logged)'
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

try {
  if (-not (Test-Path -LiteralPath $PackageDir)) { throw "package directory not found: $PackageDir" }
  $manifestPath = Join-Path $PackageDir 'manifest.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

  Write-Log "HSF ERP hosted migration runner"
  Write-Log "mode=$Mode package=$PackageDir"
  Write-Log "target=$UserName@$DbHost`:$Port/$Database project=$ProjectRef"

  # ---- 1. Package integrity (always) --------------------------------------
  foreach ($script in $manifest.scripts) {
    $path = Join-Path $PackageDir $script.file
    if (-not (Test-Path -LiteralPath $path)) { Fail "missing script $($script.file)"; continue }
    $digest = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($digest -eq $script.sha256) { Ok "hash $($script.sha256.Substring(0, 16)) $($script.file)" }
    else { Fail "hash drift $($script.file): $digest" }
  }
  if ($UserName -notlike "*$ProjectRef*") { Fail "login '$UserName' does not name project $ProjectRef" }
  else { Ok "login name binds the requested project reference" }
  if ($failures -gt 0) { throw "package or target binding is not valid" }

  if ($Mode -eq 'VerifyOnly') {
    Write-Log "SUMMARY verify-only: package is intact and bound to $ProjectRef"
    exit 0
  }

  # ---- 2. Read-only target verification -----------------------------------
  if (-not $SslRootCert) { throw '-SslRootCert is required for a verified TLS connection' }
  if (-not (Test-Path -LiteralPath $SslRootCert)) { throw "root certificate not found: $SslRootCert" }

  New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
  $logPath = Join-Path $LogDirectory ('hosted-migration-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
  Write-Log "log=$logPath"

  $plainPassword = Read-PlainPassword
  try {
    $version = Get-Text $plainPassword "select current_setting('server_version')"
    if ($version -like "$expectedVersion*") { Ok "hosted PostgreSQL $version" } else { Fail "unexpected server version $version" }

    $identity = Get-Text $plainPassword "select current_database() || '|' || session_user || '|' || coalesce(host(inet_server_addr()), 'unknown')"
    $parts = $identity.Split('|')
    if ($parts[0] -eq $Database) { Ok "connected to database $($parts[0])" } else { Fail "wrong database $($parts[0])" }
    if ($parts[1] -eq 'postgres') { Ok "session_user is postgres (migration owner)" } else { Fail "unexpected session_user $($parts[1])" }

    $hsfRoutines = Get-Text $plainPassword "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'hsf\_%'"
    $hsfRoles = Get-Text $plainPassword "select count(*) from pg_roles where rolname in ('hsf_com_pilot_api','hsf_com_pilot_web')"
    $publicTables = Get-Text $plainPassword "select count(*) from information_schema.tables where table_schema='public'"
    $releaseTable = Get-Text $plainPassword "select (to_regclass('public.com_profile_releases') is not null)::text"
    $defaultAcl = Get-Text $plainPassword "select coalesce(string_agg(r.rolname || '|' || d.defaclobjtype::text || '|' || d.defaclacl::text, ' ; '), 'none') from pg_default_acl d join pg_roles r on r.oid = d.defaclrole"
    $clientDefaultAcl = Get-Text $plainPassword "select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a join pg_roles r on r.oid = a.grantee where r.rolname in ('anon','authenticated','service_role')"
    $ensureRls = Get-Text $plainPassword "select count(*) from pg_event_trigger where evtname = 'ensure_rls'"
    $ensureRlsFn = Get-Text $plainPassword "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'rls_auto_enable'"
    $publicRls = Get-Text $plainPassword "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p') and c.relrowsecurity"
    $memberships = Get-Text $plainPassword "select coalesce(string_agg(g.rolname, ','), 'none') from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member where u.rolname = 'postgres'"
    $extensions = Get-Text $plainPassword "select coalesce(string_agg(extname, ',' order by extname), 'none') from pg_extension"
    $clientSchema = Get-Text $plainPassword "select coalesce(string_agg(rolname || '=' || has_schema_privilege(oid,'public','USAGE')::text, ','), 'none') from pg_roles where rolname in ('anon','authenticated','service_role')"
    Write-Log "INFO public tables=$publicTables hsf_routines=$hsfRoutines hsf_roles=$hsfRoles release_table=$releaseTable public_rls=$publicRls"
    Write-Log "INFO default_acl=$defaultAcl"
    Write-Log "INFO client_default_acl_grants=$clientDefaultAcl"
    Write-Log "INFO ensure_rls_trigger=$ensureRls function=$ensureRlsFn"
    Write-Log "INFO postgres_role_memberships=$memberships"
    Write-Log "INFO extensions=$extensions"
    Write-Log "INFO client_schema_usage=$clientSchema"

    if ($Mode -eq 'Preflight') {
      if ([int]$publicTables -eq 0) { Ok 'public schema is empty, baseline apply is required' }
      else { Ok "public schema already holds $publicTables table(s); baseline is not required" }
      if ([int]$hsfRoles -eq 0) { Ok 'no HSF runtime roles exist yet' }
      else { Write-Log 'INFO HSF runtime roles already exist; re-provisioning is idempotent' }
      if ([int]$ensureRls -ge 1 -and [int]$ensureRlsFn -ge 1) {
        Ok 'platform ensure_rls event trigger and rls_auto_enable() are present'
      }
      else { Fail 'platform ensure_rls trigger or rls_auto_enable() is missing' }
      if ([int]$clientDefaultAcl -eq 0) {
        Ok 'no default ACL grants reach anon/authenticated/service_role'
      }
      else {
        Write-Log "WARN default ACL grants reach client roles ($clientDefaultAcl); review before provisioning"
      }
      if ($OrganizationId -and $UnitId -and $LocationId) { Ok 'scope identifiers supplied' }
      else { Write-Log 'INFO scope identifiers are not required for read-only preflight' }
      Write-Log 'SUMMARY preflight passed; nothing was written'
      exit 0
    }

    # ---- 3. Explicit owner confirmation before any write ------------------
    $phrase = ($Mode.ToUpperInvariant() + ' ' + $ProjectRef)
    $baselinePresent = Get-Text $plainPassword "select (to_regclass('public.users') is not null)::text"
    $baselineComplete = Get-Text $plainPassword @"
select (
  to_regclass('public.organizations') is not null and
  to_regclass('public.users') is not null and
  to_regclass('public.roles') is not null and
  to_regclass('public.permissions') is not null and
  to_regclass('public.user_roles') is not null and
  to_regclass('public.role_permissions') is not null and
  to_regclass('public.projects') is not null and
  to_regclass('public.locations') is not null and
  to_regclass('public.user_project_access') is not null and
  to_regclass('public.user_location_access') is not null and
  to_regclass('public.fiscal_years') is not null and
  to_regclass('public.financial_periods') is not null and
  to_regclass('public.audit_events') is not null and
  (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public'
      and t.typname in ('RecordStatus','UserStatus','FinancialPeriodStatus')) = 3
  and to_regclass('public.com_profile_releases') is null
)::text
"@
    $corePresent = Get-Text $plainPassword "select (to_regclass('public.com_profile_releases') is not null and to_regclass('hsf_auth_private.com_roster_control') is not null)::text"
    $correctionReady = Get-Text $plainPassword "select (to_regprocedure('hsf_auth_private.com_before_user_created(jsonb)') is not null and to_regclass('hsf_auth_private.com_roster_control') is not null)::text"

    if ($Mode -eq 'Apply') {
      if ($IncludeBaseline -and [int]$publicTables -ne 0) { throw 'refusing baseline apply: public schema is not empty' }
      if ($Stage -eq 'provision' -and $IncludeBaseline) { throw '-Stage provision cannot be combined with -IncludeBaseline' }
      if ($Stage -ne 'provision' -and -not $IncludeBaseline -and $baselinePresent -ne 'true') {
        throw 'baseline is not applied; pass -IncludeBaseline on the first core run'
      }
      if ($Stage -eq 'core' -and -not $IncludeBaseline -and $baselineComplete -ne 'true') {
        throw 'baseline is present but incomplete or pilot tables already exist; verify the catalog before applying 01-06'
      }
      if ($Stage -eq 'provision') {
        if ($baselinePresent -ne 'true' -or $corePresent -ne 'true') {
          throw 'pilot core scripts 01-06 are not applied; run Apply -Stage core first'
        }
        if (-not ($OrganizationId -and $UnitId -and $LocationId)) {
          throw 'OrganizationId, UnitId and LocationId are required for the provisioning stage'
        }
      }
    }
    if ($Mode -eq 'ApplyCorrection') {
      if ($IncludeBaseline) { throw '-IncludeBaseline is not valid for the enrollment correction' }
      if ($correctionReady -ne 'true') {
        throw 'pilot core and runtime provisioning must be applied before the enrollment correction'
      }
    }
    if ($Mode -eq 'SeedMasterData') {
      if ($corePresent -ne 'true') { throw 'pilot core scripts 01-06 are not applied; run Apply -Stage core first' }
      if (-not ($OrganizationId -and $UnitId -and $LocationId)) {
        throw 'OrganizationId, UnitId and LocationId are required'
      }
      if (-not ($OrgLegalName -and $OrgShortName -and $UnitCode -and $LocationCode -and $LocationName -and $LocationType)) {
        throw 'all approved master-data values are required for SeedMasterData'
      }
      $masterVariables = @(
        '-v', "hsf_org_legal_name=$OrgLegalName",
        '-v', "hsf_org_short_name=$OrgShortName",
        '-v', "hsf_unit_code=$UnitCode",
        '-v', "hsf_location_code=$LocationCode",
        '-v', "hsf_location_name=$LocationName",
        '-v', "hsf_location_type=$LocationType")
    }
    $typed = Read-Host -Prompt ("Type exactly '{0}' to continue" -f $phrase)
    if ($typed -ne $phrase) { throw 'confirmation phrase did not match; nothing was written' }
    Ok 'owner confirmation accepted'

    # ---- 4. Ordered execution ---------------------------------------------
    $selected = @($manifest.scripts | Where-Object {
      if ($Mode -eq 'Rollback') { $_.phase -eq 'rollback' }
      elseif ($Mode -eq 'SeedMasterData') { $_.phase -eq 'master' }
      elseif ($Mode -eq 'ApplyCorrection') { $_.phase -eq 'correction' }
      elseif ($Stage -eq 'core') {
        $_.phase -eq 'pre' -or
          ($_.phase -eq 'pilot' -and $_.file -ne '07-runtime-provisioning.sql') -or
          ($IncludeBaseline -and $_.phase -eq 'baseline')
      }
      else { $_.phase -eq 'pre' -or $_.file -eq '07-runtime-provisioning.sql' }
    })
    if ($selected.Count -eq 0) { throw 'no scripts selected for this mode' }

    foreach ($script in $selected) {
      $path = Join-Path $PackageDir $script.file
      Write-Log ("APPLY {0} {1}" -f $script.sha256.Substring(0, 16), $script.file)
      $started = Get-Date
      $exit = Invoke-Script $plainPassword $path ([bool]$script.singleTransaction)
      $elapsed = [int]((Get-Date) - $started).TotalMilliseconds
      if ($exit -eq 0) { Ok ("applied {0} ({1} ms)" -f $script.file, $elapsed) }
      else { Fail ("{0} exited {1} after {2} ms; ON_ERROR_STOP aborted" -f $script.file, $exit, $elapsed); throw "migration stopped at $($script.file)" }
    }

    $finalState = Get-Text $plainPassword "select coalesce((select state::text from com_profile_releases where environment='STAGING'), 'absent') || '|' || (select enabled::text from hsf_auth_private.com_roster_control where singleton)"
    Write-Log "FINAL release|enrollment=$finalState"
    if ($Mode -eq 'Apply' -and $Stage -eq 'core') {
      if ($finalState -eq 'absent|false') { Ok 'core scripts applied; release absent and enrollment closed' }
      else { Fail "unexpected post-core state $finalState" }
    }
    elseif ($Mode -eq 'Apply') {
      if ($finalState -eq 'DISABLED|false') { Ok 'release DISABLED and enrollment closed after migration' }
      else { Fail "unexpected post-migration state $finalState" }
    }
    if ($Mode -eq 'ApplyCorrection') {
      $marker = Get-Text $plainPassword "select (position('pre-creation-v2' in pg_get_functiondef(to_regprocedure('hsf_auth_private.com_before_user_created(jsonb)'))) > 0)::text"
      if ($marker -eq 'true') { Ok 'two-stage pre-creation hook installed' }
      else { Fail 'pre-creation hook marker is missing after correction' }
      if ($finalState -eq 'DISABLED|false') { Ok 'release DISABLED and enrollment closed after correction' }
      else { Fail "unexpected post-correction state $finalState" }
    }
    if ($Mode -eq 'SeedMasterData') {
      $scope = Get-Text $plainPassword "select count(*) from operational_unit_locations where organization_id='$OrganizationId' and unit_id='$UnitId' and location_id='$LocationId' and status='ACTIVE'"
      if ([int]$scope -eq 1) { Ok 'approved organization, unit and location are active and mapped' }
      else { Fail "approved unit/location mapping is not active ($scope)" }
    }
    Write-Log "SUMMARY $Mode finished with $failures failure(s)"
    if ($failures -gt 0) { exit 1 }
  }
  finally {
    if ($plainPassword) { Remove-Variable plainPassword -ErrorAction SilentlyContinue }
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }
}
catch {
  Write-Log ("STOP " + $_.Exception.Message)
  exit 2
}
