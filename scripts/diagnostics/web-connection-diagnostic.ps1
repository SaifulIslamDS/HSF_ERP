param([switch]$PrepareHostedVerification)

$ErrorActionPreference = 'Stop'
$secure = Read-Host -Prompt 'Enter password for hsf_com_pilot_web (input hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
$exitCode = 0
try {
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $env:HSF_DIAG_WEB_PASSWORD = $password
  if ($PrepareHostedVerification) {
    $env:HSF_DIAG_PREPARE_HMAC = '1'
  } else {
    Remove-Item Env:HSF_DIAG_PREPARE_HMAC -ErrorAction SilentlyContinue
  }
  & node (Join-Path $PSScriptRoot 'web-connection-diagnostic.mjs')
  $exitCode = $LASTEXITCODE
} finally {
  Remove-Item Env:HSF_DIAG_WEB_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:HSF_DIAG_PREPARE_HMAC -ErrorAction SilentlyContinue
  $password = $null
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

exit $exitCode
