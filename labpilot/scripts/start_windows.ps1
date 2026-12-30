param(
    [Parameter(Mandatory = $true)]
    [string]$AllowedRoot,

    [string]$StateDir = "$PSScriptRoot\..\.labpilot\state",

    [string]$Python = "$PSScriptRoot\..\.venv\Scripts\python.exe"
)

$ErrorActionPreference = "Stop"

$resolvedRoot = (Resolve-Path -LiteralPath $AllowedRoot).Path
$resolvedPython = (Resolve-Path -LiteralPath $Python).Path
$resolvedState = [System.IO.Path]::GetFullPath($StateDir)

$env:LABPILOT_STATE_DIR = $resolvedState
$env:LABPILOT_ALLOWED_ROOTS = ConvertTo-Json -Compress @($resolvedRoot)
$env:LABPILOT_ALLOWED_PYTHONS = ConvertTo-Json -Compress @($resolvedPython)

Write-Host "LabPilot API: http://127.0.0.1:8080/api/v1"
Write-Host "Allowed project root: $resolvedRoot"
Write-Host "State directory: $resolvedState"

& $resolvedPython -m uvicorn app.main:app `
    --app-dir "$PSScriptRoot\..\services\api" `
    --host 127.0.0.1 `
    --port 8080
