# Explicit local operator authorization; synthetic credentials only. No real provider processes.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash)
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'Invoke-ControlledRole.ps1')
. (Join-Path $PSScriptRoot 'LocalLogon.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
$ManifestHash=$ManifestHash.ToLowerInvariant(); $layout=Assert-Manifest $Root $ManifestHash; Assert-Accounts $layout; Assert-DeploymentAcl $Root $layout
if ($layout.logonMode -cne 'generated' -or $null -ne $layout.recovery) { throw 'Fresh generated deployment required.' }
$preflight=Join-Path $Root 'trusted\app\deployment\preflight.mjs'; $null=Invoke-NodeChecked $Root @($preflight,'--verify',$Root,$ManifestHash)
if (Test-Path -LiteralPath (Join-Path $Root 'qualification.json')) { throw 'Qualification already exists. Do not overwrite or reuse a completed deployment.' }
# Refuse previous incomplete probe run. A fresh deployment is the recovery boundary.
if (@(Get-ChildItem -LiteralPath (Join-Path $Root 'qualification') -Force).Count -ne 0) { throw 'Existing qualification evidence. Preserve and quarantine; do not replay.' }
$runId=[Guid]::NewGuid().ToString('N'); $q=Join-Path $Root ('qualification\'+$runId); $all=Get-RoleSids $layout
$null=Confirm-BoundApproval 'QUALIFY' "QUALIFY JH091 $($layout.id) $ManifestHash $runId"
$passwords=@{}; try {
    foreach ($r in $script:Roles) {
        $passwords[$r]=Read-LocalLogonSecret $Root $layout $r
    }
    Write-Host 'Local logon secrets loaded; no provider credentials accessed.'
    New-PolicyDirectory $q @() $all
    New-PolicyDirectory (Join-Path $q 'shared') @() $all
    foreach ($r in $script:Roles) { New-PolicyDirectory (Join-Path $q $r) @($layout.identities.$r) }
    foreach ($r in $script:Roles) {
        $private=Join-Path (Get-RolePath $Root $r) ('home\fixture-'+$runId+'.txt')
        Write-NewBytes $private ([Text.Encoding]::UTF8.GetBytes('JH091-HOME'))
        Set-PolicyAcl $private $false @($layout.identities.$r)
    }
    foreach ($r in @('commander','copilot','codex','reviewer')) {
        $mailbox=Join-Path (Get-RolePath $Root $r) 'mailbox'
        $actualIn=Join-Path $mailbox ('inbox\fixture-'+$runId+'.txt'); $actualOut=Join-Path $mailbox ('outbox\fixture-'+$runId+'.txt')
        Write-NewBytes $actualIn ([Text.Encoding]::UTF8.GetBytes('JH091-INBOX')); Write-NewBytes $actualOut ([Text.Encoding]::UTF8.GetBytes('JH091-OUTBOX'))
        Set-PolicyAcl $actualIn $false @($layout.identities.operator) @($layout.identities.$r); Set-PolicyAcl $actualOut $false @($layout.identities.$r) @($layout.identities.operator)
        $in=Join-Path $q ("shared\$r-inbox.txt"); $out=Join-Path $q ("shared\$r-outbox.txt")
        Write-NewBytes $in ([Text.Encoding]::UTF8.GetBytes('JH091-INBOX')); Write-NewBytes $out ([Text.Encoding]::UTF8.GetBytes('JH091-OUTBOX'))
        Set-PolicyAcl $in $false @($layout.identities.operator) @($layout.identities.$r); Set-PolicyAcl $out $false @($layout.identities.$r) @($layout.identities.operator)
    }
    foreach ($r in $script:Roles) { Invoke-ControlledRole $Root $ManifestHash $layout $r $runId 'policy' $passwords[$r] }
    foreach ($r in $script:Roles) { Invoke-ControlledRole $Root $ManifestHash $layout $r $runId 'seed' $passwords[$r] }
    foreach ($r in @('commander','copilot','codex','reviewer')) {
        $source=Join-Path (Get-RolePath $Root $r) ("vault\fixture-$runId.dpapi"); Assert-LocalPath $source
        $file=Get-Item -LiteralPath $source; if ($file.Length -lt 1 -or $file.Length -gt 16384) { throw 'Invalid canary size.' }
        $copy=Join-Path $q ("shared\$r.dpapi"); [IO.File]::Copy($source,$copy,$false); Assert-Pin $copy (Get-Sha $source); Set-PolicyAcl $copy $false @() $all
    }
    $hashes=[ordered]@{}; $checks=[ordered]@{}
    foreach ($r in $script:Roles) {
        Invoke-ControlledRole $Root $ManifestHash $layout $r $runId 'verify' $passwords[$r]
        $file=Join-Path $q ("$r\verify.json"); $report=Read-BoundedJson $file
        if ($report.schema -ne 1 -or $report.runId -cne $runId -or $report.role -cne $r -or $report.sid -cne $layout.identities.$r -or $report.phase -cne 'verify' -or $report.manifestHash -cne $ManifestHash -or $report.status -cne 'PASS') { throw 'Role report binding failed.' }
        $keys=@('sid','trustedReadOnly','privateHome','vaultAcl','dpapi','mailboxAcl','liveSeal','runtime','adminEvidenceDenied','homeFileAcl','actualMailboxAcl')
        if (@($report.checks.PSObject.Properties).Count -ne $keys.Count) { throw 'Role check inventory failed.' }
        foreach ($k in $keys) { if ($report.checks.$k -isnot [bool] -or -not $report.checks.$k) { throw "Role check failed: $r/$k" } }
        $target=Join-Path $Root ("admin-evidence\$runId-$r-report.json"); $hash=Get-Sha $file; [IO.File]::Copy($file,$target,$false); Assert-Pin $target $hash; Set-PolicyAcl $target $false; $hashes[$r]=$hash; $checks[$r]=$true
        Write-Host "Cross-account role checks passed: $r"
    }
    $null=Assert-Manifest $Root $ManifestHash; Assert-Accounts $layout; Assert-DeploymentAcl $Root $layout
    $status='FIVE_ROLE_FIXTURE_PASS'; $attestation=[ordered]@{schema=1;release='0.9.1';deploymentId=$layout.id;manifestHash=$ManifestHash;identities=$layout.identities;status=$status;tests=$checks;runId=$runId;reportHashes=$hashes}
    $file=Join-Path $Root 'qualification.json'; Write-NewJson $file $attestation; Set-PolicyAcl $file $false @() $all
    Write-Host "$status $runId"; Write-Host 'No real credential decrypted. No inference, repository operation or activation.'
    Write-Host 'Synthetic checks only. Review protected reports before staging any credential.'
} catch { Write-Warning "Qualification blocked; preserve $q and admin-evidence. Do not replay or clean while termination is uncertain."; throw } finally { foreach ($p in $passwords.Values) { $p.Dispose() } }
