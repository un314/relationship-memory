[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$Status,
    [switch]$Uninstall,
    [switch]$RunNow,
    [string]$Time = "03:30",
    [string]$TaskName = "RelationshipMemoryNightly",
    [int]$Keep = 14
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$MaintenanceScript = Join-Path $RepoRoot "bin\nightly-maintenance.js"
$DataDir = Join-Path $RepoRoot "data"
$LauncherVbs = Join-Path $DataDir "nightly-maintenance-launcher.vbs"

function Show-Usage {
    Write-Host "Usage: powershell -ExecutionPolicy Bypass -File tools\install-nightly-task.ps1 [-Install] [-Status] [-Uninstall] [-RunNow] [-Time 03:30] [-Keep 14]"
}

function Get-NodePath {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) {
        throw "Node.js executable ('node') not found in PATH."
    }
    return $cmd.Source
}

function Escape-VbsString([string]$value) {
    return $value.Replace('"', '""')
}

if (-not ($Install -or $Status -or $Uninstall -or $RunNow)) {
    Show-Usage
    exit 0
}

if ($Install) {
    if (-not (Test-Path -LiteralPath $MaintenanceScript)) {
        throw "Maintenance script not found: $MaintenanceScript"
    }
    if ($Time -notmatch '^([01]?\d|2[0-3]):[0-5]\d$') {
        throw "Invalid -Time '$Time'. Expected 24-hour HH:mm format (e.g. 03:30)."
    }
    if ($Keep -lt 1) {
        throw "Invalid -Keep '$Keep'. Expected an integer >= 1."
    }

    $nodeExe = Get-NodePath
    if (-not (Test-Path -LiteralPath $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }

    $vbsLines = @(
        'Option Explicit',
        'Dim shell, cmd, exitCode',
        'Set shell = CreateObject("WScript.Shell")',
        ('shell.CurrentDirectory = "{0}"' -f (Escape-VbsString $RepoRoot)),
        ('cmd = """{0}"" ""{1}"" --keep {2}"' -f (Escape-VbsString $nodeExe), (Escape-VbsString $MaintenanceScript), $Keep),
        'exitCode = shell.Run(cmd, 0, True)',
        'WScript.Quit exitCode'
    )
    # Write VBS as UTF-16LE / ASCII safe; paths may contain Unicode so use Unicode (UTF-16LE with BOM) for WSH
    [System.IO.File]::WriteAllText($LauncherVbs, ($vbsLines -join "`r`n") + "`r`n", [System.Text.Encoding]::Unicode)

    $wscriptExe = Join-Path $env:WINDIR "System32\wscript.exe"
    if (-not (Test-Path -LiteralPath $wscriptExe)) {
        throw "wscript.exe not found at $wscriptExe"
    }

    $action = New-ScheduledTaskAction -Execute $wscriptExe -Argument ('"{0}"' -f $LauncherVbs) -WorkingDirectory $RepoRoot
    $trigger = New-ScheduledTaskTrigger -Daily -At $Time
    $settings = New-ScheduledTaskSettingsSet `
        -StartWhenAvailable `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -MultipleInstances IgnoreNew
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $action `
        -Trigger $trigger `
        -Settings $settings `
        -Principal $principal `
        -Description "Relationship Memory nightly SQLite hot backup and offline sleep consolidation" `
        -Force | Out-Null

    Write-Host ("Installed scheduled task '{0}' at {1} daily (keep={2}, hidden via wscript.exe)." -f $TaskName, $Time, $Keep)
    Write-Host ("RepoRoot: {0}" -f $RepoRoot)
    Write-Host ("Launcher: {0}" -f $LauncherVbs)
}

if ($Status) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task) {
        Write-Host ("Task '{0}': NOT INSTALLED" -f $TaskName)
    } else {
        $info = Get-ScheduledTaskInfo -TaskName $TaskName
        $triggerSummary = ($task.Triggers | ForEach-Object { $_.StartBoundary }) -join ", "
        $actionSummary = ($task.Actions | ForEach-Object { "{0} {1}" -f $_.Execute, $_.Arguments }) -join "; "
        Write-Host ("Task '{0}': {1}" -f $TaskName, $task.State)
        Write-Host ("  Action       : {0}" -f $actionSummary)
        Write-Host ("  Trigger      : {0}" -f $triggerSummary)
        Write-Host ("  LastRunTime  : {0}" -f $info.LastRunTime)
        Write-Host ("  LastResult   : {0}" -f $info.LastTaskResult)
        Write-Host ("  NextRunTime  : {0}" -f $info.NextRunTime)
    }
}

if ($RunNow) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
        Start-ScheduledTask -TaskName $TaskName
        Write-Host ("Triggered scheduled task '{0}'." -f $TaskName)
    } else {
        Write-Host ("Task '{0}' is not installed; running maintenance directly..." -f $TaskName)
        $nodeExe = Get-NodePath
        & $nodeExe $MaintenanceScript --keep $Keep
        if ($LASTEXITCODE -ne 0) {
            exit $LASTEXITCODE
        }
    }
}

if ($Uninstall) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host ("Uninstalled scheduled task '{0}'." -f $TaskName)
    } else {
        Write-Host ("Task '{0}' is not installed." -f $TaskName)
    }
    if (Test-Path -LiteralPath $LauncherVbs) {
        Remove-Item -LiteralPath $LauncherVbs -Force
        Write-Host ("Removed launcher: {0}" -f $LauncherVbs)
    }
}
