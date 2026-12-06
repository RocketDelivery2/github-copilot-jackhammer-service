# Read-only static publisher/byte qualification. No execution, downloads, or vault access.
param(
 [Parameter(Mandatory=$true)][string]$RuntimeRoot,
 [Parameter(Mandatory=$true)][ValidateSet('codex.exe','copilot.exe')][string]$Executable,
 [Parameter(Mandatory=$true)][string]$PolicyFile,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$PolicyHash
)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'five-role-kit\deployment\Common.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Assert-Ancestors
# Policy and runtime must be under independently protected local roots. No auto-fix of ACLs.
$policyParent=Split-Path -Parent $PolicyFile
if ((Split-Path -Parent $policyParent) -ne (Get-ProgramDataRoot)) { throw 'Policy must be in a protected direct ProgramData child.' }
Assert-PolicyAcl $policyParent $true
Assert-PolicyAcl $PolicyFile $false
Assert-Pin $PolicyFile $PolicyHash
Assert-PolicyAcl $RuntimeRoot $true
if ((Split-Path -Parent $RuntimeRoot) -ne (Get-ProgramDataRoot)) { throw 'Runtime root must be an admin/SYSTEM-only direct ProgramData child.' }
$policy=Read-BoundedJson $PolicyFile
if (@($policy.PSObject.Properties).Count -ne 3 -or $policy.schema -ne 1 -or $policy.executable -cne $Executable -or @($policy.files).Count -lt 1 -or @($policy.files).Count -gt 250) { throw 'Invalid runtime policy.' }
$expected=@{}; $total=0L
foreach ($f in @($policy.files)) {
 if (@($f.PSObject.Properties).Count -ne 4 -or $f.size -isnot [long] -and $f.size -isnot [int] -or $f.path -cnotmatch '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/){0,5}[A-Za-z0-9_-][A-Za-z0-9_.-]*$' -or $expected.ContainsKey($f.path) -or $f.hash -cnotmatch '^[a-f0-9]{64}$' -or $f.size -lt 1 -or $f.size -gt 536870912) { throw 'Invalid runtime policy entry.' }
 foreach ($part in $f.path.Split('/')) { if ($part.EndsWith('.') -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw 'Unsafe runtime path.' } }
 $expected[$f.path]=$f; $total += [long]$f.size
 if ($total -gt 536870912) { throw 'Runtime byte limit.' }
}
if (-not $expected.ContainsKey($Executable) -or $expected[$Executable].path -cne $Executable) { throw 'Executable missing from policy.' }
$seen=@{}; $count=0; $records=@()
# Walk top-down, refusing reparse points before descent. Protected parent ACL excludes untrusted replacement.
$queue=New-Object 'System.Collections.Generic.Queue[string]'; $queue.Enqueue($RuntimeRoot)
while ($queue.Count -gt 0) {
 $dir=$queue.Dequeue()
 foreach ($item in @(Get-ChildItem -LiteralPath $dir -Force)) {
  $count++; if ($count -gt 250) { throw 'Runtime entry limit.' }
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Runtime reparse point.' }
  $rel=$item.FullName.Substring($RuntimeRoot.Length+1).Replace('\','/')
  if ($rel.Split('/').Count -gt 6 -or $seen.ContainsKey($rel)) { throw 'Runtime path depth or collision.' }; $seen[$rel]=$true
  # Inherited ACLs allowed only when every allow ACE is admin/SYSTEM, with trusted owner.
  $acl=Get-Acl -LiteralPath $item.FullName
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')) { throw 'Untrusted runtime owner.' }
  foreach ($r in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) { if ($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18')) { throw 'Untrusted runtime ACL.' } }
  if ($item.PSIsContainer) { $queue.Enqueue($item.FullName); continue }
  if (-not $expected.ContainsKey($rel) -or $expected[$rel].path -cne $rel) { throw 'Unlisted runtime file.' }
  $f=$expected[$rel]; if ($item.Length -ne $f.size) { throw 'Runtime size drift.' }; Assert-Pin $item.FullName $f.hash
  $certHash=$null
  if ($rel -match '\.(exe|dll|node|sys|ocx|ps1|psm1|psd1|msi)$') {
   if ($f.signerSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Independent signer pin required.' }
   $sig=Get-AuthenticodeSignature -LiteralPath $item.FullName
   if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate) { throw 'Authenticode trust failed.' }
   $sha=[Security.Cryptography.SHA256]::Create(); try { $certHash=[BitConverter]::ToString($sha.ComputeHash($sig.SignerCertificate.RawData)).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
   if ($certHash -cne $f.signerSha256) { throw 'Signer certificate pin drift.' }
  } elseif ($null -ne $f.signerSha256) { throw 'Unexpected signer policy for data file.' }
  Assert-Pin $item.FullName $f.hash
  $records+= [pscustomobject]@{path=$rel;hash=$f.hash;size=$f.size;signerSha256=$certHash}
 }
}
if ($records.Count -ne $expected.Count) { throw 'Runtime inventory incomplete.' }
Assert-Pin $PolicyFile $PolicyHash
[pscustomobject]@{schema=1;status='STATIC_PUBLISHER_AND_BYTE_PINS_PASS';policyHash=$PolicyHash;executable=$Executable;files=@($records | Sort-Object path);loadedDependenciesQualified=$false;executed=$false;liveExecution='SEALED'} | ConvertTo-Json -Depth 6 -Compress
