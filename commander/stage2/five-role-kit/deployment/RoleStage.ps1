# Fixed, supervised child; takes only bounded ASCII credential bytes on redirected stdin.
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash,[Parameter(Mandatory=$true)][string]$QualificationHash,[Parameter(Mandatory=$true)][ValidateSet('commander','copilot','codex','reviewer')][string]$Role,[ValidateSet('fixture','provider')][string]$Mode)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
if ((Get-ExecutionPolicy) -cne 'RemoteSigned') { throw 'ROLE_EXECUTION_POLICY_REJECTED' }
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Host; $layout=Assert-Manifest $Root $ManifestHash; Assert-Role $Role $layout
$qFile=Join-Path $Root 'qualification.json'; Assert-Pin $qFile $QualificationHash; $q=Read-BoundedJson $qFile
if ($q.status -cne 'FIVE_ROLE_FIXTURE_PASS' -or $q.release -cne '0.9.1' -or $q.manifestHash -cne $ManifestHash -or $q.deploymentId -cne $layout.id -or $q.identities.$Role -cne (Get-CurrentSid) -or $q.tests.$Role -ne $true) { throw 'QUALIFICATION_REQUIRED' }
$sid=Get-CurrentSid; $vault=Join-Path (Get-RolePath $Root $Role) 'vault'; if ($Mode -cnotin @('fixture','provider')) { throw 'STAGING_MODE_INVALID' }; $leaf='key.dpapi'; if ($Mode -ceq 'fixture') { $leaf='staging-fixture.dpapi' }; $file=Join-Path $vault $leaf; $helper=Join-Path $Root 'trusted\runtime\IdentityVault.exe'; $working=Join-Path $Root 'trusted'
Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,$vault,$sid,'S-1-5-18') $working) 0 'OK' 'credential vault ACL'
if (Test-Path -LiteralPath $file) { throw 'CREDENTIAL_ALREADY_EXISTS' }
Add-Type -AssemblyName System.Security
$buf=New-Object byte[] 4097; $clear=$null; $enc=$null; $readback=$null; $roundtrip=$null; $stream=[Console]::OpenStandardInput()
try {
    $n=0
    while ($n -lt $buf.Length) { $got=$stream.Read($buf,$n,$buf.Length-$n); if ($got -eq 0) { break }; $n+=$got }
    if ($n -lt 1 -or $n -gt 4096) { throw 'CREDENTIAL_SIZE_INVALID' }
    $clear=New-Object byte[] $n; [Array]::Copy($buf,$clear,$n)
    foreach ($b in $clear) { if ($b -lt 33 -or $b -gt 126) { throw 'CREDENTIAL_FORMAT_INVALID' } }
    $domain='Jackhammer.Stage2.v091.sealed-provider'
    if ($Mode -ceq 'fixture') { if ([Text.Encoding]::ASCII.GetString($clear) -cne 'JH091_SYNTHETIC_STAGE_ONLY') { throw 'FIXTURE_INPUT_INVALID' }; $domain='Jackhammer.Stage2.v091.staging-fixture' }
    $entropy=[Text.Encoding]::UTF8.GetBytes($domain)
    $enc=[Security.Cryptography.ProtectedData]::Protect($clear,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    if ($enc.Length -lt 1 -or $enc.Length -gt 16384) { throw 'CIPHERTEXT_SIZE_INVALID' }
    Write-NewBytes $file $enc; $readback=[IO.File]::ReadAllBytes($file)
    if ($readback.Length -ne $enc.Length) { throw 'CIPHERTEXT_DRIFT' }; for ($i=0;$i -lt $enc.Length;$i++) { if ($readback[$i] -ne $enc[$i]) { throw 'CIPHERTEXT_DRIFT' } }
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,$file,$sid,'S-1-5-18') $working) 0 'OK' 'credential file ACL'
    if ($Mode -ceq 'fixture') {
        $roundtrip=[Security.Cryptography.ProtectedData]::Unprotect($readback,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        if ([Text.Encoding]::ASCII.GetString($roundtrip) -cne 'JH091_SYNTHETIC_STAGE_ONLY') { throw 'FIXTURE_ROUNDTRIP_FAILED' }
    }
    Write-Host "SEALED_CREDENTIAL_STAGED $Role $Mode"
} finally { $stream.Dispose(); foreach ($a in @($buf,$clear,$enc,$readback,$roundtrip)) { if ($null -ne $a) { [Array]::Clear($a,0,$a.Length) } } }
