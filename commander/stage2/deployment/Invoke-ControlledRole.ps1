# Dot-sourced only by the elevated qualification script. Launch a fixed offline role probe under its own token.
function Invoke-ControlledRole([string]$Root,[string]$ManifestHash,$Layout,[string]$Role,[string]$RunId,[string]$Phase,[Security.SecureString]$Password) {
    $null=Assert-Manifest $Root $ManifestHash; Assert-Accounts $Layout
    if ($Role -cnotin $script:Roles -or $RunId -cnotmatch '^[a-f0-9]{32}$' -or $Phase -cnotin @('policy','seed','verify')) { throw 'Invalid controlled launch.' }
    $helper=Join-Path $Root 'trusted\runtime\JobRunner.exe'; $probe=Join-Path $Root 'trusted\app\deployment\RoleProbe.ps1'
    Assert-LocalScript $probe; Assert-LocalScript (Join-Path $Root 'trusted\app\deployment\Common.ps1')
    $args=@('90000',$Layout.systemPowerShell.file,'-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned')
    $args+=@('-File',$probe,'-Root',$Root,'-ManifestHash',$ManifestHash,'-Role',$Role,'-RunId',$RunId,'-Phase',$Phase)
    # Fixed paths and validated fields; reject quotes rather than building arbitrary shell syntax.
    foreach ($arg in $args) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'Unsafe controlled argument.' } }
    $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$helper; $si.Arguments=($args | ForEach-Object {'"'+$_+'"'}) -join ' '; $si.WorkingDirectory=Join-Path $Root 'trusted'
    $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.UserName=$Layout.accounts.$Role; $si.Domain=$env:COMPUTERNAME; $si.Password=$Password; $si.LoadUserProfile=$true
    $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $si.EnvironmentVariables.Clear(); $si.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath('Windows'); $si.EnvironmentVariables['WINDIR']=$si.EnvironmentVariables['SystemRoot']; $si.EnvironmentVariables['PATH']=[Environment]::SystemDirectory; $si.EnvironmentVariables['ProgramData']=Get-ProgramDataRoot; $si.EnvironmentVariables['ALLUSERSPROFILE']=$si.EnvironmentVariables['ProgramData']; $si.EnvironmentVariables['SystemDrive']=[IO.Path]::GetPathRoot($si.EnvironmentVariables['SystemRoot']).TrimEnd('\'); $si.EnvironmentVariables['TEMP']=Join-Path $Root ("qualification\$RunId\$Role"); $si.EnvironmentVariables['TMP']=$si.EnvironmentVariables['TEMP']
    $p=New-Object Diagnostics.Process; $p.StartInfo=$si
    try {
        Write-Host "Starting controlled probe: $Role/$Phase"
        if (-not $p.Start()) { throw 'Launch failed; termination unknown.' }; $p.StandardInput.Close(); $stdout=$p.StandardOutput.ReadToEndAsync(); $stderr=$p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(95000)) { try { $p.Kill() } catch {}; throw 'SUPERVISOR_TERMINATION_UNKNOWN. Quarantine; no further launches.' }
        if (-not $stdout.Wait(2000) -or -not $stderr.Wait(2000)) { throw 'SUPERVISOR_OUTPUT_UNKNOWN. Quarantine.' }
        $code=$p.ExitCode; if ($stdout.Result.Length -gt 65536 -or $stderr.Result.Length -gt 65536) { throw 'Probe output exceeded bound; quarantine.' }
        Write-NewJson (Join-Path $Root ("admin-evidence\$RunId-$Role-$Phase.json")) @{schema=1;role=$Role;phase=$Phase;exitCode=$code;stdout=$stdout.Result;stderr=$stderr.Result}
        if ($code -ne 0 -or $stdout.Result.Trim() -cne "CONTROLLED_ROLE_PROBE_PASS $Role $Phase" -or $stderr.Result.Length -ne 0) {
            # Output is trusted fixed offline diagnostic text; escape controls and bound console output.
            $message=($stderr.Result + ' ' + $stdout.Result) -replace '[\x00-\x1f\x7f-\x9f]',' '
            if ($message.Length -gt 1500) { $message=$message.Substring(0,1500) }
            Write-Warning "Role diagnostic ($Role/$Phase): $message"
            throw "Role probe failed ($Role/$Phase, exit $code). Preserve all evidence."
        }
        Write-Host "PASS controlled probe: $Role/$Phase"
    } finally { $p.Dispose(); $si.Password=$null }
}
