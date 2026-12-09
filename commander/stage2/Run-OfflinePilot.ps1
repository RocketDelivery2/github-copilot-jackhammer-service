# Windows PowerShell 5.1 compatible; does not install or schedule anything.
[CmdletBinding()]
param(
    [ValidateSet('converge','never-pass','drift','scope-escape','bad-evidence','review-conflict','forbidden-action','budget-stop','no-progress','termination-unknown')]
    [string]$Scenario = 'converge'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
function Invoke-CheckedNode {
    param([string[]]$NodeArgs, [int[]]$AllowedExitCodes = @(0))
    $old = $ErrorActionPreference
    try {
        # PowerShell 5.1 treats native stderr specially. Check native exit code explicitly.
        $ErrorActionPreference = 'Continue'
        & $script:NodeExe @NodeArgs
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $old }
    if ($AllowedExitCodes -notcontains $code) { throw "Node exited with code $code. Review the output and preserve the run evidence." }
}
function Ensure-RealDirectory {
    param([string]$Directory)
    if (-not (Test-Path -LiteralPath $Directory)) {
        New-Item -ItemType Directory -Path $Directory -ErrorAction Stop | Out-Null
    }
    $item = Get-Item -LiteralPath $Directory -Force
    if (-not $item.PSIsContainer -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Unsafe directory: $Directory"
    }
}
$node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
$script:NodeExe = $node.Source
if (-not (Test-Path -LiteralPath $script:NodeExe -PathType Leaf)) { throw 'Node executable is unavailable.' }
$version = & $script:NodeExe --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.') { throw 'Cannot establish Node version.' }
if ([int]$Matches[1] -lt 22) { throw 'Node.js 22 or later is required. Node 22 is the qualified pilot version.' }
if ([int]$Matches[1] -ne 22) { Write-Warning "Node $version is outside the tested major version; the bundled tests will run before the mock scenario." }
if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA) -or -not (Test-Path -LiteralPath $env:LOCALAPPDATA -PathType Container)) { throw 'LOCALAPPDATA is unavailable.' }
$root = Join-Path $env:LOCALAPPDATA 'JackhammerCommanderStage2'
Ensure-RealDirectory $root
$runs = Join-Path $root 'Runs'
Ensure-RealDirectory $runs
$run = Join-Path $runs ('mock-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [Guid]::NewGuid().ToString('N'))
$cli = Join-Path $PSScriptRoot 'src\cli.mjs'
$test1 = Join-Path $PSScriptRoot 'test\pilot.test.mjs'
$test2 = Join-Path $PSScriptRoot 'test\cli.test.mjs'
foreach ($file in @($cli,$test1,$test2)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing: $file" }
}
Write-Host "Stage 2 v0.7.5 offline qualification; Node $version; no live agents; disposable local Git fixture tests only."
# Parse the new Windows scripts without executing provisioning or credential operations.
$deploymentScripts = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'deployment') -File -Filter '*.ps1')
if ($deploymentScripts.Count -lt 10) { throw 'Deployment script inventory incomplete.' }
foreach ($scriptFile in $deploymentScripts) {
    $tokens=$null; $parseErrors=$null
    $null=[System.Management.Automation.Language.Parser]::ParseFile($scriptFile.FullName,[ref]$tokens,[ref]$parseErrors)
    if ($null -ne $parseErrors -and $parseErrors.Length -gt 0) { $parseErrors | ForEach-Object { Write-Host $_.ToString() }; throw "PowerShell parse failed: $($scriptFile.Name)" }
}
Write-Host "PowerShell syntax parse passed: $($deploymentScripts.Count) deployment scripts (not executed)."
& (Join-Path $PSScriptRoot 'test\Test-RecoveryPolicy.ps1')

