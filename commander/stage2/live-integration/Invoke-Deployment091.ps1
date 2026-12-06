# Invoke only from administrator-owned verified staging. No live actions exist.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidateSet('Install','Fixture','Inspect','Watch','Stop','Dashboard','WatchDashboard','Draft','Verify')][string]$Action,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseManifestHash,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseHash,
    [Parameter(Mandatory=$true)][string]$BaselineRoot,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$BaselineManifestHash,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$QualificationHash,
    [ValidatePattern('^[a-f0-9]{32}$')][string]$RunDirectoryId
)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$release=[IO.Path]::GetDirectoryName($PSScriptRoot); $stage=[IO.Path]::GetDirectoryName($release)
. (Join-Path $release 'deployment\Common.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
if ([IO.Path]::GetFileName($release) -cne 'Jackhammer-Commander-Stage2-v0.9.1' -or [IO.Path]::GetDirectoryName($stage) -ne (Get-ProgramDataRoot) -or [IO.Path]::GetFileName($stage) -cnotmatch '^JackhammerCommanderStage2-Orchestration-[a-f0-9]{32}$') { throw 'Expected protected v0.9.1 staging tree.' }
Assert-PolicyAcl $stage $true
Assert-Pin (Join-Path $stage 'release.zip') $ReleaseHash
$inventoryFile=Join-Path $release 'release-manifest.json'; Assert-Pin $inventoryFile $ReleaseManifestHash
$inv=Read-BoundedJson $inventoryFile
if ($inv.schema -ne 1 -or $inv.release -cne '0.9.1' -or @($inv.files).Count -lt 100 -or @($inv.files).Count -gt 300) { throw 'Release inventory invalid.' }
$allowedOwners=@($script:AdminSid,$script:SystemSid,(Get-CurrentSid))
function Assert-StageAccess([string]$File) {
    Assert-LocalPath $File
    $acl=Get-Acl -LiteralPath $File
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowedOwners) { throw "Untrusted staged owner: $File" }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($script:AdminSid,$script:SystemSid)) { throw "Unexpected staged access: $File" }
    }
}
Assert-StageAccess $release; Assert-StageAccess $inventoryFile
$seen=@{}
foreach ($entry in $inv.files) {
    if ($entry.path -cnotmatch '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$' -or $seen.ContainsKey($entry.path)) { throw 'Unsafe release inventory path.' }
    foreach ($part in $entry.path.Split('/')) { if ($part.EndsWith('.') -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw 'Unsafe release path component.' } }
    $seen[$entry.path]=$true; $file=Join-Path $release ($entry.path.Replace('/','\'))
    Assert-StageAccess $file; Assert-Pin $file $entry.hash
    if ((Get-Item -LiteralPath $file).Length -ne $entry.size) { throw 'Release file length drift.' }
}
foreach ($item in @(Get-ChildItem -LiteralPath $release -Recurse -Force)) {
    Assert-StageAccess $item.FullName
    if (-not $item.PSIsContainer -and $item.FullName -ne $inventoryFile -and -not $seen.ContainsKey($item.FullName.Substring($release.Length+1).Replace('\','/'))) { throw 'Unexpected release file.' }
}
Write-Host 'V091_RELEASE_INVENTORY_PASS'
$runtime=Join-Path $stage 'runtime'; $work=Join-Path $stage 'runs'; $tempDir=Join-Path $stage 'temp'; $drafts=Join-Path $stage 'drafts'; $reports=Join-Path $stage 'reports'; $receiptFile=Join-Path $stage 'offline-install.json'; $completeFile=Join-Path $stage 'offline-complete.json'
$node=Join-Path $runtime 'node.exe'; $job=Join-Path $runtime 'JobRunner.exe'; $cli=Join-Path $release 'orchestration\cli.mjs'; $integrationCli=Join-Path $release 'live-integration\cli.mjs'
function Assert-PreviousInstall {
    throw 'PUBLIC_SOURCE_SNAPSHOT_PRIVATE_DEPLOYMENT_BINDING_REQUIRED'
    Assert-PolicyAcl $previousRoot $true
    Assert-Pin (Join-Path $previousRoot 'release.zip') '8d12ec872f5e118c1c82924ef41b462be9a7a4ef0b26a791abfd00cb43f68eb1'
    Assert-Pin (Join-Path $previousRoot 'Jackhammer-Commander-Stage2-v0.8.0\release-manifest.json') 'b88a5f3d96803666bd29ded0176a0c01f1b92420d5e5619631143d70b43e7010'
    $oldReceipt=Join-Path $previousRoot 'offline-install.json'; $oldComplete=Join-Path $previousRoot 'offline-complete.json'
    Assert-PolicyAcl $oldReceipt $false; Assert-PolicyAcl $oldComplete $false
    $r=Read-BoundedJson $oldReceipt; $c=Read-BoundedJson $oldComplete
    if ($r.status -cne 'OFFLINE_INSTALL_APPROVED' -or $r.releaseHash -cne '8d12ec872f5e118c1c82924ef41b462be9a7a4ef0b26a791abfd00cb43f68eb1' -or $r.releaseManifestHash -cne 'b88a5f3d96803666bd29ded0176a0c01f1b92420d5e5619631143d70b43e7010' -or $r.baselineRoot -cne $BaselineRoot -or $r.baselineManifestHash -cne $BaselineManifestHash -or $r.qualificationHash -cne $QualificationHash -or $r.liveExecution -cne 'SEALED' -or $c.status -cne 'OFFLINE_INSTALL_COMPLETE' -or $c.receiptHash -cne (Get-Sha $oldReceipt) -or $c.liveExecution -cne 'SEALED') { throw 'Prior installation receipt binding mismatch.' }
    Write-Host 'V080_INSTALL_RECEIPT_RECHECK_PASS'
}
function Assert-V090Install {
    # Read only candidate staging directories; accept an exact prior release and complete receipt.
    $found=@()
    foreach ($candidate in @(Get-ChildItem -LiteralPath (Get-ProgramDataRoot) -Directory -Filter 'JackhammerCommanderStage2-Orchestration-*' | Sort-Object Name)) {
        if ($candidate.Name -cnotmatch '^JackhammerCommanderStage2-Orchestration-[a-f0-9]{32}$') { continue }
        $prior=$candidate.FullName
        try {
            Assert-PolicyAcl $prior $true
            $priorZip=Join-Path $prior 'release.zip'; if (-not (Test-Path -LiteralPath $priorZip -PathType Leaf)) { continue }
            if ((Get-Sha $priorZip) -cne 'd83f607c894b6874b381b11a991e035981804f259fc5eed4f4e061c220a03c5c') { continue }
            $priorManifest=Join-Path $prior 'Jackhammer-Commander-Stage2-v0.9.0\release-manifest.json'
            Assert-Pin $priorManifest '2a8ff365e11719c2ec3b860db2f104382874a9aa5b259693caef477dd6e8a09e'
            $priorReceipt=Join-Path $prior 'offline-install.json'; $priorComplete=Join-Path $prior 'offline-complete.json'
            Assert-PolicyAcl $priorReceipt $false; Assert-PolicyAcl $priorComplete $false
            $r=Read-BoundedJson $priorReceipt; $c=Read-BoundedJson $priorComplete
            if ($r.schema -ne 1 -or $c.schema -ne 1 -or $r.status -cne 'OFFLINE_INSTALL_APPROVED' -or $r.releaseHash -cne 'd83f607c894b6874b381b11a991e035981804f259fc5eed4f4e061c220a03c5c' -or $r.releaseManifestHash -cne '2a8ff365e11719c2ec3b860db2f104382874a9aa5b259693caef477dd6e8a09e' -or $r.baselineRoot -cne $BaselineRoot -or $r.baselineManifestHash -cne $BaselineManifestHash -or $r.qualificationHash -cne $QualificationHash -or $r.liveExecution -cne 'SEALED' -or $c.status -cne 'OFFLINE_INSTALL_COMPLETE' -or $c.receiptHash -cne (Get-Sha $priorReceipt) -or $c.liveExecution -cne 'SEALED') { throw 'Prior v0.9.0 completion binding invalid.' }
            $found += [pscustomobject]@{Root=$prior;ReceiptHash=(Get-Sha $priorReceipt);CompleteHash=(Get-Sha $priorComplete)}
        } catch { Write-Host "Prior installation candidate not accepted: $($candidate.Name)" }
    }
    if ($found.Count -eq 0) { throw 'V090_WINDOWS_COMPLETION_NOT_FOUND. Install the verified v0.9.0 release first. No new accounts created.' }
    $selected=$found[0]; Write-Host "V090_INSTALL_RECEIPT_RECHECK_PASS $($selected.Root)"; return $selected
}

function Assert-Baseline {
    Assert-PreviousInstall
    Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
    $layout=Assert-Manifest $BaselineRoot $BaselineManifestHash
    if ($layout.logonMode -cne 'generated') { throw 'Generated-password baseline required.' }
    Assert-Accounts $layout; Assert-DeploymentAcl $BaselineRoot $layout
    $qFile=Join-Path $BaselineRoot 'qualification.json'; Assert-Pin $qFile $QualificationHash
    Assert-PolicyAcl $qFile $false @() (Get-RoleSids $layout)
    $qualification=Read-BoundedJson $qFile
    if ($qualification.status -cne 'CROSS_ACCOUNT_FIXTURE_PASS' -or $qualification.manifestHash -cne $BaselineManifestHash -or $qualification.deploymentId -cne $layout.id -or $qualification.runId -cnotmatch '^[a-f0-9]{32}$') { throw 'Qualification binding mismatch.' }
    foreach ($role in $script:Roles) {
        if ($qualification.tests.$role -isnot [bool] -or -not $qualification.tests.$role -or $qualification.identities.$role -cne $layout.identities.$role) { throw 'Role qualification mismatch.' }
        $file=Join-Path $BaselineRoot ('admin-evidence\'+$qualification.runId+'-'+$role+'-report.json')
        Assert-PolicyAcl $file $false; Assert-Pin $file $qualification.reportHashes.$role
    }
    $m=Read-BoundedJson (Join-Path $BaselineRoot 'manifest.json'); $pins=@{}
    foreach ($name in @('node.exe','JobRunner.exe')) {
        $entry=@($m.files | Where-Object { $_.path -ceq ('trusted/runtime/'+$name) })
        if ($entry.Count -ne 1) { throw "Missing runtime pin: $name" }
        $pins[$name]=$entry[0].hash
    }
    return $pins
}
# Fixed child executable and arguments. Outer JobRunner is reused, not modified.
function Invoke-OfflineNode([string[]]$Arguments,[int]$TimeoutMs=120000,[switch]$Tests) {
    Assert-PolicyAcl $node $false; Assert-PolicyAcl $job $false
    Assert-Pin $node $runtimePins['node.exe']; Assert-Pin $job $runtimePins['JobRunner.exe']
    foreach ($arg in $Arguments) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'Unsafe process argument.' } }
    $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$job
    $si.Arguments=(@([string]$TimeoutMs,$node)+$Arguments | ForEach-Object { '"'+$_+'"' }) -join ' '
    $si.WorkingDirectory=$stage; $si.UseShellExecute=$false; $si.CreateNoWindow=$true
    $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $si.EnvironmentVariables.Clear()
    $si.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath('Windows'); $si.EnvironmentVariables['WINDIR']=$si.EnvironmentVariables['SystemRoot']
    $si.EnvironmentVariables['PATH']=[Environment]::SystemDirectory; $si.EnvironmentVariables['TEMP']=$tempDir; $si.EnvironmentVariables['TMP']=$tempDir
    foreach ($name in @('HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','COPILOT_HOME')) { $si.EnvironmentVariables[$name]=$tempDir }
    if ($Tests) { $si.EnvironmentVariables['JH_TEST_JOB_HELPER']=$job }
    $proc=New-Object Diagnostics.Process; $proc.StartInfo=$si; $watch=[Diagnostics.Stopwatch]::StartNew(); $count=0
    $log=New-Object Text.StringBuilder; $logPath=Join-Path $reports ('process-'+[Guid]::NewGuid().ToString('N')+'.txt')
    try {
        if (-not $proc.Start()) { throw 'Offline process launch failed.' }
        $proc.StandardInput.Close(); $stderr=$proc.StandardError.ReadToEndAsync(); $lineTask=$proc.StandardOutput.ReadLineAsync()
        while ($true) {
            if ($watch.ElapsedMilliseconds -gt ($TimeoutMs+5000)) { try { $proc.Kill() } catch {}; throw 'Supervisor deadline exceeded; termination uncertain, no replay.' }
            if (-not $lineTask.Wait(100)) { continue }
            $line=$lineTask.Result; if ($null -eq $line) { break }
            $count+=$line.Length+2
            if ($count -gt 1048576) { try { $proc.Kill() } catch {}; throw 'Offline output exceeds bound; preserve evidence.' }
            [void]$log.AppendLine($line); Write-Host $line; $lineTask=$proc.StandardOutput.ReadLineAsync()
        }
        if (-not $proc.WaitForExit(5000) -or -not $stderr.Wait(5000)) { try { $proc.Kill() } catch {}; throw 'Supervisor termination uncertain, no replay.' }
        if ($stderr.Result.Length -gt 65536) { throw 'Offline stderr exceeds bound.' }
        [void]$log.AppendLine($stderr.Result); [void]$log.AppendLine('EXIT_CODE='+$proc.ExitCode)
        if ($stderr.Result.Length -gt 0) { Write-Host $stderr.Result }
        if ($proc.ExitCode -ne 0) { throw "Offline command failed (exit $($proc.ExitCode)); preserve $logPath and run evidence. No replay." }
    } catch { [void]$log.AppendLine('BLOCKED: '+$_.Exception.Message); throw }
    finally { $proc.Dispose(); Write-NewBytes $logPath ([Text.Encoding]::UTF8.GetBytes($log.ToString())); Write-Host "PROCESS_LOG=$logPath" }
}
function New-OfflineRun {
    $runDir=Join-Path $work ([Guid]::NewGuid().ToString('N'))
    Write-Host "RUN_DIRECTORY=$runDir"
    Invoke-OfflineNode @($cli,'--fixture',$runDir,$job,$runtimePins['JobRunner.exe']) 620000
    Invoke-OfflineNode @($cli,'--inspect',$runDir)
    $dashboardFile=Join-Path $reports ([IO.Path]::GetFileName($runDir)+'.html')
    Invoke-OfflineNode @($cli,'--dashboard',$runDir,$dashboardFile)
    Write-Host "DASHBOARD=$dashboardFile"
    Write-Host "RUN_DIRECTORY_ID=$([IO.Path]::GetFileName($runDir))"
}
function New-OfflineDraft {
    $draftFile=Join-Path $drafts ([Guid]::NewGuid().ToString('N')+'.json')
    Invoke-OfflineNode @($integrationCli,'--readiness',$BaselineRoot,$BaselineManifestHash,$QualificationHash,$ReleaseHash,$draftFile)
    Write-Host "DRAFT_FILE=$draftFile"
}
if ($Action -eq 'Install') {
    if (Test-Path -LiteralPath $receiptFile) { throw 'Existing install receipt; refuse replay.' }
    $runtimePins=Assert-Baseline
    $previous090=Assert-V090Install
    $payload="INSTALL JH091 $([IO.Path]::GetFileName($stage)) $ReleaseHash $ReleaseManifestHash $BaselineManifestHash $QualificationHash $($previous090.ReceiptHash) $($previous090.CompleteHash)"
    $approvalDigest=Get-ApprovalDigest $payload
    Write-Host "Approval payload: $payload"; Confirm-Exact "INSTALL JH091 $($approvalDigest.Substring(0,24))"
    foreach ($dir in @($runtime,$work,$tempDir,$drafts,$reports)) { New-PolicyDirectory $dir }
    foreach ($name in @('node.exe','JobRunner.exe')) {
        $dest=Join-Path $runtime $name; [IO.File]::Copy((Join-Path $BaselineRoot ('trusted\runtime\'+$name)),$dest,$false); Set-PolicyAcl $dest $false; Assert-Pin $dest $runtimePins[$name]
    }
    Write-NewJson $receiptFile ([ordered]@{schema=1;status='OFFLINE_INSTALL_APPROVED';releaseHash=$ReleaseHash;releaseManifestHash=$ReleaseManifestHash;baselineRoot=$BaselineRoot;baselineManifestHash=$BaselineManifestHash;qualificationHash=$QualificationHash;runtimePins=$runtimePins;previous090=$previous090;approvalDigest=$approvalDigest;liveExecution='SEALED'})
    Set-PolicyAcl $receiptFile $false
    Invoke-OfflineNode @($cli,'--verify-deployment',$BaselineRoot,$BaselineManifestHash,$QualificationHash)
    Write-Host 'V075_BASELINE_RECHECK_PASS'
    Invoke-OfflineNode @('--test',(Join-Path $release 'test\orchestration.test.mjs')) 180000 -Tests
    Write-Host 'V091_WINDOWS_ORCHESTRATION_TESTS_PASS'
    Invoke-OfflineNode @('--test',(Join-Path $release 'test\live-integration.test.mjs')) 180000 -Tests
    Write-Host 'V091_WINDOWS_PROVIDER_CONTRACT_TESTS_PASS'
    Invoke-OfflineNode @('--test',(Join-Path $release 'test\deployment091.test.mjs')) 180000 -Tests
    Write-Host 'V091_WINDOWS_DEPLOYMENT_CONTRACT_TESTS_PASS'
    $providerRun=Join-Path $work ([Guid]::NewGuid().ToString('N'))
    Invoke-OfflineNode @($integrationCli,'--qualify-offline',$providerRun)
    Write-Host "PROVIDER_CONTRACT_RUN=$providerRun"
    New-OfflineRun
    # The provisioning script requests a separate manifest-bound local approval, followed by qualification approval.
    $kit=Join-Path $release 'five-role-kit\deployment'; $kitSourceHash='56b83e1a7b04b629f8a710f256ad43805fb3f3b0a29c5ca6088616fa78acbd0c'
    Assert-Pin (Join-Path $kit 'source-manifest.json') $kitSourceHash
    $newDeployment=@(& (Join-Path $kit 'New-Deployment.ps1') -NodeExe (Join-Path $BaselineRoot 'trusted\runtime\node.exe') -NodeSha256 '119d6fa70e6ae1b15b90688ab6bcc8e3a2819acea021af196895cab1843645af' -CopilotExe (Join-Path $BaselineRoot 'trusted\runtime\copilot.exe') -CopilotSha256 '1b781a72451b3f7e2e5af2195b657649774d5642e4f963272f121aafa6b4a1d7' -SourceManifestSha256 $kitSourceHash -Qualify)
    if ($newDeployment.Count -ne 1) { throw 'Unexpected provisioning result inventory.' }
    $newDeployment=$newDeployment[0]
    Assert-Pin (Join-Path $newDeployment.Root 'manifest.json') $newDeployment.ManifestHash
    Assert-Pin (Join-Path $newDeployment.Root 'qualification.json') $newDeployment.QualificationHash
    Invoke-OfflineNode @((Join-Path $release 'live-integration\cli091.mjs'),'--verify-five',$newDeployment.Root,$newDeployment.ManifestHash,$newDeployment.QualificationHash)
    foreach ($providerRole in @('commander','copilot','codex','reviewer')) {
        # Fixture flag supplies a fixed synthetic value. Real provider input is not read.
        $stageScript=Join-Path $newDeployment.Root 'trusted\app\deployment\Stage-Credential.ps1'
        $expectedStage=@((Read-BoundedJson (Join-Path $newDeployment.Root 'manifest.json')).files | Where-Object { $_.path -ceq 'trusted/app/deployment/Stage-Credential.ps1' })
        if ($expectedStage.Count -ne 1) { throw 'Missing staging script pin.' }; Assert-Pin $stageScript $expectedStage[0].hash
        & $stageScript -Root $newDeployment.Root -ManifestHash $newDeployment.ManifestHash -QualificationHash $newDeployment.QualificationHash -Role $providerRole -Fixture
    }
    Write-Host 'V091_FOUR_ROLE_SYNTHETIC_STAGING_PASS'
    $draftFile=Join-Path $drafts ([Guid]::NewGuid().ToString('N')+'.json')
    Invoke-OfflineNode @((Join-Path $release 'live-integration\cli091.mjs'),'--draft-five',$newDeployment.Root,$newDeployment.ManifestHash,$newDeployment.QualificationHash,$ReleaseHash,$draftFile)
    Write-Host "FIVE_ROLE_DEPLOYMENT_ROOT=$($newDeployment.Root)"; Write-Host "FIVE_ROLE_MANIFEST_SHA256=$($newDeployment.ManifestHash)"; Write-Host "FIVE_ROLE_QUALIFICATION_SHA256=$($newDeployment.QualificationHash)"; Write-Host "FIVE_ROLE_DRAFT_FILE=$draftFile"
    Write-NewJson $completeFile ([ordered]@{schema=1;status='OFFLINE_INSTALL_COMPLETE';receiptHash=(Get-Sha $receiptFile);fiveRole=$newDeployment;draftHash=(Get-Sha $draftFile);liveExecution='SEALED'})
    Set-PolicyAcl $completeFile $false
    Write-Host 'V091_OFFLINE_INSTALL_COMPLETE. Five new accounts and synthetic staging only. Existing deployments, credentials and Stage 1 unchanged. No live activation.'
} else {
    Assert-PolicyAcl $receiptFile $false; $receipt=Read-BoundedJson $receiptFile
    if ($receipt.status -cne 'OFFLINE_INSTALL_APPROVED' -or $receipt.releaseHash -cne $ReleaseHash -or $receipt.releaseManifestHash -cne $ReleaseManifestHash -or $receipt.baselineRoot -cne $BaselineRoot -or $receipt.baselineManifestHash -cne $BaselineManifestHash -or $receipt.qualificationHash -cne $QualificationHash -or $receipt.liveExecution -cne 'SEALED') { throw 'Install receipt binding mismatch.' }
    $runtimePins=@{'node.exe'=$receipt.runtimePins.'node.exe';'JobRunner.exe'=$receipt.runtimePins.'JobRunner.exe'}
    foreach ($dir in @($runtime,$work,$tempDir,$drafts,$reports)) { Assert-PolicyAcl $dir $true }
    if ($Action -in @('Draft','Verify','Fixture')) {
        if ($Action -ne 'Verify') { Assert-PolicyAcl $completeFile $false; $complete=Read-BoundedJson $completeFile; if ($complete.status -cne 'OFFLINE_INSTALL_COMPLETE' -or $complete.receiptHash -cne (Get-Sha $receiptFile)) { throw 'Installation incomplete. No new runs or drafts.' } }
        $current=Assert-Baseline
        foreach ($name in $runtimePins.Keys) { if ($runtimePins[$name] -cne $current[$name]) { throw 'Runtime receipt drift.' } }
        Invoke-OfflineNode @($cli,'--verify-deployment',$BaselineRoot,$BaselineManifestHash,$QualificationHash)
        if ($Action -eq 'Draft') { $five=$complete.fiveRole; $draftFile=Join-Path $drafts ([Guid]::NewGuid().ToString('N')+'.json'); Invoke-OfflineNode @((Join-Path $release 'live-integration\cli091.mjs'),'--draft-five',$five.Root,$five.ManifestHash,$five.QualificationHash,$ReleaseHash,$draftFile); Write-Host "FIVE_ROLE_DRAFT_FILE=$draftFile" }; if ($Action -eq 'Fixture') { New-OfflineRun }
    } else {
        if (-not $RunDirectoryId) { throw 'RunDirectoryId required.' }
        $runDir=Join-Path $work $RunDirectoryId; Assert-LocalPath $runDir
        switch ($Action) {
            'Inspect' { Invoke-OfflineNode @($cli,'--inspect',$runDir) }
            'Watch' { Invoke-OfflineNode @($cli,'--watch',$runDir) 620000 }
            'Stop' { Invoke-OfflineNode @($cli,'--stop',$runDir) }
            'WatchDashboard' { $folder=Join-Path $reports ('watch-'+[Guid]::NewGuid().ToString('N')); Write-Host "WATCH_DASHBOARD=$(Join-Path $folder 'index.html')"; Invoke-OfflineNode @($integrationCli,'--watch-dashboard',$runDir,$folder) 620000 }
            'Dashboard' { $file=Join-Path $reports ($RunDirectoryId+'-'+[Guid]::NewGuid().ToString('N')+'.html'); Invoke-OfflineNode @($cli,'--dashboard',$runDir,$file); Write-Host "DASHBOARD=$file" }
        }
    }
}
