# Windows PowerShell 5.1 / .NET Framework 4.8. No live provider access.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:AdminSid = 'S-1-5-32-544'
$script:SystemSid = 'S-1-5-18'
$script:Roles = @('operator','commander','copilot','codex','reviewer')
function Get-AccountDescription([string]$Id,[string]$Role) {
    if ($Id -cnotmatch '^[a-f0-9]{32}$' -or $Role -cnotin $script:Roles) { throw 'Invalid account description identity.' }
    $description = "JH091 $Id $Role"
    if ($description.Length -gt 48) { throw 'Account description exceeds Windows limit.' }
    return $description
}
function Get-CurrentSid { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
function Test-IsAdministrator { $p = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()); $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
function Assert-Host {
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1 -or -not [Environment]::Is64BitProcess) { throw 'Use 64-bit Windows PowerShell 5.1.' }
}
function Assert-DeploymentExecutionPolicy {
    foreach ($scope in @('MachinePolicy','UserPolicy')) {
        if ((Get-ExecutionPolicy -Scope $scope) -notin @('Undefined','RemoteSigned')) { throw "Enforced PowerShell execution policy incompatible: $scope" }
    }
}
function Assert-Administrator { Assert-Host; if (-not (Test-IsAdministrator)) { throw 'Use an elevated Windows PowerShell 5.1 window.' } }
function Assert-LocalPath([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or $Path.Substring(2).Contains(':') -or $Path -ne [IO.Path]::GetFullPath($Path)) { throw "Noncanonical local path: $Path" }
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path))
    if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS') { throw 'A fixed local NTFS volume is required.' }
    $current = [IO.Path]::GetPathRoot($Path)
    foreach ($part in $Path.Substring($current.Length).Split('\')) {
        if ([string]::IsNullOrWhiteSpace($part) -or $part.EndsWith('.') -or $part.EndsWith(' ')) { throw 'Unsafe path component.' }
        $current = Join-Path $current $part
        $attributes = [IO.File]::GetAttributes($current)
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Reparse point rejected: $current" }
    }
}
# Machine registry source is independent of the alternate user's sanitized environment.
function Get-ProgramDataRoot {
    $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
    $key=$null
    try {
        $key=$base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders',$false)
        if ($null -eq $key -or $key.GetValueKind('Common AppData') -ne [Microsoft.Win32.RegistryValueKind]::String) { throw 'Machine Common AppData registry value missing or not a literal string.' }
        $parent=$key.GetValue('Common AppData',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if ($parent -isnot [string] -or [string]::IsNullOrWhiteSpace($parent)) { throw 'Machine Common AppData path missing.' }
        Assert-LocalPath $parent
        return $parent
    } finally { if ($null -ne $key) { $key.Dispose() }; $base.Dispose() }
}
function Assert-Root([string]$Root) {
    Assert-LocalPath $Root
    $parent = Get-ProgramDataRoot
    if ([IO.Path]::GetDirectoryName($Root) -ne $parent -or [IO.Path]::GetFileName($Root) -cnotmatch '^JackhammerCommanderStage2-Deployment-[a-f0-9]{32}$') { throw "Deployment root parent/name rejected; expected machine ProgramData '$parent', actual '$Root'." }
    if (-not [IO.Directory]::Exists($Root)) { throw 'Deployment root is not a directory.' }
}
function Get-Sha([string]$Path) { Assert-LocalPath $Path; (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Confirm-Exact([string]$Phrase) { Write-Host "Required local approval: $Phrase"; if ((Read-Host 'Enter the exact phrase') -cne $Phrase) { throw 'Approval not granted; stopped.' } }
function Get-ApprovalDigest([string]$Payload) {
    if ($Payload -cnotmatch '\A[A-Z0-9a-z -]+\z' -or $Payload.Length -gt 1024) { throw 'Invalid approval payload.' }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Payload)))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
}
function Confirm-BoundApproval([string]$Action,[string]$Payload) {
    if ($Action -cnotin @('RECOVER','QUALIFY','PROVISION')) { throw 'Invalid approval action.' }
    $digest=Get-ApprovalDigest $Payload
    Write-Host "Approval payload: $Payload"
    Write-Host "Approval SHA-256: $digest"
    Confirm-Exact "$Action JH091 $($digest.Substring(0,24))"
    return $digest
}
function Assert-LocalScript([string]$Path) {
    Assert-LocalPath $Path
    if (@(Get-Item -LiteralPath $Path -Stream '*' -ErrorAction Stop | Where-Object { $_.Stream -ieq 'Zone.Identifier' }).Count -ne 0) { throw "Remote-origin marker present; review provenance. No automatic unblock: $Path" }
}
function New-PolicyAcl([bool]$Directory,[string[]]$Writers=@(),[string[]]$Readers=@()) {
    if ($Directory) { $acl = New-Object Security.AccessControl.DirectorySecurity; $flags = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit } else { $acl = New-Object Security.AccessControl.FileSecurity; $flags = [Security.AccessControl.InheritanceFlags]::None }
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($script:AdminSid))
    $ids = @($script:AdminSid,$script:SystemSid) + $Writers + $Readers | Select-Object -Unique
    foreach ($id in $ids) {
        if ($id -in @($script:AdminSid,$script:SystemSid)) { $rights = [Security.AccessControl.FileSystemRights]::FullControl }
        elseif ($id -in $Writers) { $rights = [Security.AccessControl.FileSystemRights]::Modify }
        else { $rights = [Security.AccessControl.FileSystemRights]::ReadAndExecute }
        $rule = [Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($id),$rights,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    return $acl
}
function New-PolicyDirectory([string]$Path,[string[]]$Writers=@(),[string[]]$Readers=@()) {
    if (Test-Path -LiteralPath $Path) { throw "Refusing existing path: $Path" }
    Assert-LocalPath ([IO.Path]::GetDirectoryName($Path))
    [IO.Directory]::CreateDirectory($Path,(New-PolicyAcl $true $Writers $Readers)) | Out-Null
    Assert-PolicyAcl $Path $true $Writers $Readers
}
function Set-PolicyAcl([string]$Path,[bool]$Directory,[string[]]$Writers=@(),[string[]]$Readers=@()) {
    Assert-LocalPath $Path
    Set-Acl -LiteralPath $Path -AclObject (New-PolicyAcl $Directory $Writers $Readers)
    Assert-PolicyAcl $Path $Directory $Writers $Readers
}
function Assert-PolicyAcl([string]$Path,[bool]$Directory,[string[]]$Writers=@(),[string[]]$Readers=@()) {
    Assert-LocalPath $Path
    $a = Get-Acl -LiteralPath $Path
    $e = New-PolicyAcl $Directory $Writers $Readers
    $sections = [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access
    if (-not $a.AreAccessRulesProtected -or -not $a.AreAccessRulesCanonical -or $a.GetSecurityDescriptorSddlForm($sections) -cne $e.GetSecurityDescriptorSddlForm($sections)) {
        # Windows may reorder equal-priority allow ACEs. Compare normalized ACEs and owner, not textual order.
        if (-not $a.AreAccessRulesProtected -or -not $a.AreAccessRulesCanonical -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $script:AdminSid) { throw "ACL owner/protection drift: $Path" }
        $actual = @($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value):$([int]$_.FileSystemRights):$($_.AccessControlType):$($_.InheritanceFlags):$($_.PropagationFlags):$($_.IsInherited)" } | Sort-Object)
        $expected = @($e.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value):$([int]$_.FileSystemRights):$($_.AccessControlType):$($_.InheritanceFlags):$($_.PropagationFlags):$($_.IsInherited)" } | Sort-Object)
        if (($actual -join '|') -cne ($expected -join '|')) { throw "ACL rules drift: $Path" }
    }
}
function Write-NewBytes([string]$Path,[byte[]]$Bytes) {
    Assert-LocalPath ([IO.Path]::GetDirectoryName($Path))
    $stream = [IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $stream.Write($Bytes,0,$Bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}
function Write-NewJson([string]$Path,$Value) { $raw = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 15 -Compress)); if ($raw.Length -gt 65536) { throw 'JSON exceeds bound.' }; Write-NewBytes $Path $raw }
function Read-BoundedJson([string]$Path) { Assert-LocalPath $Path; $f = Get-Item -LiteralPath $Path -Force; if ($f.PSIsContainer -or $f.Length -lt 1 -or $f.Length -gt 65536) { throw "Invalid JSON file size: $Path" }; [IO.File]::ReadAllText($Path,[Text.UTF8Encoding]::new($false,$true)) | ConvertFrom-Json }
function Assert-Pin([string]$File,[string]$Hash) { if ($Hash -cnotmatch '^[a-f0-9]{64}$' -or (Get-Sha $File) -cne $Hash) { throw "File pin mismatch: $File" } }
function Get-RolePath([string]$Root,[string]$Role) { if ($Role -cnotin $script:Roles) { throw 'Invalid role.' }; Join-Path $Root ('roles\' + $Role) }
function Assert-Manifest([string]$Root,[string]$ManifestHash,[ValidateSet('0.9.1')][string]$ExpectedRelease='0.9.1') {
    Assert-Root $Root
    $manifestFile = Join-Path $Root 'manifest.json'; Assert-Pin $manifestFile $ManifestHash
    $m = Read-BoundedJson $manifestFile
    if ($m.schema -ne 1 -or $m.release -cne $ExpectedRelease -or @($m.files).Count -gt 300 -or @($m.files).Count -lt 10) { throw 'Invalid deployment manifest.' }
    $names = @{}
    foreach ($f in $m.files) {
        if ($f.path -cnotmatch '^(layout\.json|trusted/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*)$' -or $names.ContainsKey($f.path)) { throw 'Unsafe manifest entry.' }
        foreach ($part in $f.path.Split('/')) { if ($part.EndsWith('.') -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw 'Unsafe manifest path.' } }
        $names[$f.path] = $true
        $file = Join-Path $Root ($f.path.Replace('/','\')); $info = Get-Item -LiteralPath $file -Force
        if ($info.PSIsContainer -or $info.Length -ne $f.size -or $info.Length -gt 268435456) { throw 'Manifest size mismatch.' }
        Assert-Pin $file $f.hash
    }
    foreach ($name in @('layout.json','trusted/runtime/node.exe','trusted/runtime/copilot.exe','trusted/runtime/JobRunner.exe','trusted/runtime/IdentityVault.exe','trusted/app/deployment/preflight.mjs','trusted/app/deployment/Common.ps1','trusted/app/deployment/RoleProbe.ps1','trusted/app/deployment/Stage-Credential.ps1','trusted/app/deployment/RoleStage.ps1','trusted/app/production/cli.mjs')) { if (-not $names.ContainsKey($name)) { throw "Missing trusted file: $name" } }
    $layout = Read-BoundedJson (Join-Path $Root 'layout.json')
    if ($layout.release -cne $ExpectedRelease -or $layout.id -cne $m.id -or [IO.Path]::GetFileName($Root) -cne ('JackhammerCommanderStage2-Deployment-' + $m.id)) { throw 'Deployment identity drift.' }
    if ($ExpectedRelease -ceq '0.9.1') {
        if ($layout.logonMode -cnotin @('generated') -or $null -ne $layout.recovery -or $layout.accountOriginId -cne $layout.id) { throw 'Deployment logon mode invalid.' }
    }
    Assert-Pin $layout.systemPowerShell.file $layout.systemPowerShell.hash
    Assert-Pin $layout.compiler.file $layout.compiler.hash
    return $layout
}
# For fixed, verified offline native probes. Never invokes a shell or uses ambient $LASTEXITCODE.
function Invoke-ProbeNative([string]$File,[string[]]$Arguments,[string]$WorkingDirectory) {
    Assert-LocalPath $File; Assert-LocalPath $WorkingDirectory
    if (-not [IO.File]::Exists($File) -or -not [IO.Directory]::Exists($WorkingDirectory)) { throw 'Native probe path invalid.' }
    foreach ($arg in $Arguments) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'Unsafe native probe argument.' } }
    $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$File; $si.Arguments=($Arguments | ForEach-Object {'"'+$_+'"'}) -join ' '; $si.WorkingDirectory=$WorkingDirectory
    $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $systemDirectory=[Environment]::SystemDirectory; $windowsDirectory=[IO.Path]::GetDirectoryName($systemDirectory)
    Assert-LocalPath $systemDirectory; Assert-LocalPath $windowsDirectory
    $tempDirectory=$WorkingDirectory
    if (-not (Test-IsAdministrator)) { $tempDirectory=[Environment]::GetEnvironmentVariable('TEMP','Process'); if ([string]::IsNullOrWhiteSpace($tempDirectory)) { throw 'Native probe TEMP missing.' }; Assert-LocalPath $tempDirectory }
    $si.EnvironmentVariables.Clear(); $si.EnvironmentVariables['SystemRoot']=$windowsDirectory; $si.EnvironmentVariables['WINDIR']=$windowsDirectory; $si.EnvironmentVariables['PATH']=$systemDirectory; $si.EnvironmentVariables['ProgramData']=Get-ProgramDataRoot; $si.EnvironmentVariables['ALLUSERSPROFILE']=$si.EnvironmentVariables['ProgramData']; $si.EnvironmentVariables['SystemDrive']=[IO.Path]::GetPathRoot($windowsDirectory).TrimEnd('\'); $si.EnvironmentVariables['TEMP']=$tempDirectory; $si.EnvironmentVariables['TMP']=$tempDirectory
    $proc=New-Object Diagnostics.Process; $proc.StartInfo=$si; $label=[IO.Path]::GetFileName($File)
    try {
        try { if (-not $proc.Start()) { throw 'Process.Start returned false.' } } catch { throw "Native probe launch failed ($label): $($_.Exception.GetBaseException().Message)" }
        $proc.StandardInput.Close(); $outTask=$proc.StandardOutput.ReadToEndAsync(); $errTask=$proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(10000)) { try { $proc.Kill() } catch {}; throw "Native probe timed out ($label); no further probes." }
        if (-not $outTask.Wait(2000) -or -not $errTask.Wait(2000)) { throw "Native probe output completion unknown ($label)." }
        if ($outTask.Result.Length -gt 4096 -or $errTask.Result.Length -gt 4096) { throw "Native probe output exceeded bound ($label)." }
        return [pscustomobject]@{ExitCode=$proc.ExitCode;Stdout=$outTask.Result.TrimEnd([char[]]@([char]13,[char]10));Stderr=$errTask.Result}
    } finally { $proc.Dispose() }
}
function Assert-ProbeNativeResult($Result,[int]$ExpectedExit,[string]$ExpectedOutput,[string]$Check) {
    if ($Result.ExitCode -ne $ExpectedExit -or $Result.Stdout -cne $ExpectedOutput -or $Result.Stderr.Length -ne 0) { throw "Native probe failed ($Check): exit $($Result.ExitCode); expected $ExpectedExit; stdout match $($Result.Stdout -ceq $ExpectedOutput); stderr length $($Result.Stderr.Length)." }
}
function Invoke-NodeChecked([string]$Root,[string[]]$Arguments) {
    $node = Join-Path $Root 'trusted\runtime\node.exe'
    foreach ($arg in $Arguments) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'Unsafe native argument.' } }
    $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$node; $si.Arguments=($Arguments | ForEach-Object {'"'+$_+'"'}) -join ' '; $si.WorkingDirectory=Join-Path $Root 'trusted'
    $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $si.EnvironmentVariables.Clear(); $si.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath('Windows'); $si.EnvironmentVariables['WINDIR']=$si.EnvironmentVariables['SystemRoot']; $si.EnvironmentVariables['PATH']=[Environment]::SystemDirectory
    $p=New-Object Diagnostics.Process; $p.StartInfo=$si
    try { if (-not $p.Start()) { throw 'Node launch failed.' }; $p.StandardInput.Close(); $out=$p.StandardOutput.ReadToEndAsync(); $err=$p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(120000)) { try { $p.Kill() } catch {}; throw 'Node preflight timed out; preserve evidence, do not retry.' }
        if (-not $out.Wait(2000) -or -not $err.Wait(2000) -or $p.ExitCode -ne 0 -or $out.Result.Length -gt 65536 -or $err.Result.Length -ne 0) { throw "Pinned Node preflight failed (exit $($p.ExitCode)); preserve evidence." }
        return $out.Result
    } finally { $p.Dispose() }
}
function Assert-Role([string]$Role,$Layout) {
    if ($Role -cnotin $script:Roles -or (Get-CurrentSid) -cne $Layout.identities.$Role -or (Test-IsAdministrator)) { throw 'Wrong role SID or administrator token.' }
}
function Get-RoleSids($Layout) { @($script:Roles | ForEach-Object { $Layout.identities.$_ }) }
function Assert-Accounts($Layout) {
    $origin=$Layout.id; if ($Layout.release -ceq '0.9.1') { $origin=$Layout.accountOriginId }; if ($origin -cnotmatch '^[a-f0-9]{32}$') { throw 'Account origin invalid.' }
    $ids=@(Get-RoleSids $Layout); if ($ids.Count -ne 5 -or @($ids | Select-Object -Unique).Count -ne 5) { throw 'Five distinct SIDs required.' }
    $admins = @(Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]::new($script:AdminSid)) -ErrorAction Stop | ForEach-Object { $_.SID.Value })
    foreach ($r in $script:Roles) {
        $u = Get-LocalUser -Name $Layout.accounts.$r -ErrorAction Stop
        $prefix=@{operator='o';commander='c';copilot='p';codex='d';reviewer='r'}[$r]
        if ($u.Name -cne ('jh9'+$prefix+$origin.Substring(0,12)) -or $u.Description -cne (Get-AccountDescription $origin $r) -or -not $u.Enabled -or $u.SID.Value -cne $Layout.identities.$r -or $u.SID.Value -in $admins) { throw "Account drift or administrator membership: $r" }
    }
}
function Assert-DeploymentAcl([string]$Root,$Layout) {
    Assert-Ancestors
    $all=Get-RoleSids $Layout; $o=$Layout.identities.operator; $c=$Layout.identities.commander; $p=$Layout.identities.copilot
    foreach ($rel in @('trusted','trusted\app','trusted\runtime','roles','qualification')) { Assert-PolicyAcl (Join-Path $Root $rel) $true @() $all }
    Assert-PolicyAcl $Root $true @() $all
    Assert-PolicyAcl (Join-Path $Root 'layout.json') $false @() $all
    Assert-PolicyAcl (Join-Path $Root 'manifest.json') $false @() $all
    # Walk only the trusted source subtree, never provider-controlled home/vault.
    foreach ($dir in @('src','bridge','production','deployment','native')) { Assert-PolicyAcl (Join-Path $Root ('trusted\app\'+$dir)) $true @() $all }
    $m=Read-BoundedJson (Join-Path $Root 'manifest.json')
    foreach ($f in $m.files) { if ($f.path -ne 'layout.json') { Assert-PolicyAcl (Join-Path $Root ($f.path.Replace('/','\'))) $false @() $all } }
    Assert-PolicyAcl (Join-Path $Root 'config') $true @($o) @($all | Where-Object { $_ -ne $o })
    Assert-PolicyAcl (Join-Path $Root 'admin-evidence') $true
    foreach ($r in $script:Roles) {
        $d=Get-RolePath $Root $r; $sid=$Layout.identities.$r
        Assert-PolicyAcl $d $true @() $all; Assert-PolicyAcl (Join-Path $d 'home') $true @($sid)
        if ($r -ne 'operator') {
            Assert-PolicyAcl (Join-Path $d 'vault') $true @($sid)
            $mail=Join-Path $d 'mailbox'; Assert-PolicyAcl $mail $true @($o) @($sid)
            Assert-PolicyAcl (Join-Path $mail 'inbox') $true @($o) @($sid)
            Assert-PolicyAcl (Join-Path $mail 'outbox') $true @($sid) @($o)
        }
    }
}

function Assert-Ancestors {
    # Do not alter host ACLs. Reject dangerous effective allow ACEs on ProgramData or drive root.
    $parent=Get-ProgramDataRoot; if ($parent -ne [Environment]::GetFolderPath('CommonApplicationData')) { throw 'Administrator common data folder disagrees with machine registry.' }; Assert-LocalPath $parent
    $trusted=@($script:AdminSid,$script:SystemSid)
    try { $trusted+=([Security.Principal.NTAccount]::new('NT SERVICE','TrustedInstaller').Translate([Security.Principal.SecurityIdentifier])).Value } catch { }
    $mask=[Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
    for ($item=[IO.DirectoryInfo]::new($parent); $null -ne $item; $item=$item.Parent) {
        $dir=$item.FullName
        $acl=Get-Acl -LiteralPath $dir
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw "Untrusted ancestor owner: $dir" }
        foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and ($rule.FileSystemRights -band $mask) -ne 0 -and $rule.IdentityReference.Value -notin $trusted) { throw "Potentially writable ancestor: $dir. Do not relax this check or change host ACLs automatically." }
        }
    }
}
