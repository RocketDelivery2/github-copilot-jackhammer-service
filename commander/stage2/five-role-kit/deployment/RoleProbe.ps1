# Controlled offline probe. Run only as a newly provisioned standard account.
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash,[Parameter(Mandatory=$true)][ValidateSet('operator','commander','copilot','codex','reviewer')][string]$Role,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{32}$')][string]$RunId,[Parameter(Mandatory=$true)][ValidateSet('policy','seed','verify')][string]$Phase)
if ((Get-ExecutionPolicy) -cne 'RemoteSigned') { throw 'ROLE_EXECUTION_POLICY_REJECTED' }
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Host; $layout=Assert-Manifest $Root $ManifestHash; Assert-Role $Role $layout
$helper=Join-Path $Root 'trusted\runtime\IdentityVault.exe'; $sid=Get-CurrentSid
$node=Join-Path $Root 'trusted\runtime\node.exe'; $working=Join-Path $Root 'trusted'
if ($Phase -ceq 'policy') {
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('sid') $working) 0 $sid 'policy native SID'
    Assert-ProbeNativeResult (Invoke-ProbeNative $node @('--version') $working) 0 $layout.nodeVersion 'policy Node version'
    Write-Host "CONTROLLED_ROLE_PROBE_PASS $Role $Phase"; return
}
Add-Type -AssemblyName System.Security
$q=Join-Path $Root ('qualification\'+$RunId); $own=Join-Path $q $Role; Assert-LocalPath $own
$entropy=[Text.Encoding]::UTF8.GetBytes('Jackhammer.Stage2.v091.cross-account-fixture')
$checks=[ordered]@{}
function Assert-FileAccess([string]$Path,[IO.FileAccess]$Access,[bool]$Allowed) {
    try { $f=[IO.File]::Open($Path,[IO.FileMode]::Open,$Access,[IO.FileShare]::ReadWrite); $f.Dispose(); if (-not $Allowed) { throw 'Unexpected file access.' } }
    catch { if ($Allowed -or $_.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { throw } }
}
function Assert-DirectoryAccess([string]$Path,[bool]$Allowed) {
    try { $null=[IO.Directory]::GetFileSystemEntries($Path); if (-not $Allowed) { throw 'Unexpected directory access.' } }
    catch { if ($Allowed -or $_.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { throw } }
}
function Test-Dpapi([string]$Path,[bool]$Allowed,[string]$OwnerRole) {
    $enc=[IO.File]::ReadAllBytes($Path); if ($enc.Length -lt 1 -or $enc.Length -gt 16384) { throw 'Canary size invalid.' }; $clear=$null
    try { $clear=[Security.Cryptography.ProtectedData]::Unprotect($enc,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); if (-not $Allowed -or [Text.Encoding]::UTF8.GetString($clear) -cne "JH091-CANARY-$RunId-$OwnerRole") { throw 'Unexpected DPAPI result.' } }
    catch { if ($Allowed -or $_.Exception.GetBaseException() -isnot [Security.Cryptography.CryptographicException]) { throw } }
    finally { if ($null -ne $clear) { [Array]::Clear($clear,0,$clear.Length) }; [Array]::Clear($enc,0,$enc.Length) }
}
$vault=Join-Path (Get-RolePath $Root $Role) 'vault'
if ($Phase -eq 'seed') {
    if ($Role -ne 'operator') {
        $clear=[Text.Encoding]::UTF8.GetBytes("JH091-CANARY-$RunId-$Role")
        try { $enc=[Security.Cryptography.ProtectedData]::Protect($clear,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); Write-NewBytes (Join-Path $vault ("fixture-$RunId.dpapi")) $enc } finally { [Array]::Clear($clear,0,$clear.Length) }
    }
    $checks.seed=$true
} else {
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('sid') $working) 0 $sid 'verify native SID'; $checks.sid=$true
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,(Join-Path $Root 'manifest.json'),$script:AdminSid,((Get-RoleSids $layout) -join ',')) $working) 0 'OK' 'manifest ACL' 
    foreach ($rel in @('manifest.json','layout.json','trusted\runtime\node.exe','trusted\runtime\copilot.exe','trusted\runtime\JobRunner.exe','trusted\app\production\gate.mjs')) { $p=Join-Path $Root $rel; Assert-FileAccess $p Read $true; Assert-FileAccess $p Write $false }; $checks.trustedReadOnly=$true
    Assert-DirectoryAccess (Join-Path $Root 'admin-evidence') $false; $checks.adminEvidenceDenied=$true
    foreach ($r in $script:Roles) {
        $other=Get-RolePath $Root $r; Assert-DirectoryAccess (Join-Path $other 'home') ($r -eq $Role)
        $private=Join-Path $other ('home\fixture-'+$RunId+'.txt'); Assert-FileAccess $private Read ($r -eq $Role); Assert-FileAccess $private Write ($r -eq $Role)
        if ($r -ne 'operator') {
            $v=Join-Path $other 'vault'; $f=Join-Path $v ("fixture-$RunId.dpapi"); Assert-DirectoryAccess $v ($r -eq $Role); Assert-FileAccess $f Read ($r -eq $Role); Assert-FileAccess $f Write ($r -eq $Role)
            if ($r -eq $Role) { Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,$f,$sid,'S-1-5-18') $working) 0 'OK' 'private vault ACL'; Test-Dpapi $f $true $r }
            Test-Dpapi (Join-Path $q ("shared\$r.dpapi")) ($r -eq $Role) $r
            $m=Join-Path $other 'mailbox'; $mayRead=$Role -in @('operator',$r)
            Assert-DirectoryAccess (Join-Path $m 'inbox') $mayRead; Assert-DirectoryAccess (Join-Path $m 'outbox') $mayRead
             $actualIn=Join-Path $m ('inbox\fixture-'+$RunId+'.txt'); $actualOut=Join-Path $m ('outbox\fixture-'+$RunId+'.txt')
            Assert-FileAccess $actualIn Read $mayRead; Assert-FileAccess $actualOut Read $mayRead; Assert-FileAccess $actualIn Write ($Role -eq 'operator'); Assert-FileAccess $actualOut Write ($Role -eq $r)
            $inbox=Join-Path $q ("shared\$r-inbox.txt"); $outbox=Join-Path $q ("shared\$r-outbox.txt")
            Assert-FileAccess $inbox Read $mayRead; Assert-FileAccess $outbox Read $mayRead; Assert-FileAccess $inbox Write ($Role -eq 'operator'); Assert-FileAccess $outbox Write ($Role -eq $r)
        }
    }
    $checks.homeFileAcl=$true; $checks.actualMailboxAcl=$true; $checks.privateHome=$true; $checks.vaultAcl=$true; $checks.dpapi=$true; $checks.mailboxAcl=$true
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('decrypt-live',$sid,(Join-Path $vault ("fixture-$RunId.dpapi"))) $working) 125 '' 'live seal'; $checks.liveSeal=$true
    Assert-ProbeNativeResult (Invoke-ProbeNative $node @('--version') $working) 0 $layout.nodeVersion 'Node version'; $checks.runtime=$true
}
Write-NewJson (Join-Path $own ($Phase+'.json')) @{schema=1;runId=$RunId;role=$Role;sid=(Get-CurrentSid);phase=$Phase;manifestHash=$ManifestHash;checks=$checks;status='PASS'}
Write-Host "CONTROLLED_ROLE_PROBE_PASS $Role $Phase"
