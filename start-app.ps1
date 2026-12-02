$ErrorActionPreference = "Stop"

$bundledNode = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"

if (Test-Path -LiteralPath $bundledNode) {
  Write-Host "Starting Individual Stock Analyzer at http://127.0.0.1:5173."
  & $bundledNode server.js
  exit $LASTEXITCODE
}

if (Get-Command node -ErrorAction SilentlyContinue) {
  Write-Host "Starting Individual Stock Analyzer at http://127.0.0.1:5173."
  node server.js
  exit $LASTEXITCODE
}

Write-Error "Node.js was not found. Install Node.js or run this from Codex where the bundled runtime is available."
