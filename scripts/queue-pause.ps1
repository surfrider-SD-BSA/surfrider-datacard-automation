# Freezes the running job where it is, or lets it go on (scripts/queue.mjs pause / go).
# Nothing is lost while the PC stays on; a restart or shutdown does end the job. The job keeps
# its graphics memory while frozen. -Only PID: just that process (for trying it out).
param([switch]$Go, [switch]$Look, [int]$Only = 0)
Add-Type -Namespace Win -Name Proc -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);
'@
$root = Split-Path -Parent $PSScriptRoot
$flag = Join-Path $root ".worker\queue\paused.txt"
function Frozen($id) { $t = (Get-Process -Id $id).Threads; -not @($t | Where-Object { -not ($_.ThreadState -eq "Wait" -and $_.WaitReason -eq "Suspended") }).Count }
if ($Only) { $ids = @($Only) }
else {
  $job = Get-ChildItem (Join-Path $root ".worker\queue\running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $job) { "nothing is running"; exit }
  # Only python under the cmd.exe of this very job file, found by parent, never by command text alone.
  $all = Get-CimInstance Win32_Process
  $queue = @($all | Where-Object { $_.Name -eq "cmd.exe" -and $_.CommandLine -and $_.CommandLine.Contains($job.Name) } | ForEach-Object { $_.ProcessId })
  $seen = @(); $ids = @()
  while ($queue.Count) {
    $p = $queue[0]; $queue = @($queue | Select-Object -Skip 1); $seen += $p
    foreach ($c in @($all | Where-Object { $_.ParentProcessId -eq $p -and $seen -notcontains $_.ProcessId })) { $queue += $c.ProcessId; if ($c.Name -eq "python.exe") { $ids += $c.ProcessId } }
  }
  if (-not $ids.Count) { "no python found for $($job.BaseName)"; exit 1 }
}
foreach ($id in $ids) {
  $is = Frozen $id
  # A process frozen twice needs waking twice, so never do either twice.
  if (-not $Look -and $Go -and $is) { [void][Win.Proc]::NtResumeProcess((Get-Process -Id $id).Handle) }
  elseif (-not $Look -and -not $Go -and -not $is) { [void][Win.Proc]::NtSuspendProcess((Get-Process -Id $id).Handle) }
  Start-Sleep -Milliseconds 700
  "$id $(if (Frozen $id) { 'paused' } else { 'running' })"
}
if (-not $Only -and -not $Look) { if ($Go) { Remove-Item $flag -ErrorAction SilentlyContinue } else { Get-Date -Format s | Out-File $flag -Encoding ascii } }
