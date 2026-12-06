param([Parameter(Mandatory=$true)][string]$PriorStage)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
& (Join-Path $PSScriptRoot 'Install092.ps1') -PriorStage $PriorStage
$release=Split-Path -Parent $PSScriptRoot
. (Join-Path $release 'five-role-kit\deployment\Common.ps1')
$stage=Split-Path -Parent $release
$c=Read-BoundedJson (Join-Path $PriorStage 'offline-complete.json')
$f=$c.fiveRole
$layout=Assert-Manifest $f.Root $f.ManifestHash
Assert-Accounts $layout; Assert-DeploymentAcl $f.Root $layout
Assert-Pin (Join-Path $f.Root 'trusted\runtime\node.exe') '119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af'
$result=Invoke-NodeChecked $f.Root @((Join-Path $PSScriptRoot 'run095.mjs'),(Join-Path $stage 'v092-evidence.json'),(Join-Path $stage 'fixture095'))
if ($result.Trim() -cne 'V095_OFFLINE_FIXTURE_COMPLETE') { throw 'Integrated fixture failed.' }
Write-Host 'V095_OFFLINE_INSTALL_COMPLETE. Live execution SEALED.'
