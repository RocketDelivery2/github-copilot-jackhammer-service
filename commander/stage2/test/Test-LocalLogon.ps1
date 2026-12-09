# Windows-only offline preflight. No account creation or persistent writes.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\deployment\Common.ps1')
. (Join-Path $PSScriptRoot '..\deployment\LocalLogon.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy
$expected=[Environment]::GetFolderPath('CommonApplicationData')
if ((Get-ProgramDataRoot) -ne $expected) { throw 'Machine Common AppData does not match administrator known folder.' }
$saved=@{}
try {
    foreach ($name in @('ProgramData','ALLUSERSPROFILE')) { $saved[$name]=[Environment]::GetEnvironmentVariable($name,'Process'); [Environment]::SetEnvironmentVariable($name,$null,'Process') }
    if ((Get-ProgramDataRoot) -ne $expected) { throw 'Machine Common AppData depends on environment.' }
} finally { foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') } }
Write-Host 'PROGRAMDATA_INDEPENDENCE_UNIT_PASS'
$a=$null; $b=$null; $decoded=$null; $ptrA=[IntPtr]::Zero; $ptrB=[IntPtr]::Zero; $ptrDecoded=[IntPtr]::Zero
try {
    $a=New-LocalLogonSecret; $b=New-LocalLogonSecret
    if ($a.Length -ne 68 -or $b.Length -ne 68 -or -not $a.IsReadOnly() -or -not $b.IsReadOnly()) { throw 'Generated secret shape invalid.' }
    $cipher=ConvertFrom-SecureString -SecureString $a
    $decoded=ConvertTo-SecureString -String $cipher
    if ($decoded.Length -ne $a.Length) { throw 'DPAPI roundtrip length mismatch.' }
    $ptrA=[Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($a)
    $ptrB=[Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($b)
    $ptrDecoded=[Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($decoded)
    $different=$false
    for ($i=0;$i -lt $a.Length;$i++) {
        $x=[Runtime.InteropServices.Marshal]::ReadInt16($ptrA,2*$i)
        if ($x -ne [Runtime.InteropServices.Marshal]::ReadInt16($ptrB,2*$i)) { $different=$true }
        if ($x -ne [Runtime.InteropServices.Marshal]::ReadInt16($ptrDecoded,2*$i)) { throw 'DPAPI roundtrip mismatch.' }
    }
    if (-not $different) { throw 'Generated secrets unexpectedly identical.' }
    Write-Host 'LOCAL_LOGON_DPAPI_UNIT_PASS'
} finally {
    foreach ($ptr in @($ptrA,$ptrB,$ptrDecoded)) { if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($ptr) } }
    foreach ($secret in @($a,$b,$decoded)) { if ($null -ne $secret) { $secret.Dispose() } }
}

# A disposable test string, not an account password. Test the actual encrypted record roundtrip shape.
$fixture=ConvertTo-SecureString -String 'SyntheticFixtureOnly123!' -AsPlainText -Force
$copy=$null; $roundtrip=$null
try {
    $copy=$fixture.Copy(); $copy.MakeReadOnly(); $roundtrip=ConvertTo-SecureString -String (ConvertFrom-SecureString -SecureString $copy)
    if ($copy.Length -ne $fixture.Length -or $roundtrip.Length -ne $fixture.Length -or -not $copy.IsReadOnly()) { throw 'Shared lab secure-string fixture failed.' }
    Write-Host 'SHARED_LAB_LOGON_UNIT_PASS'
} finally { foreach ($s in @($fixture,$copy,$roundtrip)) { if ($null -ne $s) { $s.Dispose() } } }
