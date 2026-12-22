# Creative Genius Solutions HRMS - native Windows PostgreSQL setup
#   .\setup-db.ps1                 full setup: bootstrap (once) + migrations + views + RLS + 1,000-employee seed
#   .\setup-db.ps1 -BootstrapOnly  only create roles + database (asks for the postgres password)
#   .\setup-db.ps1 -SkipSeed       schema/views/RLS only
param([switch]$BootstrapOnly, [switch]$SkipSeed)
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot

$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) {
  # newest install first, by version number (a text sort puts '9.6' above '17')
  $psql = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
    Sort-Object { $_.Directory.Parent.Name -as [double] } -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $psql) { Write-Error 'psql.exe not found. Install PostgreSQL 14+ or add its bin folder to PATH.'; exit 1 }

# Role passwords live only in admin\backend\.env (DATABASE_URL / READONLY_DATABASE_URL), never in this script.
$envText = [IO.File]::ReadAllText("$root\admin\backend\.env")
$appPass = [regex]::Match($envText, '(?m)^DATABASE_URL=postgresql\+asyncpg://cgs_app:([^@\s]+)@').Groups[1].Value
$roPass  = [regex]::Match($envText, '(?m)^READONLY_DATABASE_URL=postgresql\+asyncpg://cgs_readonly:([^@\s]+)@').Groups[1].Value
if (-not $appPass -or -not $roPass -or $appPass.StartsWith('<') -or $roPass.StartsWith('<')) {
  Write-Error 'Put the cgs_app and cgs_readonly passwords into admin\backend\.env (DATABASE_URL / READONLY_DATABASE_URL) first.'; exit 1
}
$empText = [IO.File]::ReadAllText("$root\employee\backend\.env")
if (-not $empText.Contains("cgs_app:$appPass@") -or -not $empText.Contains("cgs_readonly:$roPass@")) {
  Write-Error 'employee\backend\.env and admin\backend\.env must use the same database passwords.'; exit 1
}

function Invoke-SqlFile([string]$User, [string]$Pass, [string]$Db, [string]$File) {
  Write-Host "  -> $File" -ForegroundColor DarkCyan
  $env:PGPASSWORD = $Pass
  $env:PGOPTIONS = "-c client_min_messages=warning"
  & $psql -h localhost -U $User -d $Db -v ON_ERROR_STOP=1 -q -f $File
  $code = $LASTEXITCODE
  $env:PGPASSWORD = $null
  if ($code -ne 0) { Write-Error "psql failed on $File"; exit 1 }
}

Write-Host '[1/6] Bootstrap roles + database' -ForegroundColor Cyan
$env:PGPASSWORD = $appPass
& $psql -h localhost -U cgs_app -d cgs_hrms -tAc 'select 1' 2>$null | Out-Null
$ready = ($LASTEXITCODE -eq 0)
$env:PGPASSWORD = $null
if ($ready) {
  Write-Host '  cgs_hrms + cgs_app already exist - skipping superuser step.'
} else {
  $sec = Read-Host 'PostgreSQL superuser (postgres) password' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Write-Host "  -> $root\admin\database\init_db.sql" -ForegroundColor DarkCyan
  $env:PGPASSWORD = $plain
  $initSql = ("$root\admin\database\init_db.sql" -replace '\\', '/')
  "\set app_pass '$appPass'`n\set ro_pass '$roPass'`n\i '$initSql'" | & $psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 -q
  $code = $LASTEXITCODE
  $env:PGPASSWORD = $null
  if ($code -ne 0) { Write-Error 'psql failed on init_db.sql'; exit 1 }
  $plain = $null
}
if ($BootstrapOnly) { Write-Host 'Bootstrap complete.' -ForegroundColor Green; exit 0 }

$py = "$root\admin\backend\.venv\Scripts\python.exe"
if (-not (Test-Path $py)) {
  Write-Host '  creating admin backend venv...'
  & python -m venv "$root\admin\backend\.venv"
  & $py -m pip install -q -r "$root\admin\backend\requirements.txt"
}

Write-Host '[2/6] Alembic migrations (core schema)' -ForegroundColor Cyan
Push-Location "$root\admin\database"
& $py -m alembic upgrade head
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { Write-Error 'alembic upgrade failed'; exit 1 }

Write-Host '[3/6] Admin analytics views' -ForegroundColor Cyan
Invoke-SqlFile 'cgs_app' $appPass 'cgs_hrms' "$root\admin\database\admin_views.sql"

Write-Host '[4/6] Employee RLS policies, views, indexes' -ForegroundColor Cyan
$env:PGPASSWORD = $appPass
$pgver = [int](& $psql -h localhost -U cgs_app -d cgs_hrms -tAc 'show server_version_num')
$env:PGPASSWORD = $null
foreach ($f in 'rls_policies.sql', 'employee_views.sql', 'indexes.sql') {
  $file = "$root\employee\database\$f"
  if ($f -eq 'employee_views.sql' -and $pgver -lt 150000) {
    # PostgreSQL 14 has no security_invoker views. The API always connects as cgs_app (the table owner, FORCE RLS),
    # so owner-evaluated policies filter by the same session app.* context.
    $file = Join-Path $env:TEMP 'cgs_employee_views_pg14.sql'
    [IO.File]::WriteAllText($file, ([IO.File]::ReadAllText("$root\employee\database\$f") -replace '\s*WITH \(security_invoker = true\)', ''))
  }
  Invoke-SqlFile 'cgs_app' $appPass 'cgs_hrms' $file
}

if (-not $SkipSeed) {
  Write-Host '[5/6] Seeding 1,000 employees (deterministic)' -ForegroundColor Cyan
  & $py "$root\admin\database\seed_1000_employees.py"
  if ($LASTEXITCODE -ne 0) { Write-Error 'seed failed'; exit 1 }
}

# admin_views.sql recreates the materialized view without RLS context (0 rows); refill it as the trusted SYSTEM context.
Write-Host '[6/6] Refreshing mv_attrition_features' -ForegroundColor Cyan
$env:PGPASSWORD = $appPass
& $psql -h localhost -U cgs_app -d cgs_hrms -v ON_ERROR_STOP=1 -q -c "SET app.current_user_role = 'SYSTEM'" -c 'REFRESH MATERIALIZED VIEW mv_attrition_features'
$code = $LASTEXITCODE
$env:PGPASSWORD = $null
if ($code -ne 0) { Write-Error 'materialized view refresh failed'; exit 1 }
Write-Host 'Database ready: cgs_hrms' -ForegroundColor Green
