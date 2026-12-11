param([Parameter(Mandatory=$true)][ValidateSet('protect','unprotect')][string]$Mode)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $stdin = [Console]::In.ReadToEnd()
  $entropy = [Text.Encoding]::UTF8.GetBytes('tony.ai Gmail refresh token v1')
  if ($Mode -eq 'protect') {
    $plain = [Text.Encoding]::UTF8.GetBytes($stdin)
    $protected = [Security.Cryptography.ProtectedData]::Protect($plain, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Convert]::ToBase64String($protected))
  } else {
    $protected = [Convert]::FromBase64String($stdin.Trim())
    $plain = [Security.Cryptography.ProtectedData]::Unprotect($protected, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))
  }
} catch {
  [Console]::Error.Write($_.Exception.Message)
  exit 1
}
