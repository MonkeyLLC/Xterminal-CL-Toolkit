param(
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $root "config.json") -Raw | ConvertFrom-Json

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = [string]$config.installDir
}

$resources = Join-Path $InstallDir "resources"
$asar = Join-Path $resources "app.asar"
$candidate = Join-Path $root "output\app.asar"
$manifestPath = Join-Path $root "output\manifest.json"
$exe = Join-Path $InstallDir "XTerminal.exe"

if (-not (Test-Path -LiteralPath $asar -PathType Leaf)) {
    throw "Installed app.asar was not found: $asar"
}
if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
    throw "Candidate not found. Run prepare.cmd first."
}
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "Manifest not found. Run prepare.cmd first."
}

$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$currentHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash.ToLowerInvariant()
$candidateHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $candidate).Hash.ToLowerInvariant()
$sourceHash = ([string]$manifest.sourceAsarSha256).ToLowerInvariant()
$expectedCandidateHash = ([string]$manifest.candidateAsarSha256).ToLowerInvariant()

if ($candidateHash -ne $expectedCandidateHash) {
    throw "Candidate hash mismatch. Run prepare.cmd again."
}
if ($currentHash -eq $candidateHash) {
    Write-Host "Target limit $($manifest.targetLimit) is already installed."
    exit 0
}
if ($currentHash -ne $sourceHash) {
    throw "Source hash mismatch. The installed app.asar changed after preparation. Run prepare.cmd again."
}

$processes = Get-Process -Name "XTerminal" -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -eq $exe } catch { $false }
}
if ($processes) {
    $processes | Stop-Process -Force
    Start-Sleep -Milliseconds 800
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backup = Join-Path $resources "app.asar.bak-$stamp-limit$($manifest.currentLimit)"
Copy-Item -LiteralPath $asar -Destination $backup

try {
    Copy-Item -LiteralPath $candidate -Destination $asar -Force
    $installedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash.ToLowerInvariant()
    if ($installedHash -ne $candidateHash) {
        throw "Installed hash mismatch."
    }
} catch {
    Copy-Item -LiteralPath $backup -Destination $asar -Force
    throw "Install failed; the backup was restored. $($_.Exception.Message)"
}

Write-Host "Installed limit: $($manifest.targetLimit)"
Write-Host "Backup: $backup"
Write-Host "SHA-256: $candidateHash"

if ([bool]$config.restartAfterInstall -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
    Start-Process -FilePath $exe
    Write-Host "XTerminal restarted."
}
