<#
.SYNOPSIS
  Safely reset the synthetic demonstration data.

.DESCRIPTION
  Refuses to reset unless the dedicated cluster marker and the demo_meta marker
  identify this exact synthetic database. Stops only owned demo application
  processes, drops and recreates hsf_demo, then re-seeds synthetic fixtures.
#>
[CmdletBinding()]
param(
  [string]$PgBin = $(if ($env:HSF_PG_BIN) { $env:HSF_PG_BIN } else { "D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin" }),
  [int]$DbPort = 55432,
  [switch]$Start
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DemoDir = Join-Path $RepoRoot ".local-demo"
$DataDir = Join-Path $DemoDir "pgdata"
$EnvFile = Join-Path $DemoDir "demo.env"
$PidFile = Join-Path $DemoDir "pids.json"
$MarkerFile = Join-Path $DemoDir "CLUSTER-MARKER"

if (-not (Test-Path $MarkerFile)) {
  throw "Refusing to reset: demo cluster marker is missing. This does not look like the synthetic demo."
}
$markerText = Get-Content -Raw $MarkerFile
if ($markerText -notmatch "HSF ERP LOCAL SYNTHETIC DEMO CLUSTER" -or $markerText -notmatch "database=hsf_demo") {
  throw "Refusing to reset: cluster marker content is not the expected synthetic demo marker."
}
if (-not (Test-Path $EnvFile)) { throw "Refusing to reset: demo.env is missing." }

$secrets = @{}
foreach ($line in Get-Content $EnvFile) {
  $index = $line.IndexOf("=")
  if ($index -gt 0) { $secrets[$line.Substring(0, $index)] = $line.Substring($index + 1) }
}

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

function Test-OwnedProcess {
  param($Entry, [string]$Marker)
  if ($null -eq $Entry -or $null -eq $Entry.pid) { return $false }
  $process = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $Entry.pid) -ErrorAction SilentlyContinue
  if ($null -eq $process -or $null -eq $process.CommandLine) { return $false }
  return $process.CommandLine.Contains($Marker)
}

if (Test-Path $PidFile) {
  $state = Get-Content -Raw $PidFile | ConvertFrom-Json
  foreach ($pair in @(@("api", "run-api.cmd"), @("web", "run-web.cmd"))) {
    $name = $pair[0]
    $entry = $state.$name
    if (Test-OwnedProcess $entry $pair[1]) {
      Write-Host ("Stopping owned {0} process {1} ..." -f $name, $entry.pid)
      taskkill /PID $entry.pid /T /F | Out-Null
    }
  }
  Remove-Item $PidFile -Force
}

$pgCtl = Join-Path $PgBin "pg_ctl.exe"
$postgres = Join-Path $PgBin "postgres.exe"
$pgIsReady = Join-Path $PgBin "pg_isready.exe"
foreach ($exe in @($pgCtl, $postgres, $pgIsReady)) {
  if (-not (Test-Path $exe)) { throw "PostgreSQL binary not found: $exe" }
}
& $pgCtl -D $DataDir status *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Starting the owned demonstration PostgreSQL cluster for reset ..."
  if (Test-Path (Join-Path $DemoDir "postgres.log")) { Remove-Item (Join-Path $DemoDir "postgres.log") -Force -ErrorAction SilentlyContinue }
  Start-Process -FilePath $postgres -ArgumentList @("-D", $DataDir) -RedirectStandardOutput (Join-Path $DemoDir "postgres.log") -RedirectStandardError (Join-Path $DemoDir "postgres.err.log") -WindowStyle Hidden | Out-Null
  $ready = $false
  for ($i = 0; $i -lt 60; $i++) {
    & $pgIsReady -h 127.0.0.1 -p $DbPort -q *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw "Could not start the demonstration cluster for reset." }
}

Write-Host "Verifying the demo database marker and resetting synthetic data ..."
node (Join-Path $RepoRoot "scripts\demo\provision-demo.mjs") --reset
if ($LASTEXITCODE -ne 0) { throw "Reset failed: the guarded provisioning step refused or errored." }

Write-Host "Synthetic demonstration data reset complete."

if ($Start) {
  & (Join-Path $PSScriptRoot "start-demo.ps1") -PgBin $PgBin -DbPort $DbPort
}
