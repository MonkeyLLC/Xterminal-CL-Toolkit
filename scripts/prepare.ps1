param(
    [int]$Limit = 0,
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root "config.json"
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = [string]$config.installDir
}
if ($Limit -eq 0) {
    $Limit = [int]$config.targetLimit
}

$asar = Join-Path $InstallDir "resources\app.asar"
$output = Join-Path $root "output"
$tool = Join-Path $PSScriptRoot "xterminal-limit.js"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js 18 or newer is required."
}
if (-not (Test-Path -LiteralPath $asar -PathType Leaf)) {
    throw "app.asar was not found: $asar"
}

& node $tool prepare --asar $asar --limit $Limit --out $output
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

Write-Host ""
Write-Host "Candidate created. The installed XTerminal was not modified."
Write-Host "Candidate: $(Join-Path $output 'app.asar')"
Write-Host "Manifest:  $(Join-Path $output 'manifest.json')"
