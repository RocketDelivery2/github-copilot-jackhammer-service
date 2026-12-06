# Local Windows logon secrets only. Never used as provider credentials.
function New-LocalLogonSecret {
    $bytes=New-Object byte[] 32; $rng=[Security.Cryptography.RandomNumberGenerator]::Create(); $secret=New-Object Security.SecureString
    try {
        $rng.GetBytes($bytes)
        foreach ($ch in 'Aa7!'.ToCharArray()) { $secret.AppendChar($ch) }
        $digits='0123456789abcdef'
        foreach ($b in $bytes) { $secret.AppendChar($digits[[int]($b -shr 4)]); $secret.AppendChar($digits[[int]($b -band 15)]) }
        $secret.MakeReadOnly(); return $secret
    } catch { $secret.Dispose(); throw } finally { [Array]::Clear($bytes,0,$bytes.Length); $rng.Dispose() }
}
function Save-LocalLogonSecret([string]$Root,[string]$Id,[string]$Role,[string]$Name,[Security.SecureString]$Secret,[ValidateSet('generated','shared-lab')][string]$LogonMode='generated') {
    Assert-Administrator; Assert-Root $Root
    if ($Role -cnotin $script:Roles -or $Id -cnotmatch '^[a-f0-9]{32}$' -or (($LogonMode -ceq 'generated' -and $Secret.Length -ne 68) -or ($LogonMode -ceq 'shared-lab' -and ($Secret.Length -lt 12 -or $Secret.Length -gt 127))) -or [IO.Path]::GetFileName($Root) -cne ('JackhammerCommanderStage2-Deployment-'+$Id)) { throw 'Local logon binding invalid.' }
    $dir=Join-Path $Root 'admin-evidence'; Assert-PolicyAcl $dir $true
    $file=Join-Path $dir ('local-logon-'+$Role+'.json')
    $cipher=ConvertFrom-SecureString -SecureString $Secret -ErrorAction Stop
    Write-NewJson $file @{schema=1;deploymentId=$Id;role=$Role;account=$Name;administratorSid=(Get-CurrentSid);logonMode=$LogonMode;ciphertext=$cipher}
    Set-PolicyAcl $file $false
}
function Read-LocalLogonSecret([string]$Root,$Layout,[string]$Role) {
    Assert-Administrator; Assert-Root $Root
    if ($Role -cnotin $script:Roles -or $Layout.accountOriginId -cne $Layout.id -or $null -ne $Layout.recovery) { throw 'Automatic logon is available only for fresh deployments.' }
    $dir=Join-Path $Root 'admin-evidence'; Assert-PolicyAcl $dir $true
    $file=Join-Path $dir ('local-logon-'+$Role+'.json'); Assert-PolicyAcl $file $false
    $record=Read-BoundedJson $file
    $creation=Join-Path $Root ('account-created-'+$Role+'.json'); Assert-PolicyAcl $creation $false; $created=Read-BoundedJson $creation
    if ($Layout.logonMode -cnotin @('generated','shared-lab') -or $record.logonMode -cne $Layout.logonMode -or $record.schema -ne 1 -or $record.deploymentId -cne $Layout.id -or $record.role -cne $Role -or $record.account -cne $Layout.accounts.$Role -or $record.administratorSid -cne (Get-CurrentSid) -or $created.role -cne $Role -or $created.name -cne $Layout.accounts.$Role -or $created.sid -cne $Layout.identities.$Role -or $record.ciphertext -cnotmatch '^[A-Fa-f0-9]{2,16384}$') { throw 'Local logon record binding invalid.' }
    $secret=ConvertTo-SecureString -String $record.ciphertext -ErrorAction Stop
    if (($Layout.logonMode -ceq 'generated' -and $secret.Length -ne 68) -or ($Layout.logonMode -ceq 'shared-lab' -and ($secret.Length -lt 12 -or $secret.Length -gt 127))) { $secret.Dispose(); throw 'Local logon secret length invalid.' }
    return $secret
}
