param([Parameter(Mandatory=$true)][string]$PriorStage,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseHash)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$release=Split-Path -Parent $PSScriptRoot
. (Join-Path $release 'five-role-kit\deployment\Common.ps1')
. (Join-Path $PSScriptRoot 'JobNode097.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
$stage=Split-Path -Parent $release; Assert-PolicyAcl $stage $true; Assert-Pin (Join-Path $stage 'release.zip') $ReleaseHash
& (Join-Path $PSScriptRoot 'Install092.ps1') -PriorStage $PriorStage
$c=Read-BoundedJson (Join-Path $PriorStage 'offline-complete.json'); $f=$c.fiveRole; $layout=Assert-Manifest $f.Root $f.ManifestHash
Assert-Accounts $layout; Assert-DeploymentAcl $f.Root $layout
$node=Join-Path $f.Root 'trusted\runtime\node.exe'; $nodeHash='119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af'
$helper=Join-Path $f.Root 'trusted\runtime\JobRunner.exe'; $evidence=Join-Path $stage 'v092-evidence.json'; $e=Read-BoundedJson $evidence
$helperHash=$e.runtimes.'JobRunner.exe'; $fixture=Join-Path $stage 'fixture097'; $anchor=Join-Path $stage 'authority097'
$result=Invoke-JobNode097 $node $nodeHash $helper $helperHash $stage @((Join-Path $PSScriptRoot 'run097.mjs'),'fixture',$evidence,$fixture,$anchor,$ReleaseHash,$nodeHash,$helper)
if ($result.Trim() -cne 'V097_OFFLINE_TRUST_COMPLETE') { throw 'Trust fixture blocked; preserve stage.' }
$r=Read-BoundedJson (Join-Path $fixture 'completion097.json')
if ($r.status -cne 'V097_OFFLINE_TRUST_COMPLETE' -or $r.completed -ne 8 -or $r.attempts -ne 8 -or $r.terminationConfirmed -ne 8 -or $r.held -ne 0 -or $r.spent -ne 22100 -or $r.actualApiCalls -ne 0 -or $r.liveExecution -cne 'SEALED' -or $r.anchorStatus -cne 'SIGNED_TERMINAL_VERIFIED' -or $r.jobProbe -cne 'NESTED_JOB_TIMEOUT_REPORTED_EMPTY' -or $r.auditHead -cnotmatch '^[a-f0-9]{64}$') { throw 'Trust completion invalid.' }
$recovery=Invoke-JobNode097 $node $nodeHash $helper $helperHash $stage @((Join-Path $PSScriptRoot 'run097.mjs'),'inspect',$fixture,$anchor,$r.authorityPin)
$v=$recovery | ConvertFrom-Json
if ($v.status -cne 'COMPLETE_NO_REPLAY' -or $v.auditHead -cne $r.auditHead -or $v.anchorStatus -cne 'SIGNED_TERMINAL_VERIFIED' -or $v.completed -ne 8 -or $v.held -ne 0 -or $v.spent -ne 22100 -or $v.actualApiCalls -ne 0 -or $v.liveExecution -cne 'SEALED') { throw 'Independent recovery process failed.' }
Write-Host 'V097_SIGNED_ANCHOR_RECOVERY_PASS'
Write-Host 'V097_OFFLINE_INSTALL_COMPLETE. Live execution SEALED.'
Write-Host "FIXTURE=$fixture"; Write-Host "AUTHORITY_STORE=$anchor"; Write-Host "AUDIT_HEAD=$($r.auditHead)"; Write-Host "DASHBOARD=$(Join-Path $fixture 'dashboard097.html')"
