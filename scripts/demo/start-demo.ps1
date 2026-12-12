<#
.SYNOPSIS
  Start the loopback-only HSF ERP local synthetic finance demonstration.

.DESCRIPTION
  Creates or reuses a dedicated PostgreSQL 17.12 cluster under .local-demo,
  provisions the synthetic finance database from the accepted baseline and
  reviewed SQL deltas, builds the isolated demo API, and starts the Next.js
  management UI and the demo API on loopback only.

  Every component is synthetic. Nothing here is a production composition.
#>
[CmdletBinding()]
param(
  [string]$PgBin = $(if ($env:HSF_PG_BIN) { $env:HSF_PG_BIN } else { "D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin" }),
  [int]$DbPort = 55432,
  [int]$ApiPort = 4600,
  [int]$WebPort = 3000,
  [switch]$SkipBuild,
  [switch]$Fresh
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DemoDir = Join-Path $RepoRoot ".local-demo"
$DataDir = Join-Path $DemoDir "pgdata"
$EnvFile = Join-Path $DemoDir "demo.env"
$PidFile = Join-Path $DemoDir "pids.json"
$MarkerFile = Join-Path $DemoDir "CLUSTER-MARKER"
$PgLog = Join-Path $DemoDir "postgres.log"
$PgErr = Join-Path $DemoDir "postgres.err.log"
$ApiLog = Join-Path $DemoDir "api.log"
$ApiErr = Join-Path $DemoDir "api.err.log"
$WebLog = Join-Path $DemoDir "web.log"
$WebErr = Join-Path $DemoDir "web.err.log"
$RunApi = Join-Path $DemoDir "run-api.cmd"
$RunWeb = Join-Path $DemoDir "run-web.cmd"

function New-Secret {
  param([int]$Bytes = 32)
  $buffer = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($buffer)
  $rng.Dispose()
  return ([Convert]::ToBase64String($buffer) -replace '[^A-Za-z0-9]', 'x')
}

function Read-Secrets {
  $values = @{}
  foreach ($line in Get-Content $EnvFile) {
    $index = $line.IndexOf("=")
    if ($index -gt 0) { $values[$line.Substring(0, $index)] = $line.Substring($index + 1) }
  }
  foreach ($name in @("HSF_DEMO_OWNER_PASSWORD", "HSF_DEMO_API_PASSWORD", "HSF_DEMO_WEB_PASSWORD", "HSF_DEMO_BRIDGE_SECRET")) {
    if (-not $values.ContainsKey($name) -or $values[$name].Length -lt 32) {
      throw "Demo secret $name is missing or too short in $EnvFile. Run reset-demo.ps1 after removing .local-demo only if you intend to reset."
    }
  }
  return $values
}

function Test-PortInUse {
  param([int]$Port)
  try {
    $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop
    return [bool]$connection
  } catch {
    $found = netstat -ano | Select-String -Pattern ("TCP\s+\S+:" + $Port + "\s+\S+\s+LISTENING")
    return [bool]$found
  }
}

function Test-OwnedProcess {
  param($Entry, [string]$Marker)
  if ($null -eq $Entry -or $null -eq $Entry.pid) { return $false }
  $process = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $Entry.pid) -ErrorAction SilentlyContinue
  if ($null -eq $process) { return $false }
  if ($null -eq $process.CommandLine) { return $false }
  return $process.CommandLine.Contains($Marker)
}

function Stop-OwnedProcess {
  param($Entry, [string]$Marker, [string]$Name)
  if (Test-OwnedProcess $Entry $Marker) {
    Write-Host ("Stopping owned {0} process {1} ..." -f $Name, $Entry.pid)
    taskkill /PID $Entry.pid /T /F | Out-Null
  } elseif ($null -ne $Entry) {
    Write-Host ("Skipping {0} process {1}: command line does not match the demo marker." -f $Name, $Entry.pid)
  }
}

function Wait-Http {
  param([string]$Url, [hashtable]$Headers, [int]$Seconds, [string]$Name)
  for ($i = 0; $i -lt $Seconds; $i++) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -Headers $Headers -TimeoutSec 3
      if ($response.StatusCode -eq 200) { return $true }
    } catch {
      # still starting
    }
    Start-Sleep -Seconds 1
  }
  Write-Host ("{0} did not become healthy within {1}s." -f $Name, $Seconds)
  return $false
}

