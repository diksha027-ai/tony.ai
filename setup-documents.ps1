$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Test-Path -LiteralPath '.venv\Scripts\python.exe')) {
  python -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the project virtual environment.' }
}

$venvPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
& $venvPython -m pip install -r requirements-documents.txt
if ($LASTEXITCODE -ne 0) { throw 'Document reader installation failed. Check your network connection and run the script again.' }
Write-Host 'PDF document support is installed. Office OpenXML and text formats use Python standard-library extraction.'
