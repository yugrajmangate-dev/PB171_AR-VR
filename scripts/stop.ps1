$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$taskState = Join-Path $taskRoot 'artifacts\services.json'
if (-not (Test-Path -LiteralPath $taskState)) { Write-Output 'No recorded services.'; return }
$taskServices = @(Get-Content -LiteralPath $taskState -Raw | ConvertFrom-Json)
function Stop-TaskOwnedTree([int]$TaskProcessId, [string]$ExpectedStart) {
  $taskCurrent = Get-Process -Id $TaskProcessId -ErrorAction SilentlyContinue
  if (-not $taskCurrent -or $taskCurrent.StartTime.ToUniversalTime().ToString('o') -ne $ExpectedStart) { return }
  # A Windows virtual-environment launcher can have the actual Python server
  # as a child. Stop the verified service tree, not just its launcher.
  foreach ($taskChild in @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $TaskProcessId")) {
    $taskChildProcess = Get-Process -Id $taskChild.ProcessId -ErrorAction SilentlyContinue
    if ($taskChildProcess) { Stop-TaskOwnedTree $taskChildProcess.Id $taskChildProcess.StartTime.ToUniversalTime().ToString('o') }
  }
  Stop-Process -Id $TaskProcessId -ErrorAction SilentlyContinue
}
foreach ($taskService in $taskServices) {
  $taskProcess = Get-Process -Id $taskService.id -ErrorAction SilentlyContinue
  if ($taskProcess -and $taskProcess.StartTime.ToUniversalTime().ToString('o') -eq $taskService.startedAt) {
    Stop-TaskOwnedTree $taskProcess.Id $taskService.startedAt
    Write-Output ('Stopped ' + $taskService.role)
  }
}
Remove-Item -LiteralPath $taskState
