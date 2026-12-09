# Stage a new protected tree using the original accounts; original files never replaced.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$OldRoot,[Parameter(Mandatory=$true)][string]$OldManifestHash,[Parameter(Mandatory=$true)][string]$FailedRunId,[Parameter(Mandatory=$true)][string]$FailureHash,[Parameter(Mandatory=$true)][string]$SourceManifestSha256)
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'RecoveryPolicy.ps1')
Assert-Administrator; Assert-Ancestors; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
$OldManifestHash=$OldManifestHash.ToLowerInvariant(); $FailureHash=$FailureHash.ToLowerInvariant(); $SourceManifestSha256=$SourceManifestSha256.ToLowerInvariant()
$old=Assert-Manifest $OldRoot $OldManifestHash '0.7.1'; Assert-Accounts $old; Assert-DeploymentAcl $OldRoot $old
$null=Invoke-NodeChecked $OldRoot @((Join-Path $OldRoot 'trusted\app\deployment\preflight.mjs'),'--verify',$OldRoot,$OldManifestHash)
foreach ($r in $script:Roles) {
    $record=Join-Path $OldRoot ("account-created-$r.json"); Assert-PolicyAcl $record $false
    $rec=Read-BoundedJson $record
    if ($rec.role -cne $r -or $rec.name -cne $old.accounts.$r -or $rec.sid -cne $old.identities.$r) { throw 'Original account creation record mismatch.' }
}
Assert-EarlyFailure $OldRoot $FailedRunId $FailureHash $old
$sourceRoot=Split-Path -Parent $PSScriptRoot; $sourceManifest=Join-Path $PSScriptRoot 'source-manifest.json'
Assert-Pin $sourceManifest $SourceManifestSha256; $spec=Read-BoundedJson $sourceManifest
if ($spec.schema -ne 1 -or $spec.release -cne '0.7.5' -or @($spec.files).Count -lt 42 -or @($spec.files).Count -gt 300) { throw 'Invalid release inventory.' }
$entries=@{}; foreach ($f in $spec.files) {
    if ($f.path -cnotmatch '^(src|bridge|production|deployment|native)/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(mjs|json|ps1|md|cs)$' -or $entries.ContainsKey($f.path) -or $f.path -eq 'deployment/source-manifest.json') { throw 'Unsafe source entry.' }
    $entries[$f.path]=$f.hash; Assert-Pin (Join-Path $sourceRoot ($f.path.Replace('/','\'))) $f.hash
}
foreach ($n in @('Common.ps1','RecoveryPolicy.ps1','Recover-Deployment.ps1','Test-Deployment.ps1','Invoke-ControlledRole.ps1','RoleProbe.ps1')) { if (-not $entries.ContainsKey('deployment/'+$n)) { throw 'Missing recovery source.' }; Assert-LocalScript (Join-Path $PSScriptRoot $n) }
$oldInventory=Read-BoundedJson (Join-Path $OldRoot 'manifest.json'); $pins=@{}; foreach ($f in $oldInventory.files) { $pins[$f.path]=$f.hash }
# Native helpers are unchanged; preserve their exact, previously provisioned binary bytes.
foreach ($n in @('JobRunner','IdentityVault')) { if ($entries['native/'+$n+'.cs'] -cne $pins['trusted/app/native/'+$n+'.cs']) { throw 'Native source changed; this recovery cannot reuse old helpers.' } }
$id=[Guid]::NewGuid().ToString('N'); $root=Join-Path (Get-ProgramDataRoot) ('JackhammerCommanderStage2-Deployment-'+$id)
$all=Get-RoleSids $old; $sids=$old.identities
$layout=[ordered]@{schema=1;release='0.7.5';id=$id;accountOriginId=$old.id;logonMode='manual-recovery';recovery=[ordered]@{oldManifestHash=$OldManifestHash;failedRunId=$FailedRunId;failureHash=$FailureHash;sourceManifestHash=$SourceManifestSha256};identities=$sids;accounts=$old.accounts;systemPowerShell=$old.systemPowerShell;compiler=$old.compiler;nodeVersion=$old.nodeVersion;copilotVersion=$old.copilotVersion}
$layoutObj=$layout | ConvertTo-Json -Depth 10 | ConvertFrom-Json
try {
    # Pre-approval preparation is admin/SYSTEM-only. No role permissions, account changes or original writes.
    New-PolicyDirectory $root
    foreach ($rel in @('trusted','trusted\app','trusted\runtime','trusted\app\src','trusted\app\bridge','trusted\app\production','trusted\app\deployment','trusted\app\native','admin-evidence')) { New-PolicyDirectory (Join-Path $root $rel) }
    foreach ($rel in @($entries.Keys | Sort-Object)) {
        $from=Join-Path $sourceRoot ($rel.Replace('/','\')); $to=Join-Path $root ('trusted\app\'+$rel.Replace('/','\'))
        Assert-Pin $from $entries[$rel]; [IO.File]::Copy($from,$to,$false); Assert-Pin $to $entries[$rel]; Set-PolicyAcl $to $false
        if ($to.EndsWith('.ps1',[StringComparison]::OrdinalIgnoreCase)) { Assert-LocalScript $to }
    }
    $to=Join-Path $root 'trusted\app\deployment\source-manifest.json'; [IO.File]::Copy($sourceManifest,$to,$false); Assert-Pin $to $SourceManifestSha256; Set-PolicyAcl $to $false
    foreach ($n in @('node.exe','copilot.exe','JobRunner.exe','IdentityVault.exe')) {
        $rel='trusted/runtime/'+$n; $from=Join-Path $OldRoot ($rel.Replace('/','\')); $to=Join-Path $root ($rel.Replace('/','\'))
        Assert-Pin $from $pins[$rel]; [IO.File]::Copy($from,$to,$false); Assert-Pin $to $pins[$rel]; Set-PolicyAcl $to $false
    }
    Write-NewJson (Join-Path $root 'layout.json') $layout; Set-PolicyAcl (Join-Path $root 'layout.json') $false
    $preflight=Join-Path $root 'trusted\app\deployment\preflight.mjs'; $null=Invoke-NodeChecked $root @($preflight,'--manifest',$root)
    $manifest=Join-Path $root 'manifest.json'; Set-PolicyAcl $manifest $false; $hash=Get-Sha $manifest
    $null=Assert-Manifest $root $hash; $null=Invoke-NodeChecked $root @($preflight,'--verify',$root,$hash)
    $payload=Get-RecoveryPayload $old.id $OldManifestHash $FailedRunId $FailureHash $id $hash $SourceManifestSha256
    Write-Host "Original deployment: $OldRoot"; Write-Host "Original manifest: $OldManifestHash"; Write-Host "Failed evidence SHA-256: $FailureHash"
    Write-Host "Prepared administrator-only deployment: $root"; Write-Host "New manifest: $hash"; Write-Host "Existing accounts: $($old.accounts.operator), $($old.accounts.commander), $($old.accounts.copilot)"
    Write-Host 'Approval publishes role-specific access to the NEW tree only and writes a single-use claim alongside original evidence. No accounts or credentials changed; qualification remains separate.'
    $approval=Confirm-BoundApproval 'RECOVER' $payload
    # Revalidate after the human wait. Original evidence may not be deleted, moved or replayed.
    $null=Assert-Manifest $OldRoot $OldManifestHash '0.7.1'; Assert-Accounts $old; Assert-DeploymentAcl $OldRoot $old
    $null=Invoke-NodeChecked $OldRoot @((Join-Path $OldRoot 'trusted\app\deployment\preflight.mjs'),'--verify',$OldRoot,$OldManifestHash)
    Assert-EarlyFailure $OldRoot $FailedRunId $FailureHash $old
    $null=Assert-Manifest $root $hash; $null=Invoke-NodeChecked $root @($preflight,'--verify',$root,$hash)
    $claim=Join-Path $OldRoot ('admin-evidence\recovery-claim-'+$FailedRunId+'.json')
    Write-NewJson $claim @{schema=1;status='RECOVERY_CLAIMED';payload=$payload;approvalDigest=$approval;approvedUtc=[DateTime]::UtcNow.ToString('o');administratorSid=(Get-CurrentSid)}; Set-PolicyAcl $claim $false; $claimHash=Get-Sha $claim
    # Exact original ACL model, applied only to freshly prepared files/directories.
    foreach ($rel in @('trusted','trusted\app','trusted\runtime','trusted\app\src','trusted\app\bridge','trusted\app\production','trusted\app\deployment','trusted\app\native')) { Set-PolicyAcl (Join-Path $root $rel) $true @() $all }
    $m=Read-BoundedJson $manifest; foreach ($f in $m.files) { Set-PolicyAcl (Join-Path $root ($f.path.Replace('/','\'))) $false @() $all }
    Set-PolicyAcl $manifest $false @() $all
    New-PolicyDirectory (Join-Path $root 'roles') @() $all
    foreach ($r in $script:Roles) {
        $roleRoot=Get-RolePath $root $r; $sid=$sids.$r; New-PolicyDirectory $roleRoot @() $all
        New-PolicyDirectory (Join-Path $roleRoot 'home') @($sid)
        if ($r -ne 'operator') {
            New-PolicyDirectory (Join-Path $roleRoot 'vault') @($sid)
            $mail=Join-Path $roleRoot 'mailbox'; New-PolicyDirectory $mail @($sids.operator) @($sid)
            New-PolicyDirectory (Join-Path $mail 'inbox') @($sids.operator) @($sid)
            New-PolicyDirectory (Join-Path $mail 'outbox') @($sid) @($sids.operator)
        }
    }
    New-PolicyDirectory (Join-Path $root 'config') @($sids.operator) @($sids.commander,$sids.copilot)
    New-PolicyDirectory (Join-Path $root 'qualification') @() $all
    $origin=Join-Path $root 'recovery-origin.json'; Write-NewJson $origin @{schema=1;oldRoot=$OldRoot;oldManifestHash=$OldManifestHash;failedRunId=$FailedRunId;failureHash=$FailureHash;accountOriginId=$old.id}; Set-PolicyAcl $origin $false
    Set-PolicyAcl $root $true @() $all
    $null=Assert-Manifest $root $hash; Assert-Accounts $layoutObj; Assert-DeploymentAcl $root $layoutObj
    $null=Invoke-NodeChecked $root @($preflight,'--verify',$root,$hash)
    $receipt=Join-Path $root 'admin-evidence\recovery-approved.json'; Write-NewJson $receipt @{schema=1;status='RECOVERY_READY';payload=$payload;approvalDigest=$approval;claimHash=$claimHash}; Set-PolicyAcl $receipt $false
    Assert-RecoveryReady $root $hash $layoutObj
    Write-Host "DEPLOYMENT_ROOT=$root"; Write-Host "MANIFEST_SHA256=$hash"; Write-Host "OLD_DEPLOYMENT_ROOT=$OldRoot"
    Write-Host 'RECOVERED_NOT_QUALIFIED. Original evidence preserved; no credentials or live approval created. Separate qualification required.'
} catch { Write-Warning "Recovery stopped. Preserve $root and original deployment. No automatic rollback, replay or cleanup; if claim exists, manual recovery review required."; throw }
