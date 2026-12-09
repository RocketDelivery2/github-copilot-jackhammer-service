# Explicitly approved local provisioning only. No live provider invocation.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodeExe,[Parameter(Mandatory=$true)][string]$CopilotExe,[Parameter(Mandatory=$true)][string]$NodeSha256,[Parameter(Mandatory=$true)][string]$CopilotSha256,[Parameter(Mandatory=$true)][string]$SourceManifestSha256,[switch]$Qualify,[Security.SecureString]$SharedLabPassword)
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'LocalLogon.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
$NodeSha256=$NodeSha256.ToLowerInvariant(); $CopilotSha256=$CopilotSha256.ToLowerInvariant()
Assert-Pin $NodeExe $NodeSha256; Assert-Pin $CopilotExe $CopilotSha256
if ([IO.Path]::GetFileName($NodeExe) -ne 'node.exe' -or [IO.Path]::GetFileName($CopilotExe) -ne 'copilot.exe') { throw 'Supply the actual canonical node.exe and standalone copilot.exe, not a launcher/link.' }
$parent = Get-ProgramDataRoot; Assert-LocalPath $parent
$id = [Guid]::NewGuid().ToString('N'); $root = Join-Path $parent ('JackhammerCommanderStage2-Deployment-' + $id)
$accounts = [ordered]@{operator=('jh7o'+$id.Substring(0,12));commander=('jh7c'+$id.Substring(0,12));copilot=('jh7p'+$id.Substring(0,12))}
foreach ($r in $script:Roles) { if (Get-LocalUser -Name $accounts[$r] -ErrorAction SilentlyContinue) { throw 'Account collision.' } }
$systemPs = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$csc = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$psHash=Get-Sha $systemPs; $cscHash=Get-Sha $csc
$sourceRoot=Split-Path -Parent $PSScriptRoot; Assert-LocalPath $sourceRoot
$SourceManifestSha256=$SourceManifestSha256.ToLowerInvariant(); $sourceManifest=Join-Path $PSScriptRoot 'source-manifest.json'; Assert-Pin $sourceManifest $SourceManifestSha256
$sourceSpec=Read-BoundedJson $sourceManifest; $sourceEntries=@{}
if ($sourceSpec.schema -ne 1 -or $sourceSpec.release -cne '0.7.5' -or @($sourceSpec.files).Count -gt 300) { throw 'Source manifest invalid.' }
foreach ($f in $sourceSpec.files) {
    if ($f.path -cnotmatch '^(src|bridge|production|deployment|native)/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(mjs|json|ps1|md|cs)$' -or $sourceEntries.ContainsKey($f.path) -or $f.path -eq 'deployment/source-manifest.json') { throw 'Unsafe source manifest entry.' }
    $sourceEntries[$f.path]=$f.hash; Assert-Pin (Join-Path $sourceRoot ($f.path.Replace('/','\'))) $f.hash
}
foreach ($rel in @('deployment/New-Deployment.ps1','deployment/Common.ps1','deployment/LocalLogon.ps1','deployment/RoleProbe.ps1','deployment/preflight.mjs','native/IdentityVault.cs','native/JobRunner.cs','production/gate.mjs','production/cli.mjs')) { if (-not $sourceEntries.ContainsKey($rel)) { throw 'Source manifest incomplete.' } }

Write-Host "New root: $root"; Write-Host "Accounts: $($accounts.Values -join ', ')"; Write-Host "Node: $NodeExe ($NodeSha256)"; Write-Host "Copilot: $CopilotExe ($CopilotSha256)"; Write-Host 'Three new standard local accounts and a new protected deployment tree only. No existing account, monitor, credential or scheduled task will be changed.'
$descriptions=@{}; foreach ($r in $script:Roles) { $descriptions[$r]=Get-AccountDescription $id $r }
$logonMode='generated'
if ($PSBoundParameters.ContainsKey('SharedLabPassword')) {
    if ($null -eq $SharedLabPassword -or $SharedLabPassword.Length -lt 12 -or $SharedLabPassword.Length -gt 127) { throw 'Shared lab password must be 12 to 127 characters.' }
    $logonMode='shared-lab'
    Write-Warning 'SHARED-LAB: disposable synthetic accounts only. Shared password defeats independent logon isolation. No provider credential staging or pilot preparation permitted.'
} else { Write-Host 'Unique local logon passwords will be generated and DPAPI-protected for the provisioning administrator.' }
Write-Host 'No existing passwords will change.' 
$null=Confirm-BoundApproval 'PROVISION' "PROVISION JH075 $id $NodeSha256 $CopilotSha256 $SourceManifestSha256 $logonMode"
$passwords=@{}; try {
    New-PolicyDirectory $root
    New-PolicyDirectory (Join-Path $root 'admin-evidence')
    foreach ($r in $script:Roles) {
        if ($logonMode -ceq 'shared-lab') { $passwords[$r]=$SharedLabPassword.Copy(); $passwords[$r].MakeReadOnly() }
        else { $passwords[$r]=New-LocalLogonSecret }
        Save-LocalLogonSecret $root $id $r $accounts[$r] $passwords[$r] $logonMode
    }
    Write-NewJson (Join-Path $root 'intent.json') @{schema=1;id=$id;accounts=$accounts;nodeHash=$NodeSha256;copilotHash=$CopilotSha256;sourceManifestHash=$SourceManifestSha256;approvedUtc=[DateTime]::UtcNow.ToString('o');provisionerSid=(Get-CurrentSid)}
    $sids=[ordered]@{}; $n=0
    foreach ($r in $script:Roles) {
        # Intent precedes mutation; an ambiguous account create is never auto-retried.
        Write-NewJson (Join-Path $root ("account-intent-$r.json")) @{role=$r;name=$accounts[$r]}
        $u=New-LocalUser -Name $accounts[$r] -Password $passwords[$r] -Description $descriptions[$r] -AccountNeverExpires -ErrorAction Stop
        $sids[$r]=$u.SID.Value; $n++
        Write-NewJson (Join-Path $root ("account-created-$r.json")) @{role=$r;name=$u.Name;sid=$u.SID.Value;createdUtc=[DateTime]::UtcNow.ToString('o')}
        $usersSid=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
        if ($u.SID.Value -notin @(Get-LocalGroupMember -SID $usersSid | ForEach-Object {$_.SID.Value})) { Add-LocalGroupMember -SID $usersSid -Member $u -ErrorAction Stop }
        Write-Host "Created $r ($($u.SID.Value))"
    }
    $layout=[ordered]@{schema=1;release='0.7.5';id=$id;accountOriginId=$id;recovery=$null;logonMode=$logonMode;identities=$sids;accounts=$accounts;systemPowerShell=@{file=$systemPs;hash=$psHash};compiler=@{file=$csc;hash=$cscHash};nodeVersion='v26.5.0';copilotVersion='1.0.94-3'}
    $layoutObj=($layout | ConvertTo-Json -Depth 10 | ConvertFrom-Json); Assert-Accounts $layoutObj
    $all=@($sids.operator,$sids.commander,$sids.copilot)
    New-PolicyDirectory (Join-Path $root 'trusted') @() $all
    New-PolicyDirectory (Join-Path $root 'trusted\runtime') @() $all
    New-PolicyDirectory (Join-Path $root 'trusted\app') @() $all
    # Exact inventory from the installed package. No node_modules, logs or existing user credentials copied.
    foreach ($group in @('src','bridge','production','deployment','native')) { New-PolicyDirectory (Join-Path $root ('trusted\app\'+$group)) @() $all }
    foreach ($rel in @($sourceEntries.Keys | Sort-Object)) {
        $src=Join-Path $sourceRoot ($rel.Replace('/','\')); $target=Join-Path $root ('trusted\app\'+$rel.Replace('/','\')); $hash=$sourceEntries[$rel]
        Assert-Pin $src $hash; [IO.File]::Copy($src,$target,$false); Assert-Pin $target $hash; Set-PolicyAcl $target $false @() $all
    }
    $target=Join-Path $root 'trusted\app\deployment\source-manifest.json'; [IO.File]::Copy($sourceManifest,$target,$false); Assert-Pin $target $SourceManifestSha256; Set-PolicyAcl $target $false @() $all
    foreach ($pair in @(@{source=$NodeExe;name='node.exe';hash=$NodeSha256},@{source=$CopilotExe;name='copilot.exe';hash=$CopilotSha256})) {
        Assert-Pin $pair.source $pair.hash; $target=Join-Path $root ('trusted\runtime\'+$pair.name); [IO.File]::Copy($pair.source,$target,$false); Assert-Pin $target $pair.hash; Set-PolicyAcl $target $false @() $all
    }
    foreach ($helper in @('IdentityVault','JobRunner')) {
        Assert-Pin $csc $cscHash; $target=Join-Path $root ('trusted\runtime\'+$helper+'.exe'); $source=Join-Path $root ('trusted\app\native\'+$helper+'.cs'); Assert-Pin $source $sourceEntries[('native/'+$helper+'.cs')]
        & $csc '/nologo' '/target:exe' '/platform:x64' '/reference:System.Security.dll' ('/out:'+$target) $source
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "Compiler failed: $helper" }; Set-PolicyAcl $target $false @() $all
    }
    New-PolicyDirectory (Join-Path $root 'roles') @() $all
    foreach ($r in $script:Roles) {
        $roleRoot=Get-RolePath $root $r; $sid=$sids[$r]; New-PolicyDirectory $roleRoot @() $all
        New-PolicyDirectory (Join-Path $roleRoot 'home') @($sid) @()
        if ($r -ne 'operator') {
            New-PolicyDirectory (Join-Path $roleRoot 'vault') @($sid) @()
            $mail=Join-Path $roleRoot 'mailbox'; New-PolicyDirectory $mail @($sids.operator) @($sid)
            New-PolicyDirectory (Join-Path $mail 'inbox') @($sids.operator) @($sid)
            New-PolicyDirectory (Join-Path $mail 'outbox') @($sid) @($sids.operator)
        }
    }
    New-PolicyDirectory (Join-Path $root 'config') @($sids.operator) @($sids.commander,$sids.copilot)
    New-PolicyDirectory (Join-Path $root 'qualification') @() $all
    Write-NewJson (Join-Path $root 'layout.json') $layout; Set-PolicyAcl (Join-Path $root 'layout.json') $false @() $all
    foreach ($file in Get-ChildItem -LiteralPath $root -File) { if ($file.Name -ne 'layout.json') { Set-PolicyAcl $file.FullName $false } }
    Set-PolicyAcl $root $true @() $all
    # Manifest generator runs copied, hash-verified node with only local file access; no provider invocation.
    Assert-Pin (Join-Path $root 'trusted\runtime\node.exe') $NodeSha256
    $out=Invoke-NodeChecked $root @((Join-Path $root 'trusted\app\deployment\preflight.mjs'),'--manifest',$root)
    $manifest=Join-Path $root 'manifest.json'; Set-PolicyAcl $manifest $false @() $all; $hash=Get-Sha $manifest
    $null=Assert-Manifest $root $hash; Assert-DeploymentAcl $root $layoutObj
    Write-Host ($out -join "`n"); Write-Host "DEPLOYMENT_ROOT=$root"; Write-Host "MANIFEST_SHA256=$hash"; Write-Host 'PROVISIONED_NOT_QUALIFIED. Save these two values independently. No real provider credential or live approval created.'
    if ($Qualify) {
        # Separate manifest-bound local approval remains inside Test-Deployment.
        & (Join-Path $root 'trusted\app\deployment\Test-Deployment.ps1') -Root $root -ManifestHash $hash
        $result=Join-Path $root 'qualification.json'; $report=Read-BoundedJson $result
        $expectedStatus='CROSS_ACCOUNT_FIXTURE_PASS'; if ($logonMode -ceq 'shared-lab') { $expectedStatus='SHARED_LAB_FIXTURE_PASS' }; if ($report.status -cne $expectedStatus -or $report.manifestHash -cne $hash -or $report.deploymentId -cne $id) { throw 'Qualification result binding failed.' }
        Write-Host "QUALIFICATION_SHA256=$(Get-Sha $result)"
        if ($logonMode -ceq 'shared-lab') { Write-Host 'LAB_QUALIFICATION_COMPLETE. Not eligible for provider credentials or live pilot.' } else { Write-Host 'QUALIFICATION_COMPLETE. No live execution authorized.' }
    }
} catch { Write-Warning "Provisioning stopped. Preserve $root and all account records; see RECOVERY.md. Do not retry the same identity or delete records."; throw } finally { foreach ($p in $passwords.Values) { $p.Dispose() } }
