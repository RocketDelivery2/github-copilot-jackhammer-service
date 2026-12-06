# Read-only local token probe. Run from an independently trusted read-only script
# location in an existing role session. Output is not a signed host attestation.
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestHash,[Parameter(Mandatory=$true)][ValidateSet('operator','commander','codex','copilot','reviewer')][string]$Role,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Challenge)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'five-role-kit\deployment\Common.ps1')
Assert-Host; Assert-DeploymentExecutionPolicy; Assert-Ancestors
$layout=Assert-Manifest $Root $ManifestHash
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
try {
 $actual=$id.User.Value; $principal=[Security.Principal.WindowsPrincipal]::new($id)
 if ($actual -cne $layout.identities.$Role -or -not $id.IsAuthenticated -or $id.IsAnonymous -or $id.IsSystem -or $id.IsGuest -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or @($id.Groups | Where-Object {$_.Value -eq 'S-1-5-32-544'}).Count -ne 0) { throw 'Role token mismatch or privileged token.' }
 if (@(Get-RoleSids $layout | Select-Object -Unique).Count -ne 5) { throw 'Role identities not distinct.' }
 [pscustomobject]@{schema=1;mode='LOCAL_TOKEN_OBSERVATION_ONLY';role=$Role;sid=$actual;manifestHash=$ManifestHash;challenge=$Challenge;authenticated=$true;administrator=$false;liveExecution='SEALED'} | ConvertTo-Json -Compress
} finally { $id.Dispose() }
