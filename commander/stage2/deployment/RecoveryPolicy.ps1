# Recovery is limited to a single, known pre-script operator failure. No replay of incomplete qualification.
function Get-RecoveryPayload([string]$OldId,[string]$OldHash,[string]$FailedRun,[string]$FailureHash,[string]$NewId,[string]$NewHash,[string]$SourceHash) {
    foreach ($id in @($OldId,$FailedRun,$NewId)) { if ($id -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid recovery ID.' } }
    foreach ($hash in @($OldHash,$FailureHash,$NewHash,$SourceHash)) { if ($hash -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid recovery hash.' } }
    if ($OldId -ceq $NewId) { throw 'Recovery requires a distinct deployment.' }
    return "RECOVER JH075 $OldId $OldHash $FailedRun $FailureHash $NewId $NewHash $SourceHash"
}
function Assert-RecoveryReady([string]$Root,[string]$ManifestHash,$Layout) {
    if ($null -eq $Layout.recovery) { if ($Layout.accountOriginId -cne $Layout.id) { throw 'Account origin drift.' }; return }
    $origin=Join-Path (Get-ProgramDataRoot) ('JackhammerCommanderStage2-Deployment-'+$Layout.accountOriginId)
    $r=$Layout.recovery
    $payload=Get-RecoveryPayload $Layout.accountOriginId $r.oldManifestHash $r.failedRunId $r.failureHash $Layout.id $ManifestHash $r.sourceManifestHash
    $receipt=Join-Path $Root 'admin-evidence\recovery-approved.json'
    Assert-PolicyAcl $receipt $false
    $a=Read-BoundedJson $receipt
    if ($a.schema -ne 1 -or $a.status -cne 'RECOVERY_READY' -or $a.payload -cne $payload -or $a.approvalDigest -cne (Get-ApprovalDigest $payload)) { throw 'Recovery approval binding invalid.' }
    Assert-Root $origin
    Assert-PolicyAcl (Join-Path $origin 'admin-evidence') $true
    $claim=Join-Path $origin ('admin-evidence\recovery-claim-'+$r.failedRunId+'.json')
    Assert-PolicyAcl $claim $false; Assert-Pin $claim $a.claimHash
    $c=Read-BoundedJson $claim
    if ($c.schema -ne 1 -or $c.payload -cne $payload -or $c.approvalDigest -cne $a.approvalDigest -or $c.status -cne 'RECOVERY_CLAIMED') { throw 'Recovery claim mismatch.' }
    Assert-Pin (Join-Path $origin 'manifest.json') $r.oldManifestHash
    Assert-Pin (Join-Path $origin ('admin-evidence\'+$r.failedRunId+'-operator-seed.json')) $r.failureHash
}
function Assert-EmptyDirectory([string]$Path) {
    Assert-LocalPath $Path
    if (-not [IO.Directory]::Exists($Path) -or @([IO.Directory]::GetFileSystemEntries($Path)).Count -ne 0) { throw "Expected empty directory; no data will be copied or removed: $Path" }
}
function Assert-RoleQuiescence($Layout,[string]$OldRoot) {
    # Corroborate the recorded normal JobRunner exit (active job count drained). This is not a hostile-host process proof.
    $sids=Get-RoleSids $Layout
    foreach ($sid in $sids) {
        if ($sid -cnotmatch '^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$') { throw 'Invalid account SID.' }
        $accounts=@(Get-CimInstance -ClassName Win32_UserAccount -Filter "SID = '$sid'" -ErrorAction Stop)
        if ($accounts.Count -ne 1 -or -not $accounts[0].LocalAccount) { throw 'Local account lookup ambiguous.' }
        if (@(Get-CimAssociatedInstance -InputObject $accounts[0] -Association Win32_LoggedOnUser -ResultClassName Win32_LogonSession -ErrorAction Stop).Count -ne 0) { throw 'Dedicated account still has a logon session. Sign out normally; do not terminate automatically.' }
        if (@(Get-CimInstance -ClassName Win32_UserProfile -Filter "SID = '$sid'" -ErrorAction Stop | Where-Object { $_.Loaded }).Count -ne 0) { throw 'Dedicated user profile still loaded; recovery blocked.' }
    }
    foreach ($proc in Get-CimInstance -ClassName Win32_Process -ErrorAction Stop) {
        if (($proc.ExecutablePath -and $proc.ExecutablePath.StartsWith($OldRoot+'\',[StringComparison]::OrdinalIgnoreCase)) -or ($proc.CommandLine -and $proc.CommandLine.IndexOf($OldRoot,[StringComparison]::OrdinalIgnoreCase) -ge 0)) { throw 'Potential original deployment process remains. Close diagnostic sessions normally and investigate; no automatic termination.' }
    }
}
function Assert-EarlyFailure([string]$Root,[string]$RunId,[string]$FailureHash,$Layout) {
    if ($RunId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid failed run ID.' }
    if (Test-Path -LiteralPath (Join-Path $Root 'qualification.json')) { throw 'Completed qualification cannot be recovered by this procedure.' }
    $q=Join-Path $Root ('qualification\'+$RunId); $all=Get-RoleSids $Layout
    Assert-PolicyAcl $q $true @() $all
    $entries=@(Get-ChildItem -LiteralPath (Join-Path $Root 'qualification') -Force)
    if ($entries.Count -ne 1 -or $entries[0].Name -cne $RunId) { throw 'Unexpected qualification history.' }
    $dirs=@(Get-ChildItem -LiteralPath $q -Force)
    if ($dirs.Count -ne 4 -or @($dirs | Where-Object { -not $_.PSIsContainer -or $_.Name -cnotin @('shared','operator','commander','copilot') }).Count -ne 0) { throw 'Unexpected failed-run inventory.' }
    foreach ($role in $script:Roles) {
        $dir=Join-Path $q $role; Assert-PolicyAcl $dir $true @($Layout.identities.$role); Assert-EmptyDirectory $dir
        $roleHomePath=Join-Path (Get-RolePath $Root $role) 'home'; Assert-EmptyDirectory $roleHomePath
        if ($role -ne 'operator') {
            foreach ($rel in @('vault','mailbox\inbox','mailbox\outbox')) { Assert-EmptyDirectory (Join-Path (Get-RolePath $Root $role) $rel) }
        }
    }
    Assert-EmptyDirectory (Join-Path $Root 'config')
    $shared=Join-Path $q 'shared'; Assert-PolicyAcl $shared $true @() $all
    if (@(Get-ChildItem -LiteralPath $shared -Force).Count -ne 4) { throw 'Unexpected shared fixture inventory.' }
    foreach ($role in @('commander','copilot')) {
        $in=Join-Path $shared ($role+'-inbox.txt'); $out=Join-Path $shared ($role+'-outbox.txt')
        Assert-PolicyAcl $in $false @($Layout.identities.operator) @($Layout.identities.$role)
        Assert-PolicyAcl $out $false @($Layout.identities.$role) @($Layout.identities.operator)
        if ((Get-Item -LiteralPath $in).Length -ne 11 -or (Get-Item -LiteralPath $out).Length -ne 12 -or [IO.File]::ReadAllText($in) -cne 'JH071-INBOX' -or [IO.File]::ReadAllText($out) -cne 'JH071-OUTBOX') { throw 'Unexpected original fixture bytes.' }
    }
    $admin=Join-Path $Root 'admin-evidence'; $file=Join-Path $admin ($RunId+'-operator-seed.json')
    $files=@(Get-ChildItem -LiteralPath $admin -Force)
    if ($files.Count -ne 1 -or $files[0].FullName -cne $file) { throw 'Unexpected administrator evidence or prior recovery claim.' }
    Assert-Pin $file $FailureHash; $e=Read-BoundedJson $file
    if ($e.schema -ne 1 -or $e.role -cne 'operator' -or $e.phase -cne 'seed' -or $e.exitCode -ne 1 -or $e.stdout -cne '' -or $e.stderr -notmatch 'RolePr\s*obe\.ps1' -or $e.stderr -notmatch 'running scripts is disabled on this system' -or $e.stderr -notmatch 'FullyQualifiedErrorId\s*:\s*UnauthorizedAccess') { throw 'Not the supported early execution-policy failure. No generic replay.' }
    Assert-RoleQuiescence $Layout $Root
}
