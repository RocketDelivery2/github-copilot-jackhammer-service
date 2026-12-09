# Bounded outer supervisor for the offline fixture only. Native JobRunner is reused, not rebuilt.
function Invoke-JobNode097([string]$Node,[string]$NodeHash,[string]$Helper,[string]$HelperHash,[string]$Workspace,[string[]]$Arguments) {
 Assert-Pin $Node $NodeHash; Assert-Pin $Helper $HelperHash; Assert-LocalPath $Workspace
 foreach ($arg in (@($Node)+$Arguments)) { if ($arg.Contains('"') -or $arg.Contains([string][char]0) -or $arg.EndsWith('\')) { throw 'Unsafe native argument.' } }
 $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$Helper; $si.Arguments='110000 '+(((@($Node)+$Arguments) | ForEach-Object {'"'+$_+'"'}) -join ' '); $si.WorkingDirectory=$Workspace
 $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.RedirectStandardInput=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
 $si.EnvironmentVariables.Clear(); $si.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath('Windows'); $si.EnvironmentVariables['WINDIR']=$si.EnvironmentVariables['SystemRoot']; $si.EnvironmentVariables['PATH']=[Environment]::SystemDirectory
 $p=New-Object Diagnostics.Process; $p.StartInfo=$si; $started=$false; $success=$false; $buf1=New-Object byte[] 4096; $buf2=New-Object byte[] 4096; $out=New-Object IO.MemoryStream; $err=0L
 try {
  if (-not $p.Start()) { throw 'Job helper launch failed.' }; $started=$true; $p.StandardInput.Close(); $watch=[Diagnostics.Stopwatch]::StartNew()
  $s1=$p.StandardOutput.BaseStream; $s2=$p.StandardError.BaseStream; $t1=$s1.ReadAsync($buf1,0,$buf1.Length); $t2=$s2.ReadAsync($buf2,0,$buf2.Length)
  while ($null -ne $t1 -or $null -ne $t2 -or -not $p.HasExited) {
   if ($watch.ElapsedMilliseconds -ge 115000) { throw 'Outer job deadline; termination unknown. Preserve stage.' }
   if ($null -ne $t1 -and $t1.IsCompleted) { $n=$t1.GetAwaiter().GetResult(); if ($n -eq 0) { $t1=$null } else { if ($out.Length+$err+$n -gt 65536) { throw 'Outer job output limit; termination unknown.' }; $out.Write($buf1,0,$n); $t1=$s1.ReadAsync($buf1,0,$buf1.Length) } }
   if ($null -ne $t2 -and $t2.IsCompleted) { $n=$t2.GetAwaiter().GetResult(); if ($n -eq 0) { $t2=$null } else { $err+=$n; if ($out.Length+$err -gt 65536) { throw 'Outer job output limit; termination unknown.' }; $t2=$s2.ReadAsync($buf2,0,$buf2.Length) } }
   Start-Sleep -Milliseconds 10
  }
  if ($p.ExitCode -ne 0 -or $err -ne 0) { throw "Outer job failed (exit $($p.ExitCode)); preserve stage." }
  $success=$true; return [Text.UTF8Encoding]::new($false,$true).GetString($out.ToArray())
 } finally {
  if ($started -and -not $success -and -not $p.HasExited) { try { $p.Kill(); $null=$p.WaitForExit(1000) } catch {} }
  $out.Dispose(); $p.Dispose()
 }
}
