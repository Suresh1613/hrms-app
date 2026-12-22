# One-time helper: reset the local PostgreSQL 'postgres' password and bootstrap the HRMS database.
# Run in an *Administrator* PowerShell:   powershell -ExecutionPolicy Bypass -File .\reset-postgres-password.ps1
# What it does (original auth is always restored, even on error):
#   1. backs up pg_hba.conf  2. switches localhost auth to 'trust'  3. restarts PostgreSQL
#   4. sets the new postgres password you type  5. runs admin\database\init_db.sql (roles + cgs_hrms)
#   6. restores the original pg_hba.conf and restarts PostgreSQL
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Error 'Run this script from an Administrator PowerShell window.'; exit 1 }

# One server only: the running one (else the newest version), with psql.exe and pg_hba.conf taken from that service's own
# command line ("...\bin\pg_ctl.exe" runservice -N ... -D "<data dir>"), so side-by-side versions never get mixed up.
$svc = Get-Service -Name 'postgresql*' |
  Sort-Object { $_.Status -eq 'Running' }, { ($_.Name -replace '^.*-', '') -as [double] } -Descending | Select-Object -First 1
if (-not $svc) { Write-Error 'No PostgreSQL Windows service found.'; exit 1 }
$cmd = (Get-CimInstance Win32_Service -Filter "Name='$($svc.Name)'").PathName
$psql = Join-Path (Split-Path ([regex]::Match($cmd, '^"?([^"]*pg_ctl\.exe)').Groups[1].Value)) 'psql.exe'
$m = [regex]::Match($cmd, '-D\s+(?:"([^"]+)"|(\S+))')
$hba = Join-Path ($m.Groups[1].Value + $m.Groups[2].Value) 'pg_hba.conf'
Write-Host "PostgreSQL service $($svc.Name): $hba" -ForegroundColor DarkCyan
if (-not (Test-Path $hba)) { Write-Error "pg_hba.conf not found at $hba"; exit 1 }

$pw1 = Read-Host 'New password for postgres' -AsSecureString
$pw2 = Read-Host 'Repeat new password' -AsSecureString
function Unprotect([Security.SecureString]$s) {
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
$plain = Unprotect $pw1
if ($plain -ne (Unprotect $pw2) -or $plain.Length -lt 8) { Write-Error 'Passwords differ or are shorter than 8 characters.'; exit 1 }

$backup = "$hba.cgs-backup"
Copy-Item $hba $backup -Force
try {
  Write-Host 'Temporarily trusting localhost connections...' -ForegroundColor Yellow
  (Get-Content $backup) -replace '^(\s*(local|host)\s+all\s+all\s+(127\.0\.0\.1/32|::1/128)?\s*)scram-sha-256', '${1}trust' |
    Set-Content $hba -Encoding ascii
  Restart-Service $svc.Name -Force
  Start-Sleep -Seconds 3

  $esc = $plain.Replace("'", "''")
  "ALTER USER postgres WITH PASSWORD '$esc';" | & $psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 -q
  if ($LASTEXITCODE -ne 0) { throw 'Could not set the postgres password' }
  Write-Host 'postgres password updated.' -ForegroundColor Green

  # HRMS role passwords come from admin\backend\.env and go to psql on stdin (never on the command line)
  $envText = [IO.File]::ReadAllText("$root\admin\backend\.env")
  $appPass = [regex]::Match($envText, '(?m)^DATABASE_URL=postgresql\+asyncpg://cgs_app:([^@\s]+)@').Groups[1].Value
  $roPass  = [regex]::Match($envText, '(?m)^READONLY_DATABASE_URL=postgresql\+asyncpg://cgs_readonly:([^@\s]+)@').Groups[1].Value
  if (-not $appPass -or -not $roPass) { throw 'DATABASE_URL / READONLY_DATABASE_URL passwords missing in admin\backend\.env' }
  $initSql = ("$root\admin\database\init_db.sql" -replace '\\', '/')
  "\set app_pass '$appPass'`n\set ro_pass '$roPass'`n\i '$initSql'" | & $psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 -q
  if ($LASTEXITCODE -ne 0) { throw 'init_db.sql failed' }
  Write-Host 'HRMS roles + cgs_hrms database created.' -ForegroundColor Green
}
finally {
  Write-Host 'Restoring original pg_hba.conf (scram-sha-256)...' -ForegroundColor Yellow
  Copy-Item $backup $hba -Force
  Remove-Item $backup -Force
  Restart-Service $svc.Name -Force
  $plain = $null
}
Write-Host 'Done. Next: .\setup-db.ps1  (migrations, RLS, 1,000-employee seed)' -ForegroundColor Cyan
