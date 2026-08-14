param(
    [string]$InstallDir = "",
    [string]$BackupPath = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $root "config.json") -Raw | ConvertFrom-Json

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = [string]$config.installDir
}

$resources = Join-Path $InstallDir "resources"
$asar = Join-Path $resources "app.asar"
$exe = Join-Path $InstallDir "XTerminal.exe"

if ([string]::IsNullOrWhiteSpace($BackupPath)) {
    $latest = Get-ChildItem -LiteralPath $resources -File -Filter "app.asar.bak-*" |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $latest) {
        throw "No app.asar.bak-* backup was found in $resources"
    }
    $BackupPath = $latest.FullName
}

if (-not (Test-Path -LiteralPath $BackupPath -PathType Leaf)) {
    throw "Backup not found: $BackupPath"
}

$processes = Get-Process -Name "XTerminal" -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -eq $exe } catch { $false }
}
if ($processes) {
    $processes | Stop-Process -Force
    Start-Sleep -Milliseconds 800
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$beforeRestore = Join-Path $resources "app.asar.before-restore-$stamp"
Copy-Item -LiteralPath $asar -Destination $beforeRestore
Copy-Item -LiteralPath $BackupPath -Destination $asar -Force

$restoredHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash
Write-Host "Restored: $BackupPath"
Write-Host "Previous file saved as: $beforeRestore"
Write-Host "SHA-256: $restoredHash"

if ([bool]$config.restartAfterInstall -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
    Start-Process -FilePath $exe
    Write-Host "XTerminal restarted."
}
