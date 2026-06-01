[CmdletBinding()]
param(
  [string]$ProjectDir = "C:\Services\feishu-review-forwarder",
  [string]$RulesTaskName = "FeishuRulesSyncTask",
  [string]$PollTaskName = "FeishuMessagePollTask",
  [string]$DeployTaskName = "FeishuReviewForwarderDeploy",
  [int]$Tail = 40
)

$ErrorActionPreference = "Stop"

function Write-Section {
  param([string]$Title)

  Write-Host ""
  Write-Host "== $Title =="
}

function Show-PathStatus {
  param([string]$Path)

  if (Test-Path -LiteralPath $Path) {
    $item = Get-Item -LiteralPath $Path
    Write-Host ("OK      {0} ({1} bytes)" -f $Path, $item.Length)
  } else {
    Write-Host ("MISSING {0}" -f $Path)
  }
}

function Show-LogTail {
  param([string]$Path)

  Write-Host ""
  Write-Host "-- $Path --"
  if (Test-Path -LiteralPath $Path) {
    Get-Content -LiteralPath $Path -Tail $Tail
  } else {
    Write-Host "Log file not found."
  }
}

Write-Section "Scheduled Tasks"
Get-ScheduledTask -TaskName $RulesTaskName, $PollTaskName, $DeployTaskName -ErrorAction SilentlyContinue |
  Select-Object TaskName, State |
  Format-Table -AutoSize

Get-ScheduledTaskInfo -TaskName $RulesTaskName, $PollTaskName, $DeployTaskName -ErrorAction SilentlyContinue |
  Select-Object TaskName, LastRunTime, LastTaskResult, NextRunTime, NumberOfMissedRuns |
  Format-Table -AutoSize

Write-Section "Project"
Write-Host "ProjectDir: $ProjectDir"
Show-PathStatus (Join-Path $ProjectDir ".env")
Show-PathStatus (Join-Path $ProjectDir "rules.json")
Show-PathStatus (Join-Path $ProjectDir ".state\send-records.jsonl")

if (Test-Path -LiteralPath (Join-Path $ProjectDir ".git")) {
  Write-Section "Git"
  Push-Location $ProjectDir
  try {
    git branch --show-current
    git rev-parse --short HEAD
    git remote -v
  } finally {
    Pop-Location
  }
}

Write-Section "Recent Logs"
$logsDir = Join-Path $ProjectDir "logs"
Show-LogTail (Join-Path $logsDir "deploy.log")
Show-LogTail (Join-Path $logsDir "sync-rules.log")
Show-LogTail (Join-Path $logsDir "sync-rules.err.log")
Show-LogTail (Join-Path $logsDir "poll.log")
Show-LogTail (Join-Path $logsDir "poll.err.log")
