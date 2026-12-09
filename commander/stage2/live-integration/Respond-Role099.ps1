# Invoke manually from the existing standard role session. Never request a password here.
param([Parameter(Mandatory=$true)][ValidatePattern('^jh099-[a-f0-9]{32}$')][string]$Pipe,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Challenge,[Parameter(Mandatory=$true)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$ExpectedSid,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$SourceHash)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or -not [Environment]::Is64BitProcess) { throw 'Use Windows PowerShell 5.1 x64.' }
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
try { if ($id.User.Value -cne $ExpectedSid -or -not $id.IsAuthenticated) { throw 'Wrong role session.' } } finally { $id.Dispose() }
$source=Join-Path $PSScriptRoot 'RolePipe099.cs'
if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $SourceHash) { throw 'Role probe source drift.' }
Add-Type -Path $source -ReferencedAssemblies @('System.dll','System.Core.dll','System.Security.dll') -ErrorAction Stop
[RolePipe099]::Respond($Pipe,$Challenge,$ExpectedSid)
Write-Host 'ROLE_PROOF_SENT_ONLY. Server observation required. Live execution SEALED.'
