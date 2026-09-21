param([switch]$NoDemo, [int]$DemoPort = 8765)
$ErrorActionPreference = 'Stop'
$DemoPort = [Math]::Max(1024, [Math]::Min(65535, $DemoPort))
$taskRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$taskPython = Join-Path $taskRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) { throw 'Run the setup steps in README.md first.' }
$taskArtifacts = Join-Path $taskRoot 'artifacts'
New-Item -ItemType Directory -Path $taskArtifacts -Force | Out-Null
$taskProcesses = @()
$taskState = Join-Path $taskArtifacts 'services.json'
if (Test-Path -LiteralPath $taskState) {
  foreach ($taskService in @(Get-Content -LiteralPath $taskState -Raw | ConvertFrom-Json)) {
    $taskExisting = Get-Process -Id $taskService.id -ErrorAction SilentlyContinue
    if ($taskExisting -and $taskExisting.StartTime.ToUniversalTime().ToString('o') -eq $taskService.startedAt) { $taskProcesses += $taskService }
  }
}
function Test-TaskService([string]$Url) {
  try { $null = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2; return $true } catch { return $false }
}
if (-not (Test-TaskService 'http://127.0.0.1:8000/v1/health')) {
  $taskPlanner = Start-Process -FilePath $taskPython -ArgumentList @('-m','uvicorn','server.app:app','--host','127.0.0.1','--port','8000','--no-access-log') -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskArtifacts 'planner.log') -RedirectStandardError (Join-Path $taskArtifacts 'planner-error.log') -PassThru
  $taskProcesses += @{ id = $taskPlanner.Id; role = 'planner'; startedAt = $taskPlanner.StartTime.ToUniversalTime().ToString('o') }
}
if (-not $NoDemo -and -not (Test-TaskService ("http://127.0.0.1:{0}/health" -f $DemoPort))) {
  $taskNode = (Get-Command node).Source
  # The demo server reads DEMO_PORT from its inherited environment. Preserve
  # the caller's value so starting Saarthi never changes the rest of the shell.
  $taskPreviousDemoPort = $env:DEMO_PORT
  $env:DEMO_PORT = "$DemoPort"
  try {
    $taskDemo = Start-Process -FilePath $taskNode -ArgumentList @('scripts/demo-server.mjs') -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskArtifacts 'demo.log') -RedirectStandardError (Join-Path $taskArtifacts 'demo-error.log') -PassThru
  } finally {
    if ($null -eq $taskPreviousDemoPort) { Remove-Item Env:DEMO_PORT -ErrorAction SilentlyContinue } else { $env:DEMO_PORT = $taskPreviousDemoPort }
  }
  $taskProcesses += @{ id = $taskDemo.Id; role = 'demo'; startedAt = $taskDemo.StartTime.ToUniversalTime().ToString('o') }
}
if ($taskProcesses.Count) { $taskProcesses | ConvertTo-Json | Set-Content -LiteralPath $taskState -Encoding utf8 }
for ($taskAttempt = 0; $taskAttempt -lt 15; $taskAttempt++) {
  if (Test-TaskService 'http://127.0.0.1:8000/v1/health') { break }
  Start-Sleep -Milliseconds 300
}
if (-not (Test-TaskService 'http://127.0.0.1:8000/v1/health')) { throw 'Planner did not start. See artifacts/planner-error.log.' }
Write-Output 'Planner: http://127.0.0.1:8000/v1/health'
if (-not $NoDemo) { Write-Output ("Demo: http://127.0.0.1:{0}/scholarship" -f $DemoPort) }
Write-Output ('Chrome extension: ' + (Join-Path $taskRoot 'dist\chrome-mv3'))
Write-Output 'Open README.md for browser installation and provider setup.'
