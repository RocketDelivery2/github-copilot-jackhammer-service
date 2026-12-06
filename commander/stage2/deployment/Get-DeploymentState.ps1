# Read-only recovery inventory. Never prints credential contents or changes accounts.
param([Parameter(Mandatory=$true)][string]$Root)
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Administrator; Assert-Root $Root
foreach ($f in Get-ChildItem -LiteralPath $Root -File) {
    if ($f.Name -match '^(intent|account-(intent|created)-(operator|commander|copilot)|layout|manifest|qualification)\.json$') { Write-Host "$($f.Name) $($f.Length) bytes SHA256=$(Get-Sha $f.FullName)" }
    if ($f.Name -match '^account-(intent|created)-(operator|commander|copilot)\.json$') { $r=Read-BoundedJson $f.FullName; $r | ConvertTo-Json -Compress }
}
Write-Host 'RECOVERY_READ_ONLY. No replay, deletion, account changes or credential access. Review RECOVERY.md.'
