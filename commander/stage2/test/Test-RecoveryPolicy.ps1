# Windows PowerShell 5.1 offline unit tests. No account access, file writes or policy changes.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\deployment\Common.ps1')
. (Join-Path $PSScriptRoot '..\deployment\RecoveryPolicy.ps1')
Assert-Host
function Assert-Equal($Actual,$Expected) { if ($Actual -cne $Expected) { throw 'Recovery policy test: equality failure.' } }
function Assert-Rejected([scriptblock]$Action) { $rejected=$false; try { & $Action | Out-Null } catch { $rejected=$true }; if (-not $rejected) { throw 'Recovery policy test: expected rejection.' } }
$old='a'*32; $oldHash='b'*64; $run='c'*32; $failure='d'*64; $new='e'*32; $newHash='f'*64; $source='1'*64
$payload=Get-RecoveryPayload $old $oldHash $run $failure $new $newHash $source
Assert-Equal $payload "RECOVER JH075 $old $oldHash $run $failure $new $newHash $source"
Assert-Equal (Get-ApprovalDigest $payload) '9d6154834ae4f37f8b9d24b7527b4be18d78946b22e1dfde35872185e8e80ec0'
Assert-Rejected { Get-RecoveryPayload $old $oldHash $run $failure $old $newHash $source }
Assert-Rejected { Get-RecoveryPayload $old 'bad' $run $failure $new $newHash $source }
Assert-Rejected { Get-RecoveryPayload $old $oldHash 'bad' $failure $new $newHash $source }
Assert-Rejected { Get-RecoveryPayload $old $oldHash $run $failure $new 'bad' $source }
Assert-Rejected { Get-ApprovalDigest "bad`ninput" }
Assert-Rejected { Get-ApprovalDigest "bad`n" }
$script:reply='wrong'
function Read-Host([string]$Prompt) { return $script:reply }
Assert-Rejected { Confirm-BoundApproval 'RECOVER' $payload }
$expected=Get-ApprovalDigest $payload; $script:reply='RECOVER JH075 '+$expected.Substring(0,24)
Assert-Equal (Confirm-BoundApproval 'RECOVER' $payload) $expected
$script:reply=$script:reply.ToUpperInvariant(); Assert-Rejected { Confirm-BoundApproval 'RECOVER' $payload }
if ((Get-ApprovalDigest (Get-RecoveryPayload $old $oldHash $run ('2'*64) $new $newHash $source)) -ceq $expected) { throw 'Recovery failure hash not bound.' }
if ((Get-ApprovalDigest (Get-RecoveryPayload $old $oldHash $run $failure $new ('2'*64) $source)) -ceq $expected) { throw 'New manifest not bound.' }
# Exercise actual early-failure workspace loop; mock filesystem/ACL checks only.
& {
    $fixtureRoot = Join-Path $env:SystemDrive 'JH075-UnitTest-NotCreated'
    $fixtureRun = 'a'*32
    $fixtureLayout = [pscustomobject]@{identities=[pscustomobject]@{operator='operator';commander='commander';copilot='copilot'}}
    $visited = [Collections.Generic.List[string]]::new()
    $originalHome = $HOME
    function Test-Path { param([string]$LiteralPath) return $false }
    function Assert-PolicyAcl { }
    function Get-ChildItem {
        param([string]$LiteralPath,[switch]$Force)
        if ($LiteralPath -ceq (Join-Path $fixtureRoot 'qualification')) {
            return [pscustomobject]@{Name=$fixtureRun;PSIsContainer=$true}
        }
        if ($LiteralPath -ceq (Join-Path $fixtureRoot ('qualification\'+$fixtureRun))) {
            return @('shared','operator','commander','copilot') | ForEach-Object { [pscustomobject]@{Name=$_;PSIsContainer=$true} }
        }
        throw 'UNEXPECTED_TEST_ENUMERATION'
    }
    function Assert-EmptyDirectory([string]$Path) {
        $visited.Add($Path)
        if ($Path -ceq (Join-Path $fixtureRoot 'config')) { throw 'WORKSPACE_LOOP_COMPLETE' }
    }
    $stopped = $false
    try { Assert-EarlyFailure $fixtureRoot $fixtureRun ('b'*64) $fixtureLayout }
    catch { if ($_.Exception.Message -cne 'WORKSPACE_LOOP_COMPLETE') { throw }; $stopped = $true }
    if (-not $stopped -or $HOME -cne $originalHome) { throw 'Workspace loop did not finish or HOME changed.' }
    $expectedPaths = @()
    foreach ($r in @('operator','commander','copilot')) {
        $expectedPaths += Join-Path $fixtureRoot ('qualification\'+$fixtureRun+'\'+$r)
        $expectedPaths += Join-Path $fixtureRoot ('roles\'+$r+'\home')
        if ($r -ne 'operator') { foreach ($rel in @('vault','mailbox\inbox','mailbox\outbox')) { $expectedPaths += Join-Path $fixtureRoot ('roles\'+$r+'\'+$rel) } }
    }
    $expectedPaths += Join-Path $fixtureRoot 'config'
    Assert-Equal ($visited -join '|') ($expectedPaths -join '|')
    Write-Host 'RECOVERY_WORKSPACE_LOOP_UNIT_PASS (mocked filesystem/ACLs)'
}
Write-Host 'RECOVERY_POLICY_UNIT_PASS (offline, no account access)'