function Write-TextFile {
  param([string]$Path, [string]$Text)
  Set-Content -Path $Path -Value $Text -Encoding ascii -NoNewline
}

New-Item -ItemType Directory -Force -Path $DemoDir | Out-Null
if (-not (Test-Path $EnvFile)) {
  $lines = @(
    ("HSF_DEMO_OWNER_PASSWORD=" + (New-Secret 32)),
    ("HSF_DEMO_API_PASSWORD=" + (New-Secret 32)),
    ("HSF_DEMO_WEB_PASSWORD=" + (New-Secret 32)),
    ("HSF_DEMO_BRIDGE_SECRET=" + (New-Secret 48))
  )
  Set-Content -Path $EnvFile -Value $lines -Encoding ascii
  Write-Host "Generated local synthetic demo secrets in $EnvFile (gitignored)."
}
$secrets = Read-Secrets

$postgres = Join-Path $PgBin "postgres.exe"
$initdb = Join-Path $PgBin "initdb.exe"
$pgCtl = Join-Path $PgBin "pg_ctl.exe"
$pgIsReady = Join-Path $PgBin "pg_isready.exe"
foreach ($exe in @($postgres, $initdb, $pgCtl, $pgIsReady)) {
  if (-not (Test-Path $exe)) { throw "Verified PostgreSQL binary not found: $exe" }
}
$version = (& $postgres --version | Out-String)
if ($version -notmatch "17\.12") { throw "Expected PostgreSQL 17.12, found: $version" }

$env:HSF_PG_BIN = $PgBin
$env:HSF_DEMO_DIR = $DemoDir
$env:HSF_DEMO_DB_HOST = "127.0.0.1"
$env:HSF_DEMO_DB_PORT = "$DbPort"
$env:HSF_DEMO_DB_NAME = "hsf_demo"
$env:HSF_DEMO_OWNER = "hsf_demo_owner"
$env:HSF_DEMO_API_USER = "hsf_demo_api"
$env:HSF_DEMO_WEB_USER = "hsf_demo_web"
$env:HSF_DEMO_OWNER_PASSWORD = $secrets["HSF_DEMO_OWNER_PASSWORD"]
$env:HSF_DEMO_API_PASSWORD = $secrets["HSF_DEMO_API_PASSWORD"]
$env:HSF_DEMO_WEB_PASSWORD = $secrets["HSF_DEMO_WEB_PASSWORD"]
$env:HSF_DEMO_BRIDGE_SECRET = $secrets["HSF_DEMO_BRIDGE_SECRET"]

$existing = $null
if (Test-Path $PidFile) {
  try { $existing = Get-Content -Raw $PidFile | ConvertFrom-Json } catch { $existing = $null }
}
if ($null -ne $existing -and $existing.api) { Stop-OwnedProcess $existing.api "run-api.cmd" "API" }
if ($null -ne $existing -and $existing.web) { Stop-OwnedProcess $existing.web "run-web.cmd" "web" }
if (Test-Path $PidFile) { Remove-Item $PidFile -Force }

if (-not $SkipBuild) {
  Write-Host "Building the isolated demo API and shared packages ..."
  $env:DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder"
  cmd /c "pnpm --filter @hsf/database build"
  if ($LASTEXITCODE -ne 0) { throw "Build failed: @hsf/database" }
  cmd /c "pnpm --filter @hsf/auth build"
  if ($LASTEXITCODE -ne 0) { throw "Build failed: @hsf/auth" }
  cmd /c "pnpm --filter @hsf/api build:demo"
  if ($LASTEXITCODE -ne 0) { throw "Build failed: @hsf/api" }
}

