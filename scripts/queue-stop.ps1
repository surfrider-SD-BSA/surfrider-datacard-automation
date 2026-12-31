# Stops the running job on purpose (scripts/queue.mjs stop), and says so in
# Discord first, so the "failed" message the runner then posts is not taken
# for a crash.
param([Parameter(Mandatory)] [string]$Why)

$root = Split-Path -Parent $PSScriptRoot
$q = Join-Path $root ".worker\queue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$job = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $job) { "nothing is running"; exit }
$line = Select-String -Path $job.FullName -Pattern "^rem TITLE: (.*)" -List
$title = if ($line) { $line.Matches[0].Groups[1].Value } else { $job.BaseName }

$text = "**Stopping on purpose:** $title`nWhy: $Why`nThe 'failed' message right after this is expected. Nothing is broken."
foreach ($file in "discord-jobs.txt", "discord-webhook.txt") {
  $hook = Join-Path $root ".worker\$file"
  if (Test-Path $hook) {
    try {
      Invoke-RestMethod -Uri (Get-Content $hook -Raw).Trim() -Method Post -ContentType "application/json" -Body (@{ content = $text } | ConvertTo-Json) | Out-Null
    } catch {}
  }
}

# Stop the cmd.exe running this job file and everything it started (children, their
# children...). Never match on the command text: a job ending in ")" matched every
# process on the PC on 11 Nov 2026 and took Windows down.
$all = Get-CimInstance Win32_Process
$roots = @($all | Where-Object { $_.Name -eq "cmd.exe" -and $_.CommandLine -and $_.CommandLine.Contains($job.Name) })
$kill = @(); $queue = @($roots | ForEach-Object { $_.ProcessId })
while ($queue.Count) {
  $p = $queue[0]; $queue = @($queue | Select-Object -Skip 1); $kill += $p
  $queue += @($all | Where-Object { $_.ParentProcessId -eq $p -and $kill -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId })
}
# The .cmd itself goes first: else it starts its next line before it is stopped, and that
# copy runs on unseen beside the next job (20 Dec 2026).
foreach ($p in $kill) {
  $n = ($all | Where-Object { $_.ProcessId -eq $p }).Name
  if ($n -in @("svchost.exe", "services.exe", "wininit.exe", "csrss.exe", "lsass.exe", "sshd.exe", "explorer.exe")) { continue }
  "stopping $n $p"; Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
}
