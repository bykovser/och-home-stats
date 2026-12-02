# och-home-stats - install
# Patches OpenChamber's web-dist with the new-session stats widget and keeps it
# repaired through app updates. ASCII only: Windows PowerShell 5.1 friendly.

param([string]$WebDist = '')

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
    throw 'node.exe not found in PATH'
}
$nodeVersion = (& $node -p "process.versions.node").Trim()
if ([version]$nodeVersion -lt [version]'22.13.0') {
    throw "Node 22.13+ is required (node:sqlite without a flag); found $nodeVersion"
}

if (-not $WebDist) {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\@openchamberelectron\resources\web-dist'),
        (Join-Path $env:LOCALAPPDATA 'Programs\openchamber\resources\web-dist'),
        (Join-Path $env:LOCALAPPDATA 'Programs\@openchamber\electron\resources\web-dist'),
        (Join-Path $env:LOCALAPPDATA 'Programs\OpenChamber\resources\web-dist')
    )
    $WebDist = $candidates | Where-Object { Test-Path (Join-Path $_ 'index.html') } | Select-Object -First 1
}
$webDist = $WebDist
if (-not $webDist -or -not (Test-Path (Join-Path $webDist 'index.html'))) {
    throw 'OpenChamber web-dist not found. Pass -WebDist <...\resources\web-dist>'
}

Write-Output "node:     $node"
Write-Output "web-dist: $webDist"

& $node (Join-Path $root 'collect.mjs') "--web-dist=$webDist"
if ($LASTEXITCODE -ne 0) {
    throw "collect.mjs failed with exit code $LASTEXITCODE"
}

$vbsPath = Join-Path $root 'run-hidden.vbs'
$vbs = @"
' och-home-stats: run the collector without a console window.
' Task Scheduler starts wscript.exe (GUI subsystem), so nothing flashes on screen.
Set sh = CreateObject("WScript.Shell")
sh.Run """$node"" ""$(Join-Path $root 'collect.mjs')"" ""--web-dist=$webDist""", 0, True
"@
Set-Content -Path $vbsPath -Value $vbs -Encoding ASCII

$taskName = 'dsh-och-home-stats'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$taskAction = New-ScheduledTaskAction -Execute $wscript -Argument "`"$vbsPath`""
$repeatTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger @($repeatTrigger, $logonTrigger) `
    -Settings $taskSettings `
    -Description 'OpenChamber new-session stats and chat turn stats: refresh snapshots and repair web-dist' -Force | Out-Null

Start-ScheduledTask -TaskName $taskName

Write-Output ''
Write-Output "Installed. Task '$taskName' refreshes the snapshots every minute, hidden via wscript."
Write-Output 'Hard-reload the OpenChamber window (Ctrl+Shift+R) to mount the widget and chat stats.'
Write-Output "Log: $env:USERPROFILE\.dsh\home-stats\collect.log"
Write-Output "Remove: powershell -ExecutionPolicy Bypass -File `"$root\uninstall.ps1`""
