[CmdletBinding()]
param(
  [string]$ProjectDir = "C:\Services\feishu-review-forwarder",
  [string]$Branch = "main",
  [string]$Remote = "origin",
  [string]$RepositoryUrl = "",
  [string]$GitPath = "C:\Program Files\Git\cmd\git.exe",
  [string]$NpmPath = "C:\Program Files\nodejs\npm.cmd",
  [string]$SshPath = "C:\Program Files\Git\usr\bin\ssh.exe",
  [string]$RulesTaskName = "FeishuRulesSyncTask",
  [string]$PollTaskName = "FeishuMessagePollTask",
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$projectParent = Split-Path $ProjectDir -Parent
$logDir = Join-Path $ProjectDir "logs"
$logFile = Join-Path $logDir "deploy.log"
$stagingDir = Join-Path $projectParent "_feishu-review-forwarder-staging"
$lockPath = Join-Path $env:TEMP "feishu-review-forwarder-deploy.lock"

function Ensure-Directory {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Write-DeployLog {
  param(
    [string]$Message,
    [string]$Level = "INFO"
  )

  $line = "{0} [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Level, $Message
  Add-Content -Path $logFile -Value $line
  Write-Host $line
}

function Resolve-Executable {
  param(
    [string]$PreferredPath,
    [string[]]$Names
  )

  if ($PreferredPath -and (Test-Path -LiteralPath $PreferredPath)) {
    return $PreferredPath
  }

  foreach ($name in $Names) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) {
      return $command.Source
    }
  }

  throw "Could not find executable: $PreferredPath or $($Names -join ', ')"
}

function Invoke-LoggedCommand {
  param(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory = $ProjectDir
  )

  Write-DeployLog ("RUN {0} {1} (cwd={2})" -f $FilePath, ($Arguments -join " "), $WorkingDirectory)
  Push-Location $WorkingDirectory
  try {
    $output = & $FilePath @Arguments 2>&1
    $exitCode = $LASTEXITCODE
  } finally {
    Pop-Location
  }

  foreach ($line in $output) {
    if ($null -ne $line) {
      Write-DeployLog ("  {0}" -f $line.ToString())
    }
  }

  if ($exitCode -ne 0) {
    throw "Command failed ($exitCode): $FilePath $($Arguments -join ' ')"
  }

  return $output
}

function Get-TaskOrNull {
  param([string]$Name)

  return Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
}

function Wait-TaskState {
  param(
    [string]$Name,
    [string]$ExpectedState,
    [int]$TimeoutSeconds = 30
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

  do {
    $task = Get-TaskOrNull $Name
    if (-not $task) {
      return $false
    }

    if ($task.State.ToString() -eq $ExpectedState) {
      return $true
    }

    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)

  return $false
}

function Stop-WorkerTaskIfPresent {
  param([string]$Name)

  $task = Get-TaskOrNull $Name
  if (-not $task) {
    Write-DeployLog "Scheduled task not found, skip stop: $Name" "WARN"
    return
  }

  if ($task.State.ToString() -ne "Running") {
    Write-DeployLog "Scheduled task is not running, skip stop: $Name"
    return
  }

  Write-DeployLog "Stopping scheduled task: $Name"
  Stop-ScheduledTask -TaskName $Name

  if (-not (Wait-TaskState $Name "Ready" 30)) {
    Write-DeployLog "Scheduled task did not reach Ready state after stop: $Name" "WARN"
  }
}

function Start-WorkerTaskIfPresent {
  param([string]$Name)

  $task = Get-TaskOrNull $Name
  if (-not $task) {
    Write-DeployLog "Scheduled task not found, skip start: $Name" "WARN"
    return
  }

  if ($task.State.ToString() -eq "Running") {
    Write-DeployLog "Scheduled task already running: $Name"
    return
  }

  Write-DeployLog "Starting scheduled task: $Name"
  Start-ScheduledTask -TaskName $Name

  if (-not (Wait-TaskState $Name "Running" 30)) {
    Write-DeployLog "Scheduled task did not reach Running state after start: $Name" "WARN"
  }
}

function Get-RemoteSource {
  if ($RepositoryUrl) {
    return $RepositoryUrl
  }

  if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir ".git"))) {
    throw "Project repository is missing. Pass -RepositoryUrl for first clone, or clone the repo into $ProjectDir."
  }

  $output = Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "remote", "get-url", $Remote)
  return ($output | Select-Object -First 1).ToString().Trim()
}

