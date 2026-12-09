# Windows PowerShell 5.1. Only a newly created synthetic fixture is modified.
param([Parameter(Mandatory=$true)][string]$Helper)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$dir = Join-Path $PSScriptRoot ('identity-fixture-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
$acl = Get-Acl -LiteralPath $dir
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($sid)
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid,[System.Security.AccessControl.FileSystemRights]::FullControl,([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit),[System.Security.AccessControl.PropagationFlags]::None,[System.Security.AccessControl.AccessControlType]::Allow)
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $dir -AclObject $acl
$file = Join-Path $dir 'fixture.dpapi'
$clear = [Text.Encoding]::UTF8.GetBytes('JH_V060_SYNTHETIC_CANARY')
$entropy = [Text.Encoding]::UTF8.GetBytes('Jackhammer.Stage2.v060.fixture-only')
try {
    $enc = [System.Security.Cryptography.ProtectedData]::Protect($clear,$entropy,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [IO.File]::WriteAllBytes($file,$enc)
    $seen = & $Helper sid
    if ($LASTEXITCODE -ne 0 -or $seen -ne $sid.Value) { throw 'SID probe failed.' }
    $seen = & $Helper check $sid.Value $file $sid.Value 'S-1-5-18'
    if ($LASTEXITCODE -ne 0 -or $seen -ne 'OK') { throw 'Private fixture ACL check failed.' }
    $seen = & $Helper decrypt-fixture $sid.Value $file
    if ($LASTEXITCODE -ne 0 -or $seen -ne 'JH_V060_SYNTHETIC_CANARY') { throw 'Synthetic DPAPI round-trip failed.' }
    $seen = & $Helper decrypt-fixture 'S-1-5-18' $file
    if ($LASTEXITCODE -eq 0 -or $null -ne $seen) { throw 'Wrong SID was accepted.' }
    $seen = & $Helper decrypt-live $sid.Value $file
    if ($LASTEXITCODE -eq 0 -or $null -ne $seen) { throw 'Live vault release seal failed.' }
    $fAcl = Get-Acl -LiteralPath $file
    $everyone = [System.Security.Principal.SecurityIdentifier]::new('S-1-1-0')
    $fAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($everyone,[System.Security.AccessControl.FileSystemRights]::Read,[System.Security.AccessControl.AccessControlType]::Allow))
    Set-Acl -LiteralPath $file -AclObject $fAcl
    $seen = & $Helper decrypt-fixture $sid.Value $file
    if ($LASTEXITCODE -eq 0 -or $null -ne $seen) { throw 'Broad ACL was accepted.' }
    Write-Host 'IdentityVault fixture: SID, private ACL, DPAPI synthetic canary, wrong SID, live seal and broad ACL rejection PASSED.'
} finally {
    [Array]::Clear($clear,0,$clear.Length)
    # Retain fixture directory for diagnostics; contains only a synthetic DPAPI canary, not a real credential.
    Write-Host "IdentityVault synthetic fixture preserved: $dir"
}