# Compile the Windows-only process supervisor into this new installation, not globally.
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw '.NET Framework x64 C# compiler is required.' }
$helper = Join-Path $PSScriptRoot ('JobRunner-' + [Guid]::NewGuid().ToString('N') + '.exe')
$source = Join-Path $PSScriptRoot 'native\JobRunner.cs'
& $csc '/nologo' '/target:exe' '/platform:x64' ('/out:' + $helper) $source
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw 'JobRunner compilation failed.' }
$priorHelper = [Environment]::GetEnvironmentVariable('JH_TEST_JOB_HELPER','Process')
try {
    [Environment]::SetEnvironmentVariable('JH_TEST_JOB_HELPER',$helper,'Process')
    Invoke-CheckedNode -NodeArgs @('--test','--test-reporter=tap',$test1,$test2,(Join-Path $PSScriptRoot 'test\integration.test.mjs'),(Join-Path $PSScriptRoot 'test\engine.test.mjs'),(Join-Path $PSScriptRoot 'test\transport.test.mjs'),(Join-Path $PSScriptRoot 'test\bridge.test.mjs'),(Join-Path $PSScriptRoot 'test\production.test.mjs'),(Join-Path $PSScriptRoot 'test\deployment.test.mjs'))
} finally { [Environment]::SetEnvironmentVariable('JH_TEST_JOB_HELPER',$priorHelper,'Process') }
Write-Host "Starting scenario '$Scenario' in new run directory: $run"
Invoke-CheckedNode -NodeArgs @($cli,'--scenario',$Scenario,'--output',$run) -AllowedExitCodes @(0,2)
Invoke-CheckedNode -NodeArgs @($cli,'--verify',$run)
Write-Host "Audit records: $run"
Write-Host "Summary: $(Join-Path $run 'summary.json')"
Write-Host 'Mock acceptance is not repository QA acceptance or permission to deploy, push, merge, or advance a cycle.'

$git = Get-Command git.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
$fixtureRun = Join-Path $runs ('fixture-' + [Guid]::NewGuid().ToString('N'))
Invoke-CheckedNode -NodeArgs @((Join-Path $PSScriptRoot 'engine\cli.mjs'),$git.Source,$fixtureRun)

$bridgeRun = Join-Path $runs ('bridge-' + [Guid]::NewGuid().ToString('N'))
Invoke-CheckedNode -NodeArgs @((Join-Path $PSScriptRoot 'bridge\cli.mjs'),'--fixture',$git.Source,$bridgeRun,$helper)
Invoke-CheckedNode -NodeArgs @((Join-Path $PSScriptRoot 'bridge\cli.mjs'),'--verify',$bridgeRun)
Write-Host "Bridge transcript: $bridgeRun"
Write-Host 'All agent responses simulated. No live AI calls. No remote repository writes.'

# Compile and exercise the separate identity/ACL helper using a synthetic DPAPI canary only.
$vaultHelper = Join-Path $PSScriptRoot ('IdentityVault-' + [Guid]::NewGuid().ToString('N') + '.exe')
& $csc '/nologo' '/target:exe' '/platform:x64' '/reference:System.Security.dll' ('/out:' + $vaultHelper) (Join-Path $PSScriptRoot 'native\IdentityVault.cs')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $vaultHelper -PathType Leaf)) { throw 'IdentityVault compilation failed.' }
& (Join-Path $PSScriptRoot 'Test-IdentityVault.ps1') -Helper $vaultHelper
$productionRun = Join-Path $runs ('production-fixture-' + [Guid]::NewGuid().ToString('N'))
Invoke-CheckedNode -NodeArgs @((Join-Path $PSScriptRoot 'production\cli.mjs'),'--fixture',$productionRun,$helper)
Invoke-CheckedNode -NodeArgs @((Join-Path $PSScriptRoot 'production\cli.mjs'),'--inspect',$productionRun)
Write-Host "Production-port fixture transcript: $productionRun"
Write-Host 'LIVE_EXECUTION_DISABLED_V060. No provider credentials used. No real repository changes.'

Write-Host 'Secure deployment kit included. No accounts or real credentials created by this launcher.'
