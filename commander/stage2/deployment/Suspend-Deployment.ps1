# Optional local administrator containment action only. No account deletion or process termination.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root)
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Administrator; Assert-Root $Root; Import-Module Microsoft.PowerShell.LocalAccounts -ErrorAction Stop
if (Test-Path -LiteralPath (Join-Path $Root 'recovery-origin.json')) { throw 'Recovered deployment shares original accounts. Use the original deployment containment procedure only after reviewing both roots.' }
$intent=Read-BoundedJson (Join-Path $Root 'intent.json'); $id=$intent.id
if ($id -cnotmatch '^[a-f0-9]{32}$' -or [IO.Path]::GetFileName($Root) -cne ('JackhammerCommanderStage2-Deployment-'+$id)) { throw 'Intent identity mismatch.' }
$targets=@(); foreach ($r in $script:Roles) {
    $prefix=switch ($r) { 'operator' {'o'} 'commander' {'c'} 'copilot' {'p'} }; $name='jh7'+$prefix+$id.Substring(0,12)
    if ($intent.accounts.$r -cne $name) { throw 'Account intent mismatch.' }
    $record=Join-Path $Root ("account-created-$r.json"); $u=Get-LocalUser -Name $name -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $record -PathType Leaf)) { if ($null -ne $u) { throw 'Ambiguous account creation: no SID record. Stop for manual administrator review.' }; continue }
    $seen=Read-BoundedJson $record
    if ($null -eq $u -or $seen.name -cne $name -or $seen.role -cne $r -or $seen.sid -cne $u.SID.Value -or $u.Description -cne (Get-AccountDescription $id $r)) { throw 'Account drift; no account changed.' }
    $targets+=@($u)
}
if ($targets.Count -eq 0) { throw 'No verified created accounts.' }
Write-Host 'Disabling these accounts does not stop existing processes or sessions. Establish termination separately.'; $targets | Select-Object Name,SID,Enabled | Format-Table
Confirm-Exact "SUSPEND JH071 $id"
foreach ($u in $targets) { if ($u.Enabled) { Disable-LocalUser -SID $u.SID -ErrorAction Stop }; if ((Get-LocalUser -SID $u.SID).Enabled) { throw 'Disable verification failed.' }; Write-Host "Disabled $($u.Name) $($u.SID.Value)" }
Write-Host 'Accounts disabled only. Deployment and evidence preserved. Do not resume or replay this deployment.'
