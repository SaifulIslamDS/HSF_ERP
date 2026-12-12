<#
.SYNOPSIS
  Stop the owned HSF ERP local synthetic demonstration processes.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DemoDir = Join-Path $RepoRoot ".local-demo"
$DataDir = Join-Path $DemoDir "pgdata"
$PidFile = Join-Path $DemoDir "pids.json"
$MarkerFile = Join-Path $DemoDir "CLUSTER-MARKER"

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
    $marker = $pair[1]
    $entry = $state.$name
    if (Test-OwnedProcess $entry $marker) {
      Write-Host ("Stopping owned {0} process {1} ..." -f $name, $entry.pid)
      taskkill /PID $entry.pid /T /F | Out-Null
    } elseif ($null -ne $entry) {
      Write-Host ("Skipping {0} process {1}: it is not the owned demo process." -f $name, $entry.pid)
    }
  }
  Remove-Item $PidFile -Force
} else {
  Write-Host "No demo PID file found; no application processes to stop."
}

if ((Test-Path $DataDir) -and (Test-Path $MarkerFile)) {
  $pgCtl = if ($env:HSF_PG_BIN) { Join-Path $env:HSF_PG_BIN "pg_ctl.exe" } else { "D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin\pg_ctl.exe" }
  if (Test-Path $pgCtl) {
    & $pgCtl -D $DataDir status *> $null
    if ($LASTEXITCODE -eq 0) {
      Write-Host "Stopping the owned demonstration PostgreSQL cluster ..."
      & $pgCtl -D $DataDir -m fast -w -t 60 stop *> $null
    } else {
      Write-Host "Demonstration PostgreSQL cluster is already stopped."
    }
  }
} elseif (Test-Path $DataDir) {
  Write-Host "Refusing to stop an unidentified PostgreSQL data directory (missing marker): $DataDir"
}

Write-Host "LOCAL SYNTHETIC DEMO stopped."
