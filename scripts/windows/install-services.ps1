[CmdletBinding()]
param(
  [string]$ProjectDir = "C:\Services\feishu-review-forwarder",
  [string]$NssmPath = "C:\Tools\nssm\nssm.exe",
  [string]$NodePath = "",
  [string]$RulesServiceName = "FeishuRulesSync",
  [string]$PollServiceName = "FeishuMessagePoll"
)

$ErrorActionPreference = "Stop"

function Require-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

  if (-not $isAdmin) {
    throw "Run this script from an elevated PowerShell window."
  }
}

function Resolve-Executable {
  param([string[]]$Names)

  foreach ($name in $Names) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) {
      return $command.Source
    }
  }

  throw "Could not find executable: $($Names -join ', ')"
}

function Ensure-Directory {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Invoke-Nssm {
  param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Arguments
  )

  & $NssmPath @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "nssm failed: $($Arguments -join ' ')"
  }
}

function Get-ServiceOrNull {
  param([string]$Name)

  return Get-Service -Name $Name -ErrorAction SilentlyContinue
}

function Stop-ServiceIfPresent {
  param([string]$Name)

  $service = Get-ServiceOrNull $Name
  if (-not $service) {
    return
  }

  if ($service.Status -ne "Stopped") {
    Write-Host "Stopping service: $Name"
    Stop-Service -Name $Name -Force
    $service.WaitForStatus(
      [System.ServiceProcess.ServiceControllerStatus]::Stopped,
      [TimeSpan]::FromSeconds(30)
    )
  }
}

function Remove-NssmServiceIfPresent {
  param([string]$Name)

  if (-not (Get-ServiceOrNull $Name)) {
    return
  }

  Stop-ServiceIfPresent $Name
  Write-Host "Removing existing service: $Name"
  Invoke-Nssm remove $Name confirm
}

function Install-NodeService {
  param(
    [string]$Name,
    [string]$DisplayName,
    [string]$Description,
    [string]$ScriptRelativePath,
    [string]$StdoutPath,
    [string]$StderrPath
  )

  Remove-NssmServiceIfPresent $Name

  Write-Host "Installing service: $Name"
  Invoke-Nssm install $Name $NodePath
  Invoke-Nssm set $Name DisplayName $DisplayName
  Invoke-Nssm set $Name Description $Description
  Invoke-Nssm set $Name AppDirectory $ProjectDir
  Invoke-Nssm set $Name AppParameters $ScriptRelativePath
  Invoke-Nssm set $Name AppStdout $StdoutPath
  Invoke-Nssm set $Name AppStderr $StderrPath
  Invoke-Nssm set $Name AppRotateFiles 1
  Invoke-Nssm set $Name AppRotateOnline 1
  Invoke-Nssm set $Name AppRotateSeconds 86400
  Invoke-Nssm set $Name AppRotateBytes 10485760
  Invoke-Nssm set $Name AppNoConsole 1
  Invoke-Nssm set $Name AppThrottle 1500
  Invoke-Nssm set $Name AppRestartDelay 5000
  Invoke-Nssm set $Name AppExit Default Restart
  Invoke-Nssm set $Name Start SERVICE_AUTO_START
}

Require-Administrator

if (-not (Test-Path -LiteralPath $ProjectDir)) {
  throw "Project directory not found: $ProjectDir"
}

if (-not (Test-Path -LiteralPath $NssmPath)) {
  throw "NSSM was not found at: $NssmPath"
}

if (-not $NodePath) {
  $NodePath = Resolve-Executable @("node.exe", "node")
}

if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir "package.json"))) {
  throw "package.json not found in: $ProjectDir"
}

if (-not (Test-Path -LiteralPath (Join-Path $ProjectDir ".env"))) {
  throw ".env not found in: $ProjectDir"
}

$logsDir = Join-Path $ProjectDir "logs"
$stateDir = Join-Path $ProjectDir ".state"
Ensure-Directory $logsDir
Ensure-Directory $stateDir

Install-NodeService `
  -Name $RulesServiceName `
  -DisplayName "Feishu rules sync" `
  -Description "Sync Feishu Base rules into local rules.json." `
  -ScriptRelativePath "src\sync-rules-from-base.js" `
  -StdoutPath (Join-Path $logsDir "sync-rules.log") `
  -StderrPath (Join-Path $logsDir "sync-rules.err.log")

Install-NodeService `
  -Name $PollServiceName `
  -DisplayName "Feishu message poll" `
  -Description "Poll Feishu group messages and forward alert messages." `
  -ScriptRelativePath "src\poll-and-forward.js" `
  -StdoutPath (Join-Path $logsDir "poll.log") `
  -StderrPath (Join-Path $logsDir "poll.err.log")

Write-Host "Starting services..."
Start-Service -Name $RulesServiceName
Start-Sleep -Seconds 2
Start-Service -Name $PollServiceName

Write-Host "Installed and started:"
Get-Service -Name $RulesServiceName, $PollServiceName | Format-Table -AutoSize
