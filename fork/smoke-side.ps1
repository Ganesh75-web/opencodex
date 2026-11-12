# T0 side-by-side smoke: run the fork proxy from source in a sandboxed home,
# prove /healthz answers with the fork version, then stop only the process
# this script started. Windows PowerShell 5.1, ASCII only.
#
# Never touches the real ~/.opencodex, ~/.codex or ~/.claude: everything is
# redirected into a sandbox under %TEMP%\ocx-fork-side.
# Production ports 10100/10120 are never bound or stopped by this script.
$ErrorActionPreference = "Stop"

$Port = 10130
# Resolve bun from PATH; never hardcode a user home path (privacy:scan).
$Bun = (Get-Command bun.exe -ErrorAction SilentlyContinue).Source
$Repo = Split-Path -Parent $PSScriptRoot   # fork/ -> repo root
$Version = (Get-Content (Join-Path $Repo "package.json") -Raw | ConvertFrom-Json).version
$Sandbox = Join-Path $env:TEMP "ocx-fork-side"
$Home2 = Join-Path $Sandbox "home"
$OpenCodexHome = Join-Path $Home2 ".opencodex"
$CodexHome = Join-Path $Home2 ".codex"
$ClaudeDir = Join-Path $Home2 ".claude"

function Fail([string]$Message) {
  Write-Host "FAIL: $Message"
  exit 1
}

# Fresh sandbox each run.
if (Test-Path $Sandbox) { Remove-Item -Recurse -Force $Sandbox }
New-Item -ItemType Directory -Force -Path $OpenCodexHome | Out-Null
New-Item -ItemType Directory -Force -Path $CodexHome | Out-Null
New-Item -ItemType Directory -Force -Path $ClaudeDir | Out-Null

# Minimal config: top-level `port` is the real config key (src/config/schema/config-schema.ts).
# No providers, no auth material: nothing to leak, nothing to touch production.
@{ port = $Port } | ConvertTo-Json | Set-Content -Encoding ASCII (Join-Path $OpenCodexHome "config.json")

if (-not (Test-Path $Bun)) { Fail "bun not found at $Bun" }

# Isolated environment: redirected homes so no real credential/config is read.
$Env:OPENCODEX_HOME = $OpenCodexHome
$Env:USERPROFILE = $Home2
$Env:HOME = $Home2
$Env:CODEX_HOME = $CodexHome
$Env:CLAUDE_CONFIG_DIR = $ClaudeDir
$Env:OCX_SERVICE = "1"              # suppress prompts; we are not an interactive user
$Env:OCX_TELEMETRY = "0"            # no telemetry from a smoke run
# Clear any inherited data-plane tokens so the fork never speaks for production.
Remove-Item Env:OPENCODEX_API_AUTH_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:OPENCODEX_ADMIN_AUTH_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:OCX_API_TOKEN_FILE -ErrorAction SilentlyContinue

Write-Host "Starting fork proxy from source on port $Port (expect version $Version)..."
$Proc = Start-Process -FilePath $Bun `
  -ArgumentList "run", "$Repo/src/cli/index.ts", "start", "--port", "$Port" `
  -WorkingDirectory $Repo `
  -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $Sandbox "stdout.log") `
  -RedirectStandardError (Join-Path $Sandbox "stderr.log")
Write-Host "Fork proxy PID: $($Proc.Id)"

$Healthy = $false
$Deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $Deadline) {
  if ($Proc.HasExited) { Fail "proxy exited early with code $($Proc.ExitCode)" }
  Start-Sleep -Milliseconds 500
  try {
    $Resp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/healthz" -TimeoutSec 2
    if ($Resp.status -eq "ok" -and $Resp.service -eq "opencodex") {
      $Healthy = $true
      break
    }
  } catch { }
}
if (-not $Healthy) {
  Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
  Fail "healthz did not answer on port $Port within 45s"
}

Write-Host ("healthz: status={0} service={1} version={2} pid={3} port={4}" -f `
  $Resp.status, $Resp.service, $Resp.version, $Resp.pid, $Resp.port)
if ($Resp.version -ne $Version) {
  Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
  Fail "version mismatch: healthz reported $($Resp.version), package.json says $Version"
}
if ([int]$Resp.pid -ne $Proc.Id) {
  Write-Host "NOTE: healthz pid $($Resp.pid) differs from started PID $($Proc.Id) (launcher/child)."
}

# Stop only the tree this script started: kill the root PID and any live descendants.
function Stop-Tree([int]$RootPid) {
  $Children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $RootPid" -ErrorAction SilentlyContinue
  foreach ($Child in $Children) { Stop-Tree ([int]$Child.ProcessId) }
  try { Stop-Process -Id $RootPid -Force -ErrorAction Stop } catch { }
}
Stop-Tree $Proc.Id
Wait-Process -Id $Proc.Id -Timeout 10 -ErrorAction SilentlyContinue

Write-Host "PASS: fork proxy served /healthz with version $Version on port $Port and was stopped cleanly."
exit 0
