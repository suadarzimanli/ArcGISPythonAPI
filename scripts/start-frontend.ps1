# Start the React frontend on port 5173 (proxies /api to backend :8010).
$ErrorActionPreference = "Stop"
Set-Location (Join-Path (Split-Path $PSScriptRoot -Parent) "frontend")

if (-not (Test-Path ".\node_modules")) {
    Write-Host "Installing npm dependencies..."
    npm install
}

Write-Host "Starting frontend at http://localhost:5173 ..."
npm run dev -- --host --port 5173
