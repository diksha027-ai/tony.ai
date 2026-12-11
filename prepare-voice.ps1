$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$venvPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
  throw 'Run .\setup-voice.ps1 first to install the local voice dependencies.'
}
& $venvPython .\voice_local.py --prepare
if ($LASTEXITCODE -ne 0) { throw 'XTTS-v2 model preparation failed.' }
