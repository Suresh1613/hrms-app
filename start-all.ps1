# Creative Genius Solutions HRMS - native Windows launcher (no containers)
# Opens 4 PowerShell windows: Employee API :8001, Admin API :8002, Employee UI :5173, Admin UI :5174
#   .\start-all.ps1            launch everything in production mode: built UIs behind a strict CSP, no auto-reload, no API docs
#   .\start-all.ps1 -Dev       development mode: Vite hot reload, uvicorn --reload, /docs on both APIs
#   .\start-all.ps1 -Install   (re)install Python venvs + npm packages first
#   .\start-all.ps1 -EmployeeUiPort 5175   when another app holds :5173 (the employee API is told to allow it)
param([switch]$Install, [switch]$Dev, [int]$EmployeeUiPort = 5173)
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot

# 1. PostgreSQL must be running
# prefer a running server when several versions are installed side by side
$svc = Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Sort-Object { $_.Status -ne 'Running' } | Select-Object -First 1
if (-not $svc) { Write-Error 'No PostgreSQL Windows service found. Install PostgreSQL 14+ first.'; exit 1 }
if ($svc.Status -ne 'Running') {
  Write-Host "Starting $($svc.Name)..." -ForegroundColor Yellow
  try { Start-Service $svc.Name -ErrorAction Stop } catch { Write-Error "Could not start $($svc.Name) (run as Administrator)."; exit 1 }
}
Write-Host "PostgreSQL: $($svc.Name) running" -ForegroundColor Green

# 2. Dependencies
foreach ($b in 'employee', 'admin') {
  $venv = "$root\$b\backend\.venv"
  if ($Install -or -not (Test-Path "$venv\Scripts\python.exe")) {
    Write-Host "Installing $b backend venv..." -ForegroundColor Cyan
    & python -m venv $venv
    & "$venv\Scripts\python.exe" -m pip install -q -r "$root\$b\backend\requirements.txt"
  }
  if ($Install -or -not (Test-Path "$root\$b\frontend\node_modules")) {
    Write-Host "Installing $b frontend packages..." -ForegroundColor Cyan
    Push-Location "$root\$b\frontend"; npm install --no-audit --no-fund; Pop-Location
  }
}

# 3. Ports must be free (another Vite/uvicorn project often holds 5173/5174)
$busy = @()
foreach ($port in 8001, 8002, $EmployeeUiPort, 5174) {
  $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)" -ErrorAction SilentlyContinue
    $busy += "  :$port is used by PID $($conn.OwningProcess) $($proc.Name) $($proc.CommandLine)"
  }
}
if ($busy) {
  Write-Warning "These HRMS ports are already in use:"
  $busy | ForEach-Object { Write-Host $_ -ForegroundColor Yellow }
  Write-Host 'Close those programs (or a previous HRMS run), or pick a free employee UI port: .\start-all.ps1 -EmployeeUiPort 5175' -ForegroundColor Yellow
  exit 1
}

# 4. Launch 4 native processes in dedicated windows
function Start-Window([string]$Title, [string]$Dir, [string]$Cmd) {
  $script = "`$Host.UI.RawUI.WindowTitle = '$Title'; Set-Location '$Dir'; $Cmd"
  Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $script | Out-Null
  Write-Host "  started $Title" -ForegroundColor DarkCyan
}
# Each API trusts only its own UI (CORS, WebSocket Origin, refresh-cookie CSRF check).
$uvicorn = '.\.venv\Scripts\python.exe -m uvicorn app.main:app --no-server-header'
if ($Dev) {
  $apiEnv = "`$env:ENABLE_DOCS = 'true'; "
  $uvicorn += ' --reload'
  $ui = { param($port) "npx vite --port $port --strictPort" }
} else {
  $apiEnv = ''
  $ui = { param($port) "npm run build; if (`$LASTEXITCODE -eq 0) { npx vite preview --port $port --strictPort }" }
}
Write-Host ($(if ($Dev) { 'Mode: development' } else { 'Mode: production (the UIs build first, ~30 s)' })) -ForegroundColor Cyan
Start-Window 'CGS Employee API :8001' "$root\employee\backend" "$apiEnv`$env:ALLOWED_ORIGINS = 'http://localhost:$EmployeeUiPort'; $uvicorn --port 8001"
Start-Window 'CGS Admin API :8002'    "$root\admin\backend"    "$apiEnv$uvicorn --port 8002"
Start-Window "CGS Employee UI :$EmployeeUiPort" "$root\employee\frontend" (& $ui $EmployeeUiPort)
Start-Window 'CGS Admin UI :5174'     "$root\admin\frontend"    (& $ui 5174)

# 5. Wait for health
foreach ($p in 8001, 8002) {
  $ok = $false
  for ($i = 0; $i -lt 120 -and -not $ok; $i++) {   # ~90 s: production mode builds both UIs at the same time
    Start-Sleep -Milliseconds 750
    try { $ok = (Invoke-RestMethod "http://127.0.0.1:$p/health" -TimeoutSec 5).status -eq 'ok' } catch { }   # 127.0.0.1: "localhost" tries IPv6 first (~2 s lost)
  }
  if ($ok) { Write-Host "API :$p healthy" -ForegroundColor Green } else { Write-Warning "API :$p not healthy yet - check its window" }
}
Write-Host ''
Write-Host "Employee Portal : http://localhost:$EmployeeUiPort" -ForegroundColor Green
Write-Host 'Admin Portal    : http://localhost:5174' -ForegroundColor Green
if ($Dev) { Write-Host 'API docs        : http://localhost:8001/docs  |  http://localhost:8002/docs' }
