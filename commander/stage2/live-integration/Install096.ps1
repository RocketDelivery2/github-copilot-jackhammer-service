param([Parameter(Mandatory=$true)][string]$PriorStage,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseHash)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$release=Split-Path -Parent $PSScriptRoot
. (Join-Path $release 'five-role-kit\deployment\Common.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
$stage=Split-Path -Parent $release
Assert-PolicyAcl $stage $true
Assert-Pin (Join-Path $stage 'release.zip') $ReleaseHash
& (Join-Path $PSScriptRoot 'Install092.ps1') -PriorStage $PriorStage
$c=Read-BoundedJson (Join-Path $PriorStage 'offline-complete.json')
$f=$c.fiveRole; $layout=Assert-Manifest $f.Root $f.ManifestHash
Assert-Accounts $layout; Assert-DeploymentAcl $f.Root $layout
$nodeHash='119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af'
Assert-Pin (Join-Path $f.Root 'trusted\runtime\node.exe') $nodeHash
$helper=Join-Path $f.Root 'trusted\runtime\JobRunner.exe'
$evidence=Join-Path $stage 'v092-evidence.json'
$e=Read-BoundedJson $evidence
Assert-Pin $helper $e.runtimes.'JobRunner.exe'
# Invoke-NodeChecked is inherited offline supervision, not a qualified live process-tree boundary.
$fixture=Join-Path $stage 'fixture096'
$result=Invoke-NodeChecked $f.Root @((Join-Path $PSScriptRoot 'run096.mjs'),'fixture',$evidence,$fixture,$ReleaseHash,$nodeHash,$helper)
if ($result.Trim() -cne 'V096_OFFLINE_BROKER_COMPLETE') { throw 'Broker fixture failed; preserve stage.' }
$r=Read-BoundedJson (Join-Path $fixture 'completion096.json')
if ($r.status -cne 'V096_OFFLINE_BROKER_COMPLETE' -or $r.completed -ne 8 -or $r.attempts -ne 8 -or $r.terminationConfirmed -ne 8 -or $r.held -ne 0 -or $r.spent -ne 22100 -or $r.actualApiCalls -ne 0 -or $r.liveExecution -cne 'SEALED' -or $r.recovery -cne 'COMPLETE_NO_REPLAY' -or $r.auditHead -cnotmatch '^[a-f0-9]{64}$' -or $r.runId -cnotmatch '^[a-f0-9-]{36}$') { throw 'Completion evidence invalid.' }
$recovery=Invoke-NodeChecked $f.Root @((Join-Path $PSScriptRoot 'run096.mjs'),'inspect',$fixture,$r.runId,$r.auditHead)
$v=$recovery | ConvertFrom-Json
if ($v.status -cne 'COMPLETE_NO_REPLAY' -or $v.auditHead -cne $r.auditHead -or $v.completed -ne 8 -or $v.held -ne 0 -or $v.spent -ne 22100 -or $v.liveExecution -cne 'SEALED') { throw 'Authenticated fixture recovery failed.' }
Write-Host 'V096_AUTHENTICATED_FIXTURE_RECOVERY_PASS'
Write-Host "BROKER_FIXTURE=$fixture"
Write-Host "AUDIT_HEAD=$($r.auditHead)"
Write-Host "DASHBOARD=$(Join-Path (Join-Path $fixture $r.runId) 'dashboard096.html')"
Write-Host 'V096_OFFLINE_INSTALL_COMPLETE. Live execution SEALED.'
