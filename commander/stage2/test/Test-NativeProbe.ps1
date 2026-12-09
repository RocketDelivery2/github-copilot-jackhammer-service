# Windows PowerShell 5.1 offline native invocation smoke test. No accounts or providers.
param([Parameter(Mandatory=$true)][string]$NodeExe,[Parameter(Mandatory=$true)][string]$NodeHash)
. (Join-Path $PSScriptRoot '..\deployment\Common.ps1')
Assert-Administrator; Assert-Pin $NodeExe $NodeHash
$working=[IO.Path]::GetDirectoryName($NodeExe)
Assert-ProbeNativeResult (Invoke-ProbeNative $NodeExe @('--version') $working) 0 'v26.5.0' 'native version'
Assert-ProbeNativeResult (Invoke-ProbeNative $NodeExe @('-e','process.exit(125)') $working) 125 '' 'explicit exit'
Assert-ProbeNativeResult (Invoke-ProbeNative $NodeExe @('-e',"process.stdout.write('OK')") $working) 0 'OK' 'stdout'
$r=Invoke-ProbeNative $NodeExe @('-e',"process.stderr.write('fixture')") $working
if ($r.ExitCode -ne 0 -or $r.Stderr -cne 'fixture') { throw 'Stderr capture mismatch.' }
$rejected=$false; try { Assert-ProbeNativeResult $r 0 '' 'unexpected stderr' } catch { $rejected=$true }; if (-not $rejected) { throw 'Unexpected stderr accepted.' }
$rejected=$false; try { $null=Invoke-ProbeNative (Join-Path $working 'not-present.exe') @('test') $working } catch { $rejected=$true }; if (-not $rejected) { throw 'Missing native executable accepted.' }
$previousNodeOptions=[Environment]::GetEnvironmentVariable('NODE_OPTIONS','Process')
try {
    [Environment]::SetEnvironmentVariable('NODE_OPTIONS','--not-a-real-node-option','Process')
    Assert-ProbeNativeResult (Invoke-ProbeNative $NodeExe @('--version') $working) 0 'v26.5.0' 'ambient options isolation'
} finally { [Environment]::SetEnvironmentVariable('NODE_OPTIONS',$previousNodeOptions,'Process') }
Write-Host 'NATIVE_PROBE_UNIT_PASS' 
