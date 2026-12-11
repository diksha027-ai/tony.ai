$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$pythonVersionText = python --version 2>&1
if ($pythonVersionText -notmatch 'Python\s+3\.(1[0-4])(?:\.|$)') {
  throw "Coqui XTTS setup needs Python 3.10 through 3.14. Found: $pythonVersionText"
}

if (-not (Test-Path -LiteralPath '.venv\Scripts\python.exe')) {
  python -m venv .venv
}

$venvPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
& $venvPython -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw 'Could not update pip in the project virtual environment.' }
& $venvPython -m pip install -r requirements-voice.txt
if ($LASTEXITCODE -ne 0) { throw 'Voice dependency installation failed. Check the Python version and network connection, then run this script again.' }
Write-Host 'Voice dependencies are installed. Run .\prepare-voice.ps1 once to download XTTS-v2, then start Tony with npm start.'
