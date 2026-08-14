param(
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $root "config.json") -Raw | ConvertFrom-Json

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = [string]$config.installDir
}

$asar = Join-Path $InstallDir "resources\app.asar"
$tool = Join-Path $PSScriptRoot "xterminal-limit.js"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js 18 or newer is required."
}
if (-not (Test-Path -LiteralPath $asar -PathType Leaf)) {
    throw "app.asar was not found: $asar"
}

& node $tool inspect --asar $asar
exit $LASTEXITCODE
