# Manual one-role observation; no alternate-logon password access and no live credential use.
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestHash,[Parameter(Mandatory=$true)][ValidateSet('operator','commander','copilot','codex','reviewer')][string]$Role,[Parameter(Mandatory=$true)][string]$Kit,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseManifestHash)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$release=Split-Path -Parent $PSScriptRoot; . (Join-Path $release 'five-role-kit\deployment\Common.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
$stage=Split-Path -Parent $release; Assert-PolicyAcl $stage $true
Assert-Pin (Join-Path $release 'release-manifest.json') $ReleaseManifestHash
$manifest=Read-BoundedJson (Join-Path $release 'release-manifest.json')
$layout=Assert-Manifest $Root $ManifestHash; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop; Assert-Accounts $layout; Assert-DeploymentAcl $Root $layout
if ((Split-Path -Parent $Kit) -ne (Get-ProgramDataRoot) -or (Split-Path -Leaf $Kit) -cnotmatch '^JackhammerCommanderStage2-RoleProbe-[a-f0-9]{32}$') { throw 'Invalid role kit.' }
Assert-PolicyAcl $Kit $true @() (Get-RoleSids $layout)
foreach ($name in @('RolePipe099.cs','Respond-Role099.ps1')) {
 $entries=@($manifest.files | Where-Object {$_.path -ceq "live-integration/$name"}); if ($entries.Count -ne 1) { throw 'Missing role probe manifest pin.' }
 Assert-PolicyAcl (Join-Path $Kit $name) $false @() (Get-RoleSids $layout); Assert-Pin (Join-Path $Kit $name) $entries[0].hash
}
$source=Join-Path $Kit 'RolePipe099.cs'; $sourceHash=Get-Sha $source
Add-Type -Path $source -ReferencedAssemblies @('System.dll','System.Core.dll','System.Security.dll') -ErrorAction Stop
$pipe='jh099-'+[guid]::NewGuid().ToString('N'); $bytes=New-Object byte[] 32; $rng=[Security.Cryptography.RandomNumberGenerator]::Create(); try {$rng.GetBytes($bytes)} finally {$rng.Dispose()}; $challenge=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant(); $sid=$layout.identities.$Role
$client=Join-Path $Kit 'Respond-Role099.ps1'; $clientHash=Get-Sha $client
Write-Host "ROLE=$Role SID=$sid CLIENT_SHA256=$clientHash"
Write-Host "In the existing role session, verify the client SHA-256 and run within 120 seconds:"
Write-Host "& '$client' -Pipe '$pipe' -Challenge '$challenge' -ExpectedSid '$sid' -SourceHash '$sourceHash'"
$pub=[RolePipe099]::Observe($pipe,$challenge,$sid)
$file=Join-Path $stage ("role099-$Role-"+$pipe.Substring(6)+'.json')
Write-NewJson $file @{schema=1;mode='WINDOWS_PIPE_TOKEN_OBSERVATION_ONLY';role=$Role;sid=$sid;manifestHash=$ManifestHash;releaseManifestHash=$ReleaseManifestHash;challenge=$challenge;pipe=$pipe;publicKeyDigest=$pub;authenticated=$true;administrator=$false;syntheticProofVerified=$true;dpapiCustodyIndependentlyVerified=$false;liveExecution='SEALED'}
Set-PolicyAcl $file $false
Write-Host "ROLE_OBSERVATION=$file SHA256=$(Get-Sha $file)"
