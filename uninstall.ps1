# och-home-stats - uninstall
# Removes the scheduled task, the injected files and every trace of the patch:
# tags in index.html and mini-chat.html, and the widened sidebar hover strip in
# the minified app bundle. ASCII only: Windows PowerShell 5.1 friendly.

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

$tagPattern = '(?is)<script\b[^>]*\b(?:home-stats|chat-turns)\.js[^>]*>.*?</script>'

function Remove-Tags([string]$file) {
    if (-not (Test-Path -LiteralPath $file)) { return }
    $html = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($html)) {
        throw "$file is unreadable; refusing to edit it"
    }
    $new = [regex]::Replace($html, $tagPattern, '')
    if ($new -eq $html) { return }
    if ($new.Length -lt 500) {
        throw "$file would become too small after removing the tag; refusing to write"
    }
    $tmp = "$file.tmp-$PID"
    [IO.File]::WriteAllText($tmp, $new, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tmp -Destination $file -Force
    Write-Output "cleaned $([IO.Path]::GetFileName($file))"
}

# A chat opened in its own window loads mini-chat.html; the tag is added there
# too, so it has to go as well.
Remove-Tags (Join-Path $webDist 'index.html')
Remove-Tags (Join-Path $webDist 'mini-chat.html')

# collect.mjs multiplies the 18px "peek" strip by PEEK_EDGE_FACTOR inside the
# minified bundle. Dropping the multiplier restores the app's own value.
$peekPattern = 'window\.innerWidth-([A-Za-z_$][\w$]*)\.clientX:\1\.clientX\)>([A-Za-z_$][\w$]*)\*\d+(?:\.\d+)?\)return false'
$peekReplace = 'window.innerWidth-$1.clientX:$1.clientX)>$2)return false'
$assets = Join-Path $webDist 'assets'
if (Test-Path -LiteralPath $assets) {
    foreach ($file in Get-ChildItem -LiteralPath $assets -Filter '*.js') {
        $text = [IO.File]::ReadAllText($file.FullName, [Text.Encoding]::UTF8)
        if (-not $text.Contains('window.innerWidth-')) { continue }
        $new = [regex]::Replace($text, $peekPattern, $peekReplace)
        if ($new -eq $text) { continue }
        $tmp = "$($file.FullName).tmp-$PID"
        [IO.File]::WriteAllText($tmp, $new, [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmp -Destination $file.FullName -Force
        Write-Output "restored the sidebar hover strip in $($file.Name)"
    }
}

$widgetPath = Join-Path $webDist 'home-stats.js'
$dataPath = Join-Path $webDist 'home-stats-data.json'
$chatTurnsPath = Join-Path $webDist 'chat-turns.js'
$turnsDataPath = Join-Path $webDist 'home-stats-turns.json'

Remove-Item -LiteralPath $widgetPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $dataPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $chatTurnsPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $turnsDataPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $PSScriptRoot 'run-hidden.vbs') -Force -ErrorAction SilentlyContinue
Get-ChildItem -LiteralPath $webDist -Filter '*.tmp-*' -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

Write-Output "Removed task '$taskName', widget/chat files and both script tags."
Write-Output 'Reload OpenChamber (Ctrl+Shift+R) to drop the injected script.'
