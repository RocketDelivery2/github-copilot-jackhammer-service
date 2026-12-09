# Run interactively AS the named provider's standard account (not elevated, not the operator).
# Stages an existing credential, does not obtain, validate, decrypt or use it. All live entrypoints sealed.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash,[Parameter(Mandatory=$true)][ValidateSet('commander','copilot')][string]$Role)
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Host; $ManifestHash=$ManifestHash.ToLowerInvariant(); $layout=Assert-Manifest $Root $ManifestHash; Assert-Role $Role $layout
if ($layout.logonMode -ceq 'shared-lab') { throw 'SHARED_LAB_PROVIDER_CREDENTIALS_PROHIBITED' }
$q=Read-BoundedJson (Join-Path $Root 'qualification.json')
if ($q.status -cne 'CROSS_ACCOUNT_FIXTURE_PASS' -or $q.manifestHash -cne $ManifestHash -or $q.deploymentId -cne $layout.id -or $q.identities.$Role -cne (Get-CurrentSid) -or $q.tests.$Role -ne $true) { throw 'Cross-account qualification required.' }
$vault=Join-Path (Get-RolePath $Root $Role) 'vault'; $file=Join-Path $vault 'key.dpapi'; Assert-LocalPath $vault
$helper=Join-Path $Root 'trusted\runtime\IdentityVault.exe'; $sid=Get-CurrentSid
Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,$vault,$sid,'S-1-5-18') (Join-Path $Root 'trusted')) 0 'OK' 'credential vault ACL'
if (Test-Path -LiteralPath $file) { throw 'Credential already exists; refuse overwrite. Use a new deployment for rotation.' }
Confirm-Exact "STAGE SEALED CREDENTIAL $($layout.id) $Role $sid"
Write-Host 'Enter only an existing dedicated provider credential for this role. It will not be sent to a provider. Do not reuse the Stage 1 key.'
Add-Type -AssemblyName System.Security
$secret=Read-Host 'Credential (masked)' -AsSecureString; $ptr=[IntPtr]::Zero; $chars=$null; $clear=$null; $enc=$null; $readback=$null
try {
    if ($secret.Length -lt 1 -or $secret.Length -gt 4096) { throw 'Credential length invalid.' }
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($secret); $chars=New-Object char[] $secret.Length
    for ($i=0;$i -lt $chars.Length;$i++) { $chars[$i]=[char][Runtime.InteropServices.Marshal]::ReadInt16($ptr,2*$i); if ([int]$chars[$i] -lt 33 -or [int]$chars[$i] -gt 126) { throw 'Credential must be printable non-whitespace ASCII.' } }
    $clear=[Text.Encoding]::UTF8.GetBytes($chars); $entropy=[Text.Encoding]::UTF8.GetBytes('Jackhammer.Stage2.production.v1')
    $enc=[Security.Cryptography.ProtectedData]::Protect($clear,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    if ($enc.Length -lt 1 -or $enc.Length -gt 16384) { throw 'Encrypted credential length invalid.' }
    Write-NewBytes $file $enc; $readback=[IO.File]::ReadAllBytes($file)
    if ($readback.Length -ne $enc.Length) { throw 'Ciphertext verification failed.' }; for ($i=0;$i -lt $enc.Length;$i++) { if ($readback[$i] -ne $enc[$i]) { throw 'Ciphertext verification failed.' } }
    Assert-ProbeNativeResult (Invoke-ProbeNative $helper @('check',$sid,$file,$sid,'S-1-5-18') (Join-Path $Root 'trusted')) 0 'OK' 'credential ACL'
    Write-Host 'SEALED_CREDENTIAL_STAGED. No live decryption, authentication or inference performed.'
} finally {
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($ptr) }
    foreach ($array in @($chars,$clear,$enc,$readback)) { if ($null -ne $array) { [Array]::Clear($array,0,$array.Length) } }
    $secret.Dispose()
}
