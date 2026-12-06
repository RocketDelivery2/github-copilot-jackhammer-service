# Admin-only, separately approved staging candidate. Not invoked by provisioning or qualification.
# Invoke only from reviewed protected deployment after Windows qualification review.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$ManifestHash,[Parameter(Mandatory=$true)][string]$QualificationHash,[Parameter(Mandatory=$true)][ValidateSet('commander','copilot','codex','reviewer')][string]$Role,[switch]$Fixture)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'LocalLogon.ps1')
Assert-Administrator; Assert-DeploymentExecutionPolicy; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
$layout=Assert-Manifest $Root $ManifestHash; Assert-Accounts $layout; Assert-DeploymentAcl $Root $layout
if ($PSScriptRoot -cne (Join-Path $Root 'trusted\app\deployment')) { throw 'Use only the protected deployed script.' }
$qFile=Join-Path $Root 'qualification.json'; Assert-Pin $qFile $QualificationHash; Assert-PolicyAcl $qFile $false @() (Get-RoleSids $layout)
$q=Read-BoundedJson $qFile
if ($q.schema -ne 1 -or $q.release -cne '0.9.1' -or $q.status -cne 'FIVE_ROLE_FIXTURE_PASS' -or $q.manifestHash -cne $ManifestHash -or $q.deploymentId -cne $layout.id -or $q.runId -cnotmatch '^[a-f0-9]{32}$') { throw 'QUALIFICATION_REQUIRED' }
$keys=@('sid','trustedReadOnly','privateHome','vaultAcl','dpapi','mailboxAcl','liveSeal','runtime','adminEvidenceDenied','homeFileAcl','actualMailboxAcl')
foreach ($r in $script:Roles) {
    if ($q.tests.$r -isnot [bool] -or -not $q.tests.$r -or $q.identities.$r -cne $layout.identities.$r) { throw 'ROLE_QUALIFICATION_REQUIRED' }
    $reportFile=Join-Path $Root ("admin-evidence\$($q.runId)-$r-report.json"); Assert-PolicyAcl $reportFile $false; Assert-Pin $reportFile $q.reportHashes.$r
    $report=Read-BoundedJson $reportFile
    if ($report.schema -ne 1 -or $report.runId -cne $q.runId -or $report.role -cne $r -or $report.sid -cne $layout.identities.$r -or $report.phase -cne 'verify' -or $report.manifestHash -cne $ManifestHash -or $report.status -cne 'PASS' -or @($report.checks.PSObject.Properties).Count -ne $keys.Count) { throw 'ROLE_REPORT_INVALID' }
    foreach ($k in $keys) { if ($report.checks.$k -isnot [bool] -or -not $report.checks.$k) { throw 'ROLE_REPORT_CHECK_FAILED' } }
}
$mode='provider'; $leaf='key.dpapi'; if ($Fixture) { $mode='fixture'; $leaf='staging-fixture.dpapi' }
$vault=Join-Path (Get-RolePath $Root $Role) 'vault'; $file=Join-Path $vault $leaf; $claim=Join-Path $Root ("admin-evidence\stage-$Role-$mode-claim.json"); $receipt=Join-Path $Root ("admin-evidence\stage-$Role-$mode-receipt.json")
if (-not $Fixture) {
    $fixtureReceipt=Join-Path $Root ("admin-evidence\stage-$Role-fixture-receipt.json"); Assert-PolicyAcl $fixtureReceipt $false; $f=Read-BoundedJson $fixtureReceipt
    $fixtureClaim=Join-Path $Root ("admin-evidence\stage-$Role-fixture-claim.json"); Assert-PolicyAcl $fixtureClaim $false; Assert-Pin $fixtureClaim $f.claimHash
    if ($f.status -cne 'SYNTHETIC_STAGING_PASS' -or $f.role -cne $Role -or $f.sid -cne $layout.identities.$Role -or $f.manifestHash -cne $ManifestHash -or $f.qualificationHash -cne $QualificationHash) { throw 'SYNTHETIC_STAGING_REQUIRED' }
    Assert-Pin (Join-Path $vault 'staging-fixture.dpapi') $f.ciphertextHash
}
if ((Test-Path -LiteralPath $file) -or (Test-Path -LiteralPath $claim) -or (Test-Path -LiteralPath $receipt)) { throw 'STAGING_EXISTS_OR_AMBIGUOUS_NO_REPLAY' }
$probe=Join-Path $PSScriptRoot 'RoleStage.ps1'; Assert-LocalScript $probe; Assert-LocalScript (Join-Path $PSScriptRoot 'Common.ps1')
$payload="STAGE JH091 $($layout.id) $ManifestHash $QualificationHash $Role $($layout.identities.$Role) $mode"; $approvalDigest=Get-ApprovalDigest $payload
if (-not $Fixture) { Write-Host "Approval payload: $payload"; Confirm-Exact "STAGE JH091 $($approvalDigest.Substring(0,24))" } else { Write-Host "Synthetic staging probe: $Role (no provider credential)" }
# Prompt only for the provider secret, never a Windows password. No transcript/output/arguments contain the value.
$password=$null; $secret=$null; $ptr=[IntPtr]::Zero; $bytes=$null; $proc=$null; $si=$null
try {
    $password=Read-LocalLogonSecret $Root $layout $Role
    if ($Fixture) { $bytes=[Text.Encoding]::ASCII.GetBytes('JH091_SYNTHETIC_STAGE_ONLY') }
    else {
    $secret=Read-Host 'Dedicated provider credential (masked; not a Windows password)' -AsSecureString
    if ($secret.Length -lt 1 -or $secret.Length -gt 4096) { throw 'CREDENTIAL_SIZE_INVALID' }
    $bytes=New-Object byte[] $secret.Length; $ptr=[Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($secret)
    for ($i=0;$i -lt $bytes.Length;$i++) { $ch=[Runtime.InteropServices.Marshal]::ReadInt16($ptr,2*$i); if ($ch -lt 33 -or $ch -gt 126) { throw 'CREDENTIAL_FORMAT_INVALID' }; $bytes[$i]=[byte]$ch }
    }
    $null=Assert-Manifest $Root $ManifestHash; Assert-Accounts $layout; Assert-Pin $qFile $QualificationHash
    Write-NewJson $claim @{schema=1;role=$Role;sid=$layout.identities.$Role;manifestHash=$ManifestHash;qualificationHash=$QualificationHash;approvalDigest=$approvalDigest;mode=$mode;status='STAGING_CLAIMED_NO_REPLAY'}; Set-PolicyAcl $claim $false
    $helper=Join-Path $Root 'trusted\runtime\JobRunner.exe'; $args=@('90000',$layout.systemPowerShell.file,'-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',$probe,'-Root',$Root,'-ManifestHash',$ManifestHash,'-QualificationHash',$QualificationHash,'-Role',$Role,'-Mode',$mode)
    foreach ($arg in $args) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'UNSAFE_ARGUMENT' } }
    $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$helper; $si.Arguments=($args | ForEach-Object {'"'+$_+'"'}) -join ' '; $si.WorkingDirectory=Join-Path $Root 'trusted'; $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.UserName=$layout.accounts.$Role; $si.Domain=$env:COMPUTERNAME; $si.Password=$password; $si.LoadUserProfile=$true; $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $si.EnvironmentVariables.Clear(); $si.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath('Windows'); $si.EnvironmentVariables['WINDIR']=$si.EnvironmentVariables['SystemRoot']; $si.EnvironmentVariables['PATH']=[Environment]::SystemDirectory; $si.EnvironmentVariables['ProgramData']=Get-ProgramDataRoot; $si.EnvironmentVariables['ALLUSERSPROFILE']=$si.EnvironmentVariables['ProgramData']; $si.EnvironmentVariables['SystemDrive']=[IO.Path]::GetPathRoot($si.EnvironmentVariables['SystemRoot']).TrimEnd('\'); $si.EnvironmentVariables['TEMP']=Join-Path (Get-RolePath $Root $Role) 'home'; $si.EnvironmentVariables['TMP']=$si.EnvironmentVariables['TEMP']
    $proc=New-Object Diagnostics.Process; $proc.StartInfo=$si
    if (-not $proc.Start()) { throw 'STAGING_LAUNCH_UNKNOWN' }
    $stdout=$proc.StandardOutput.ReadToEndAsync(); $stderr=$proc.StandardError.ReadToEndAsync()
    # Use raw bytes; StreamWriter.Close may emit an encoding preamble, so close the base stream instead.
    $pipe=$proc.StandardInput.BaseStream; $send=$pipe.WriteAsync($bytes,0,$bytes.Length)
    if (-not $send.Wait(5000)) { throw 'STAGING_PIPE_UNKNOWN' }; $pipe.Close()
    if (-not $proc.WaitForExit(95000) -or -not $stdout.Wait(2000) -or -not $stderr.Wait(2000)) { throw 'STAGING_TERMINATION_UNKNOWN' }
    if ($proc.ExitCode -ne 0 -or $stdout.Result.Trim() -cne "SEALED_CREDENTIAL_STAGED $Role $mode" -or $stderr.Result.Length -ne 0) { throw 'STAGING_FAILED_NO_REPLAY' }
    Assert-LocalPath $file; $len=(Get-Item -LiteralPath $file).Length; if ($len -lt 1 -or $len -gt 16384) { throw 'CIPHERTEXT_SIZE_INVALID' }
    $status='SEALED_CREDENTIAL_STAGED_NOT_VALIDATED'; if ($Fixture) { $status='SYNTHETIC_STAGING_PASS' }
    Write-NewJson $receipt @{schema=1;role=$Role;sid=$layout.identities.$Role;manifestHash=$ManifestHash;qualificationHash=$QualificationHash;claimHash=(Get-Sha $claim);ciphertextHash=(Get-Sha $file);mode=$mode;status=$status}; Set-PolicyAcl $receipt $false
    Write-Host "$status $Role. No provider authentication or inference performed."
} catch { if ($null -ne $proc) { try { if (-not $proc.HasExited) { $proc.Kill() } } catch {} }; throw 'Credential staging stopped; preserve claim and evidence. No automatic replay. Do not upload credential data.' }
finally { if ($null -ne $si) { $si.Password=$null }; if ($null -ne $proc) { $proc.Dispose() }; if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($ptr) }; if ($null -ne $bytes) { [Array]::Clear($bytes,0,$bytes.Length) }; if ($null -ne $secret) { $secret.Dispose() }; if ($null -ne $password) { $password.Dispose() } }
