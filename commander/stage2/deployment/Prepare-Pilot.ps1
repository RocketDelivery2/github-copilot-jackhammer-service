# Draft only. Elevated provisioning administrator verifies deployment; future operator approval is separate.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash,[Parameter(Mandatory=$true)][string]$ConfigFile)
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'RecoveryPolicy.ps1')
Assert-Administrator; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
$ManifestHash=$ManifestHash.ToLowerInvariant(); $layout=Assert-Manifest $Root $ManifestHash; Assert-Accounts $layout; Assert-DeploymentAcl $Root $layout
if ($layout.logonMode -ceq 'shared-lab') { throw 'SHARED_LAB_PILOT_PROHIBITED' }
Assert-RecoveryReady $Root $ManifestHash $layout
Assert-PolicyAcl (Join-Path $Root 'qualification.json') $false @() (Get-RoleSids $layout)
Assert-LocalPath $ConfigFile
Confirm-Exact "PREPARE DRAFT ONLY JH075 $($layout.id) $ManifestHash"
$out=Invoke-NodeChecked $Root @((Join-Path $Root 'trusted\app\deployment\preflight.mjs'),'--prepare',$Root,$ManifestHash,$ConfigFile)
$draft=($out -join "`n") | ConvertFrom-Json
if ($draft.status -cne 'DRAFT_NOT_AUTHORIZED' -or $draft.approvalCreated -ne $false -or $draft.liveExecution -cne 'SEALED') { throw 'Draft status invalid.' }
foreach ($f in @($draft.bindingsFile,$draft.planFile,$draft.receiptFile)) { Set-PolicyAcl $f $false @($layout.identities.operator) @($layout.identities.commander,$layout.identities.copilot) }
Write-Host ($out -join "`n"); Write-Host 'Do not create an approval object or edit seals. The draft expires in 15 minutes; this release cannot execute it.'
