param([Parameter(Mandatory=$true)][string]$PriorStage)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$release=Split-Path -Parent $PSScriptRoot
. (Join-Path $release 'five-role-kit\deployment\Common.ps1')
. (Join-Path $PSScriptRoot 'JobNode097.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
if ((Split-Path -Parent $PriorStage) -ne (Get-ProgramDataRoot) -or (Split-Path -Leaf $PriorStage) -cnotmatch '^JackhammerCommanderStage2-Orchestration-[a-f0-9]{32}$') { throw 'Invalid prior stage' }
Assert-PolicyAcl $PriorStage $true
Assert-Pin (Join-Path $PriorStage 'release.zip') 'e7c337d33740f1527ba8096ef1571ea7ae73076976dcf6934b7ac6816e0e9688'
Assert-Pin (Join-Path $PriorStage 'Jackhammer-Commander-Stage2-v0.9.1\release-manifest.json') '12d3f653d5efccedbeaf69c5be605e6f5eb4a41b03f3cd4351759d8981299cd4'
$rfile=Join-Path $PriorStage 'offline-install.json'; $cfile=Join-Path $PriorStage 'offline-complete.json'
Assert-PolicyAcl $rfile $false; Assert-PolicyAcl $cfile $false
$r=Read-BoundedJson $rfile; $c=Read-BoundedJson $cfile
if ($r.status -cne 'OFFLINE_INSTALL_APPROVED' -or $r.releaseHash -cne 'e7c337d33740f1527ba8096ef1571ea7ae73076976dcf6934b7ac6816e0e9688' -or $r.liveExecution -cne 'SEALED' -or $c.status -cne 'OFFLINE_INSTALL_COMPLETE' -or $c.receiptHash -cne (Get-Sha $rfile) -or $c.liveExecution -cne 'SEALED') { throw 'Prior completion invalid' }
$p=$r.previous090; Assert-PolicyAcl $p.Root $true
Assert-Pin (Join-Path $p.Root 'release.zip') 'd83f607c894b6874b381b11a991e035981804f259fc5eed4f4e061c220a03c5c'
foreach ($n in @('offline-install.json','offline-complete.json')) { Assert-PolicyAcl (Join-Path $p.Root $n) $false }
Assert-Pin (Join-Path $p.Root 'offline-install.json') $p.ReceiptHash
Assert-Pin (Join-Path $p.Root 'offline-complete.json') $p.CompleteHash
$f=$c.fiveRole; $layout=Assert-Manifest $f.Root $f.ManifestHash
Assert-Accounts $layout; Assert-DeploymentAcl $f.Root $layout
$qfile=Join-Path $f.Root 'qualification.json'; Assert-Pin $qfile $f.QualificationHash; Assert-PolicyAcl $qfile $false @() (Get-RoleSids $layout)
$q=Read-BoundedJson $qfile
if ($q.runId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid qualification run' }
foreach ($role in $script:Roles) { Assert-PolicyAcl (Join-Path $f.Root "admin-evidence\$($q.runId)-$role-report.json") $false }
foreach ($role in @('commander','copilot','codex','reviewer')) { foreach ($kind in @('claim','receipt')) { Assert-PolicyAcl (Join-Path $f.Root "admin-evidence\stage-$role-fixture-$kind.json") $false } }
$node=Join-Path $f.Root 'trusted\runtime\node.exe'; Assert-Pin $node '119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af'
# Use a sanitized child environment and existing bounded native probe.
$out=Join-Path (Split-Path -Parent $release) 'v092-evidence.json'
$m=Read-BoundedJson (Join-Path $f.Root 'manifest.json')
$helpers=@($m.files | Where-Object {$_.path -ceq 'trusted/runtime/JobRunner.exe'})
if ($helpers.Count -ne 1) { throw 'Native helper pin missing.' }
$helper=Join-Path $f.Root 'trusted\runtime\JobRunner.exe'
$result=Invoke-JobNode097 $node '119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af' $helper $helpers[0].hash (Split-Path -Parent $release) @((Join-Path $PSScriptRoot 'verify092.mjs'),$PriorStage,$out)
if ($result.Trim() -cne "V092_PRIOR_EVIDENCE_PINS_PASS") { throw "Evidence verification failed" }
Write-Host "V092_EVIDENCE=$out"
Write-Host 'V092_OFFLINE_EVIDENCE_INSTALL_COMPLETE. Live execution SEALED.'