if (-not (Test-Path (Join-Path $DataDir "PG_VERSION"))) {
  if ((Test-Path $DataDir) -and ((Get-ChildItem $DataDir -Force | Measure-Object).Count -gt 0)) {
    throw "Refusing to initialize over a non-empty directory that is not a PostgreSQL cluster: $DataDir"
  }
  Write-Host "Initializing the dedicated loopback demo cluster ..."
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $pwFile = Join-Path $DemoDir "initdb.pw"
  Write-TextFile $pwFile ($env:HSF_DEMO_OWNER_PASSWORD + "`r`n")
  & $initdb -D $DataDir --username=$env:HSF_DEMO_OWNER --pwfile=$pwFile --auth=scram-sha-256 --encoding=UTF8 --locale=C --no-instructions *> $null
  if ($LASTEXITCODE -ne 0) { throw "initdb failed" }
  Remove-Item $pwFile -Force
  Write-TextFile $MarkerFile ("HSF ERP LOCAL SYNTHETIC DEMO CLUSTER`r`nenvironment=isolated-test`r`ndatabase=hsf_demo`r`n")
  Write-Host "Created demo cluster marker $MarkerFile"
} elseif (-not (Test-Path $MarkerFile)) {
  throw "Refusing to use an unidentified PostgreSQL data directory: $DataDir"
}

Write-TextFile (Join-Path $DataDir "pg_hba.conf") "host all all 127.0.0.1/32 scram-sha-256`r`n"
Write-TextFile (Join-Path $DataDir "postgresql.conf") ("listen_addresses='127.0.0.1'`r`nport=" + $DbPort + "`r`ncluster_name='hsf_erp_demo'`r`ntimezone='Asia/Dhaka'`r`nssl=off`r`nlogging_collector=off`r`nlog_statement='none'`r`n")

& $pgCtl -D $DataDir status *> $null
$dbRunning = ($LASTEXITCODE -eq 0)
if (-not $dbRunning) {
  if (Test-PortInUse $DbPort) { throw "Port $DbPort is already in use by another process. Refusing to start." }
  Write-Host "Starting PostgreSQL on 127.0.0.1:$DbPort ..."
  Start-Process -FilePath $postgres -ArgumentList @("-D", $DataDir) -RedirectStandardOutput $PgLog -RedirectStandardError $PgErr -WindowStyle Hidden | Out-Null
  $ready = $false
  for ($i = 0; $i -lt 60; $i++) {
    & $pgIsReady -h 127.0.0.1 -p $DbPort -q *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw "PostgreSQL did not become ready. See $PgErr" }
}

Write-Host "Provisioning or verifying the synthetic demonstration database ..."
node (Join-Path $RepoRoot "scripts\demo\provision-demo.mjs")
if ($LASTEXITCODE -ne 0) {
  & $pgCtl -D $DataDir -m fast stop *> $null
  throw "Demo database provisioning failed."
}

if (Test-PortInUse $ApiPort) { throw "API port $ApiPort is already in use. Refusing to start." }
if (Test-PortInUse $WebPort) { throw "Web port $WebPort is already in use. Refusing to start." }

$node = (Get-Command node).Source
$next = Join-Path $RepoRoot "apps\web\node_modules\next\dist\bin\next"
if (-not (Test-Path $next)) { throw "Next.js CLI not found: $next" }
$demoNextCache = Join-Path $RepoRoot "apps\web\.next-demo"
if ($Fresh -and (Test-Path $demoNextCache)) {
  Write-Host "Clearing the demo Next.js cache for a fresh route manifest ..."
  Remove-Item $demoNextCache -Recurse -Force
}
$apiScript = Join-Path $RepoRoot "apps\api\dist\demo\main.js"
if (-not (Test-Path $apiScript)) { throw "Demo API build not found: $apiScript" }

$apiCmd = @(
  "@echo off",
  'set "NODE_ENV=test"',
  'set "HSF_DEMO_MODE=local-synthetic"',
  ('set "HSF_DEMO_API_PORT=' + $ApiPort + '"'),
  ('set "HSF_DEMO_DB_HOST=127.0.0.1"'),
  ('set "HSF_DEMO_DB_PORT=' + $DbPort + '"'),
  ('set "HSF_DEMO_DB_NAME=hsf_demo"'),
  ('set "HSF_DEMO_OWNER=hsf_demo_owner"'),
  ('set "HSF_DEMO_API_USER=hsf_demo_api"'),
  ('set "HSF_DEMO_WEB_USER=hsf_demo_web"'),
  ('set "HSF_DEMO_API_PASSWORD=' + $env:HSF_DEMO_API_PASSWORD + '"'),
  ('set "HSF_DEMO_WEB_PASSWORD=' + $env:HSF_DEMO_WEB_PASSWORD + '"'),
  ('set "HSF_DEMO_BRIDGE_SECRET=' + $env:HSF_DEMO_BRIDGE_SECRET + '"'),
  ('cd /d "' + $RepoRoot + '"'),
  ('"' + $node + '" "' + $apiScript + '" 1>>"' + $ApiLog + '" 2>>"' + $ApiErr + '"')
) -join "`r`n"
Write-TextFile $RunApi $apiCmd

