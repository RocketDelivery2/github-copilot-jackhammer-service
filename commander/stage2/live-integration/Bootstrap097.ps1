# Run only via the hash-pinned inline bootstrap in an admin/SYSTEM-only protected stage.
param([Parameter(Mandatory=$true)][string]$Stage,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ZipHash,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestHash,[Parameter(Mandatory=$true)][ValidateRange(2,500)][int]$EntryCount)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$name='Jackhammer-Commander-Stage2-v0.9.7'
$priorHash='e7c337d33740f1527ba8096ef1571ea7ae73076976dcf6934b7ac6816e0e9688'
$priorManifest='12d3f653d5efccedbeaf69c5be605e6f5eb4a41b03f3cd4351759d8981299cd4'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or -not [Environment]::Is64BitProcess -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run elevated Windows PowerShell 5.1.' }
if ((Get-ExecutionPolicy -Scope Process) -ne 'RemoteSigned' -or (Get-ExecutionPolicy) -ne 'RemoteSigned') { throw 'Invalid execution policy.' }
$parent=Split-Path -Parent $Stage
if ($parent -ne [Environment]::GetFolderPath('CommonApplicationData') -or (Split-Path -Leaf $Stage) -cnotmatch '^JackhammerCommanderStage2-Orchestration-[a-f0-9]{32}$') { throw 'Invalid stage path.' }
$admin=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'); $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$protectedZip=Join-Path $Stage 'release.zip'
function Assert-ReleaseHash([string]$File,[string]$Expected) {
 if (-not (Test-Path -LiteralPath $File -PathType Leaf) -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Expected) { throw "Missing file or SHA-256 mismatch: $File" }
}
Assert-ReleaseHash $protectedZip $ZipHash
function Assert-SafeReleasePath([string]$Path) {
    if ($Path -cnotmatch '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$') { throw "Unsafe archive path: $Path" }
    foreach ($part in $Path.Split('/')) {
        if ($part.EndsWith('.') -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw 'Unsafe path component.' }
    }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($protectedZip)
try {
    $seen = @{}
    foreach ($entry in $archive.Entries) {
        if (-not $entry.FullName.StartsWith($name + '/',[StringComparison]::Ordinal)) { throw 'Unexpected archive root.' }
        $rel = $entry.FullName.Substring($name.Length + 1)
        Assert-SafeReleasePath $rel
        if ($seen.ContainsKey($rel)) { throw 'Duplicate archive path.' }
        $seen[$rel] = $true
    }
    if ($seen.Count -ne $EntryCount) { throw 'Unexpected archive count.' }
} finally { $archive.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($protectedZip,$stage)
$release = Join-Path $stage $name
$manifest = Join-Path $release 'release-manifest.json'
Assert-ReleaseHash $manifest $manifestHash
$inventory = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
if ($inventory.schema -ne 1 -or $inventory.release -cne '0.9.7' -or @($inventory.files).Count -ne ($EntryCount-1)) { throw 'Unexpected release inventory.' }
$expected = @{}
foreach ($entry in $inventory.files) {
    Assert-SafeReleasePath $entry.path
    if ($expected.ContainsKey($entry.path)) { throw 'Duplicate manifest entry.' }
    $expected[$entry.path] = $true
    $file = Join-Path $release ($entry.path.Replace('/','\'))
    Assert-ReleaseHash $file $entry.hash
    if ((Get-Item -LiteralPath $file).Length -ne $entry.size) { throw 'File size drift.' }
}
$count = 0
foreach ($item in @((Get-Item -LiteralPath $release)) + @(Get-ChildItem -LiteralPath $release -Recurse -Force)) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point in release.' }
    $a = Get-Acl -LiteralPath $item.FullName
    if ($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($admin.Value,$system.Value,$identity.User.Value)) { throw 'Unexpected release owner.' }
    foreach ($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -notin @($admin.Value,$system.Value)) { throw 'Untrusted release ACL.' }
    }
    if (-not $item.PSIsContainer) {
        $count++
        if ($item.FullName -ne $manifest -and -not $expected.ContainsKey($item.FullName.Substring($release.Length + 1).Replace('\','/'))) { throw 'Unexpected release file.' }
    }
}
if ($count -ne $EntryCount) { throw 'Extracted file count mismatch.' }
Write-Host 'V097_PROTECTED_RELEASE_VERIFIED' -ForegroundColor Green
foreach ($script in @(Get-ChildItem -LiteralPath $release -Recurse -File -Filter '*.ps1')) {
    $tokens = $null; $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($script.FullName,[ref]$tokens,[ref]$errors)
    if (@($errors).Count -gt 0) { $errors | ForEach-Object { Write-Host $_.ToString() }; throw "PowerShell parse failed: $($script.FullName)" }
    if (@(Get-Item -LiteralPath $script.FullName -Stream '*' | Where-Object {$_.Stream -ieq 'Zone.Identifier'}).Count -ne 0) { throw 'Remote-origin script marker. No automatic unblock.' }
}
Write-Host 'POWERSHELL_PARSE_PASS' -ForegroundColor Green
. (Join-Path $release 'five-role-kit\deployment\Common.ps1')
Assert-Ancestors; Assert-PolicyAcl $stage $true
$candidates = @()
foreach ($d in @(Get-ChildItem -LiteralPath $parent -Directory -Force)) {
    if ($d.Name -cnotmatch '^JackhammerCommanderStage2-Orchestration-[a-f0-9]{32}$' -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    try {
        Assert-PolicyAcl $d.FullName $true
        Assert-Pin (Join-Path $d.FullName 'release.zip') $priorHash
        Assert-Pin (Join-Path $d.FullName 'Jackhammer-Commander-Stage2-v0.9.1\release-manifest.json') $priorManifest
        Assert-PolicyAcl (Join-Path $d.FullName 'offline-install.json') $false
        Assert-PolicyAcl (Join-Path $d.FullName 'offline-complete.json') $false
        $candidates += $d.FullName
    } catch { continue }
}
if ($candidates.Count -eq 0) { throw 'No protected v0.9.1 completion candidate found. Preserve all existing stages.' }
if ($candidates.Count -ne 1) { $candidates | ForEach-Object { Write-Host $_ }; throw 'Multiple prior candidates. Explicit selection required; no installation attempted.' }
$priorStage = $candidates[0]
Write-Host "PRIOR_STAGE=$priorStage"
& (Join-Path $release 'live-integration\Install097.ps1') -PriorStage $priorStage -ReleaseHash $zipHash

$completion=Join-Path $stage 'fixture097\completion097.json'
$result=Read-BoundedJson $completion
if ($result.status -cne 'V097_OFFLINE_TRUST_COMPLETE' -or $result.anchorStatus -cne 'SIGNED_TERMINAL_VERIFIED' -or $result.jobProbe -cne 'NESTED_JOB_TIMEOUT_REPORTED_EMPTY' -or $result.completed -ne 8 -or $result.terminationConfirmed -ne 8 -or $result.held -ne 0 -or $result.spent -ne 22100 -or $result.actualApiCalls -ne 0 -or $result.liveExecution -cne 'SEALED') { throw 'Unexpected fixture completion.' }
Write-Host "COMPLETION=$completion"
Write-Host "COMPLETION_SHA256=$(Get-Sha $completion)"
Write-Host "AUTHORITY_PIN=$($result.authorityPin)"
Write-Host "AUDIT_HEAD=$($result.auditHead)"
Write-Host 'V097_BOOTSTRAP_COMPLETE' -ForegroundColor Green
