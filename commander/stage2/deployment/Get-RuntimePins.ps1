# Read-only. Does not run Copilot or Node, change accounts or read credentials.
param([string]$NodeExe,[string]$CopilotExe)
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-Host
function Resolve-Leaf([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'Executable path missing.' }
    $item=Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        $targets=@($item.Target); if ($targets.Count -ne 1 -or [string]::IsNullOrWhiteSpace($targets[0])) { throw 'Cannot resolve link unambiguously; supply the actual executable path.' }
        $p=$targets[0]; if (-not [IO.Path]::IsPathRooted($p)) { $p=[IO.Path]::GetFullPath((Join-Path $item.DirectoryName $p)) }
        $item=Get-Item -LiteralPath $p -Force
    }
    if ($item.PSIsContainer) { throw 'Expected executable file.' }; Assert-LocalPath $item.FullName; return $item.FullName
}
if (-not $NodeExe) { $NodeExe=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
if (-not $CopilotExe) { $CopilotExe=(Get-Command copilot.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
$n=Resolve-Leaf $NodeExe; $c=Resolve-Leaf $CopilotExe
if ([IO.Path]::GetFileName($n) -ne 'node.exe' -or [IO.Path]::GetFileName($c) -ne 'copilot.exe') { throw 'Supply real standalone executable files.' }
[pscustomobject]@{NodeExe=$n;NodeSha256=(Get-Sha $n);CopilotExe=$c;CopilotSha256=(Get-Sha $c)}
Write-Host 'Hashes identify these files; they do not prove publisher authenticity, dependency trust or installed provider version. No executable was invoked.'