$webCmd = @(
  "@echo off",
  'set "NODE_ENV=development"',
  'set "HSF_DEMO_MODE=local-synthetic"',
  ('set "HSF_DEMO_API_URL=http://127.0.0.1:' + $ApiPort + '"'),
  ('set "HSF_DEMO_BRIDGE_SECRET=' + $env:HSF_DEMO_BRIDGE_SECRET + '"'),
  'set "HSF_ERP_ACCESS_GATE_ENABLED=0"',
  ('cd /d "' + (Join-Path $RepoRoot "apps\web") + '"'),
  ('"' + $node + '" "' + $next + '" dev --hostname 127.0.0.1 --port ' + $WebPort + ' 1>>"' + $WebLog + '" 2>>"' + $WebErr + '"')
) -join "`r`n"
Write-TextFile $RunWeb $webCmd

Set-Content -Path $ApiLog -Value "" -Encoding ascii
Set-Content -Path $ApiErr -Value "" -Encoding ascii
Set-Content -Path $WebLog -Value "" -Encoding ascii
Set-Content -Path $WebErr -Value "" -Encoding ascii

Write-Host "Starting the isolated demo API ..."
$apiProcess = Start-Process -FilePath "cmd.exe" -ArgumentList @("/c", $RunApi) -PassThru -WindowStyle Hidden
Write-Host "Starting the management UI (first compile can take a while) ..."
$webProcess = Start-Process -FilePath "cmd.exe" -ArgumentList @("/c", $RunWeb) -PassThru -WindowStyle Hidden

$apiHealthy = Wait-Http ("http://127.0.0.1:" + $ApiPort + "/api/v1/demo/health") @{ "x-demo-bridge" = $env:HSF_DEMO_BRIDGE_SECRET } 90 "Demo API"
$webHealthy = Wait-Http ("http://127.0.0.1:" + $WebPort + "/api/health") @{} 180 "Management UI"

$state = @{
  api = @{ pid = $apiProcess.Id; startedAt = (Get-Date).ToString("o"); marker = "run-api.cmd" }
  web = @{ pid = $webProcess.Id; startedAt = (Get-Date).ToString("o"); marker = "run-web.cmd" }
  database = @{ dataDir = $DataDir; port = $DbPort; name = "hsf_demo" }
}
$state | ConvertTo-Json -Depth 5 | Set-Content -Path $PidFile -Encoding ascii

if (-not $apiHealthy -or -not $webHealthy) {
  Write-Host "--- api.err.log ---"
  if (Test-Path $ApiErr) { Get-Content $ApiErr -Tail 40 }
  Write-Host "--- web.err.log ---"
  if (Test-Path $WebErr) { Get-Content $WebErr -Tail 40 }
  throw "The demonstration did not become healthy. Run stop-demo.ps1 before retrying."
}

Write-Host ""
Write-Host "LOCAL SYNTHETIC DEMO is running."
Write-Host ("  Management UI : http://127.0.0.1:" + $WebPort + "/finance/workbench")
Write-Host ("  Demo API      : http://127.0.0.1:" + $ApiPort + "/api/v1")
Write-Host ("  PostgreSQL    : 127.0.0.1:" + $DbPort + " / hsf_demo")
Write-Host ("  Owned PIDs    : api " + $apiProcess.Id + ", web " + $webProcess.Id)
Write-Host ("  Stop          : powershell -ExecutionPolicy Bypass -File scripts\demo\stop-demo.ps1")
Write-Host ("  Reset         : powershell -ExecutionPolicy Bypass -File scripts\demo\reset-demo.ps1")
Write-Host "All data is synthetic. Do not use this composition for real organizational records."
