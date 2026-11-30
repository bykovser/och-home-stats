# och-home-stats - uninstall
# Removes the scheduled task, the widget/chat files and their index.html tags.
# Edits index.html first and atomically: a failed edit must not leave a tag
# pointing at deleted files. ASCII only: Windows PowerShell 5.1 friendly.

param([string]$WebDist = '')

$ErrorActionPreference = 'Stop'

$taskName = 'dsh-och-home-stats'
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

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
if (-not $webDist) {
    Write-Output "Removed task '$taskName'; web-dist not found, files left alone."
    exit 0
}

$indexPath = Join-Path $webDist 'index.html'
$widgetPath = Join-Path $webDist 'home-stats.js'
$dataPath = Join-Path $webDist 'home-stats-data.json'
$chatTurnsPath = Join-Path $webDist 'chat-turns.js'
$turnsDataPath = Join-Path $webDist 'home-stats-turns.json'

if (Test-Path $indexPath) {
    $html = [IO.File]::ReadAllText($indexPath, [Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($html) -or $html.Length -lt 1000) {
        throw "index.html looks unreadable; refusing to edit it"
    }

    # Attribute order and quote style vary after app-side edits.
    $pattern = '(?is)<script\b[^>]*\b(?:home-stats|chat-turns)\.js[^>]*>.*?</script>'
    $new = [regex]::Replace($html, $pattern, '')
    if ($new -eq $html) {
        if ($html -match '(?:home-stats|chat-turns)\.js') {
            throw "script tag found but not removable; fix index.html by hand before deleting files"
        }
    } elseif ($new.Length -lt 1000) {
        throw "index.html would become too small after removing the tag; refusing to write"
    } else {
        $tmp = "$indexPath.tmp-$PID"
        [IO.File]::WriteAllText($tmp, $new, [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmp -Destination $indexPath -Force
    }
}

Remove-Item -LiteralPath $widgetPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $dataPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $chatTurnsPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $turnsDataPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $PSScriptRoot 'run-hidden.vbs') -Force -ErrorAction SilentlyContinue
Get-ChildItem -LiteralPath $webDist -Filter 'home-stats-*.tmp-*' -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

Write-Output "Removed task '$taskName' and widget/chat files."
Write-Output 'Reload OpenChamber to drop the injected script.'