function Get-RemoteCommit {
  param([string]$RemoteSource)

  $output = Invoke-LoggedCommand $gitExe @("ls-remote", $RemoteSource, "refs/heads/$Branch") $projectParent
  $line = $output | Where-Object { $_.ToString() -match "refs/heads/$([Regex]::Escape($Branch))$" } | Select-Object -First 1

  if (-not $line) {
    throw "Remote branch not found: $Branch"
  }

  return (($line.ToString() -split "\s+")[0]).Trim()
}

function Get-LocalCommit {
  if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir ".git"))) {
    return ""
  }

  $output = Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "rev-parse", "HEAD")
  return ($output | Select-Object -First 1).ToString().Trim()
}

function Sync-StagingRepository {
  param([string]$RemoteSource)

  if (-not (Test-Path -LiteralPath (Join-Path $stagingDir ".git"))) {
    if (Test-Path -LiteralPath $stagingDir) {
      Remove-Item -LiteralPath $stagingDir -Recurse -Force
    }

    Invoke-LoggedCommand $gitExe @("clone", "--branch", $Branch, $RemoteSource, $stagingDir) $projectParent
  } else {
    Invoke-LoggedCommand $gitExe @("-C", $stagingDir, "fetch", "origin", $Branch) $projectParent
    Invoke-LoggedCommand $gitExe @("-C", $stagingDir, "checkout", $Branch) $projectParent
    Invoke-LoggedCommand $gitExe @("-C", $stagingDir, "reset", "--hard", "origin/$Branch") $projectParent
  }

  Invoke-LoggedCommand $npmExe @("ci") $stagingDir
  Invoke-LoggedCommand $npmExe @("test") $stagingDir
}

function Apply-Deployment {
  param([string]$RemoteSource)

  if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir ".git"))) {
    Invoke-LoggedCommand $gitExe @("clone", "--branch", $Branch, $RemoteSource, $ProjectDir) $projectParent
  } else {
    Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "fetch", $Remote, $Branch) $projectParent
    Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "checkout", $Branch) $projectParent
    Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "reset", "--hard", "$Remote/$Branch") $projectParent
  }

  Invoke-LoggedCommand $npmExe @("ci") $ProjectDir
  Invoke-LoggedCommand $npmExe @("test") $ProjectDir
}

Ensure-Directory $projectParent
Ensure-Directory $logDir

$lockStream = $null

try {
  $lockStream = [System.IO.File]::Open(
    $lockPath,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::None
  )
} catch {
  Write-DeployLog "Another deployment is already running; skip this run." "WARN"
  return
}

try {
  $gitExe = Resolve-Executable $GitPath @("git.exe", "git")
  $npmExe = Resolve-Executable $NpmPath @("npm.cmd", "npm.exe", "npm")

  if (Test-Path -LiteralPath $SshPath) {
    $env:GIT_SSH = $SshPath
    Write-DeployLog "Using GIT_SSH: $SshPath"
  } else {
    Write-DeployLog "GIT_SSH path not found, falling back to git defaults: $SshPath" "WARN"
  }

  Write-DeployLog "Deployment check started."
  $remoteSource = Get-RemoteSource
  $remoteCommit = Get-RemoteCommit $remoteSource
  $localCommit = Get-LocalCommit

  Write-DeployLog "Local commit: $localCommit"
  Write-DeployLog "Remote commit: $remoteCommit"

  if (-not $Force -and $localCommit -eq $remoteCommit) {
    Write-DeployLog "No remote changes detected."
    return
  }

  Write-DeployLog "Remote update detected; validating in staging directory."
  Sync-StagingRepository $remoteSource

  Write-DeployLog "Validation passed; applying deployment."
  Stop-WorkerTaskIfPresent $PollTaskName
  Stop-WorkerTaskIfPresent $RulesTaskName

  try {
    Apply-Deployment $remoteSource
  } catch {
    Write-DeployLog "Apply failed; attempting rollback to $localCommit" "ERROR"

    if ($localCommit) {
      Invoke-LoggedCommand $gitExe @("-C", $ProjectDir, "reset", "--hard", $localCommit) $projectParent
      Invoke-LoggedCommand $npmExe @("ci") $ProjectDir
    }

    throw
  }

  Start-WorkerTaskIfPresent $RulesTaskName
  Start-Sleep -Seconds 5
  Start-WorkerTaskIfPresent $PollTaskName

  Write-DeployLog "Deployment completed: $remoteCommit"
} catch {
  Write-DeployLog "Deployment failed: $($_.Exception.Message)" "ERROR"

  Start-WorkerTaskIfPresent $RulesTaskName
  Start-Sleep -Seconds 5
  Start-WorkerTaskIfPresent $PollTaskName

  throw
} finally {
  if ($lockStream) {
    $lockStream.Dispose()
  }
}
