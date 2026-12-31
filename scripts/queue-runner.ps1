# The Windows PC's job list (scripts/queue.mjs adds to it from the Mac).
#
# Runs every .cmd in .worker\queue\todo, oldest name first, one at a time, in
# the project folder, and moves it to done\ or failed\ with its output in
# logs\. When the list is empty it checks again every 30 seconds. It runs as
# the scheduled task "SurfriderQueue" (started at sign-in), so jobs go on
# while the Mac is closed or away. Discord webhook links, kept only on the PC:
# .worker\discord-webhook.txt (#fails) gets failures only,
# .worker\discord-jobs.txt every start and finish with what is still queued.
# Never edit a job's .cmd while it is in running\: cmd reads it line by line
# as it goes, so a shifted line runs a fragment of another.
#
# .worker\queue\between: jobs that run only while todo\ is empty, so the PC is
# never idle. When a job lands in todo\, the between job is stopped and put
# back in between\ (its .cmd starts with "rem BETWEEN"); it starts over later.

$root = Split-Path -Parent $PSScriptRoot
# -cpu: the second list, .worker\queue-cpu, for scoring jobs that use only the processor, so
# they run beside GPU training instead of between trainings (task "SurfriderQueueCpu").
$lane = if ($args -contains "-cpu") { "-cpu" } else { "" }
$q = Join-Path $root ".worker\queue$lane"
foreach ($d in "todo", "running", "done", "failed", "logs", "between") {
  New-Item -ItemType Directory -Force (Join-Path $q $d) | Out-Null
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Tell($text, $file = "discord-webhook.txt") {
  $hookFile = Join-Path $root ".worker\$file"
  if (-not (Test-Path $hookFile)) { return }
  if ($text.Length -gt 1900) { $text = $text.Substring(0, 1900) }
  try {
    $body = @{ content = $text } | ConvertTo-Json
    Invoke-RestMethod -Uri (Get-Content $hookFile -Raw).Trim() -Method Post -ContentType "application/json" -Body $body | Out-Null
  } catch {}
}

# One runner at a time.
$lock = New-Object System.Threading.Mutex($false, "Global\SurfriderQueue$lane")
# A copy that was stopped leaves the lock "abandoned": that counts as free.
try { $free = $lock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $free = $true }
if (-not $free) { exit }
if ($args -contains "-test") { Tell "Job list on $env:COMPUTERNAME can post job updates here." "discord-jobs.txt"; exit }

# A job's plain-English title: its "rem TITLE:" line, else its file name.
function Title($file) {
  $line = Select-String -Path $file -Pattern "^rem TITLE: (.*)" -List
  if ($line) { $line.Matches[0].Groups[1].Value } else { (Get-Item $file).BaseName }
}

function Queued {
  $left = @(Get-ChildItem (Join-Path $q "todo\*.cmd") | Sort-Object Name)
  if ($left.Count -eq 0) { return "Nothing else is waiting." }
  $next = ($left | Select-Object -First 3 | ForEach-Object { "- " + (Title $_.FullName) }) -join "`n"
  $more = if ($left.Count -gt 3) { "`n...and $($left.Count - 3) more after that." } else { "" }
  "Up next:`n$next$more"
}

# A job left in running\ goes back to the front of the list. If only the
# runner was stopped (Windows ends the task, not the job), the job is still
# going: wait for it to end instead of running it twice. A job that was still
# going and then ended on its own is finished, not run again (5 Dec: a 12-hour
# training was redone from scratch this way): done, or failed if its output
# ends in an error.
foreach ($job in Get-ChildItem (Join-Path $q "running\*.cmd")) {
  $command = Get-Content $job.FullName | Where-Object { $_ -and $_ -notmatch "^(@echo|rem |set )" } | Select-Object -Last 1
  $tail = ($command -split " ", 2)[1]
  $waited = $false
  while ($tail -and (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($tail) -and $_.Name -ne "powershell.exe" })) {
    $waited = $true
    Start-Sleep 30
  }
  $back = if (Select-String -Path $job.FullName -Pattern "^rem BETWEEN" -List) { "between" } else { "todo" }
  if (-not $waited) { Move-Item $job.FullName (Join-Path $q $back) -Force; continue }
  $log = Join-Path $q "logs\$($job.BaseName).log"
  $end = if (Test-Path $log) { (Get-Content $log -Tail 15) -join "`n" } else { "" }
  $bad = $end -match "Traceback|Error|error:"
  "ended $(Get-Date -Format s) while the job list was restarting ($(if ($bad) { 'with an error' } else { 'finished' }))" | Out-File $log -Append -Encoding ascii
  Move-Item $job.FullName (Join-Path $q $(if ($bad) { "failed" } else { "done" })) -Force
  Tell "$(if ($bad) { '**Failed:**' } else { '**Finished:**' }) $(Title (Join-Path $q "$(if ($bad) { 'failed' } else { 'done' })\$($job.Name)")) (ended while the job list was restarting)" "discord-jobs.txt"
}

$ran = 0
while ($true) {
  $job = Get-ChildItem (Join-Path $q "todo\*.cmd") | Sort-Object Name | Select-Object -First 1
  $between = $false
  if (-not $job) {
    $job = Get-ChildItem (Join-Path $q "between\*.cmd") | Sort-Object Name | Select-Object -First 1
    $between = [bool]$job
  }
  if (-not $job) {
    if ($ran -gt 0) {
      $failed = @(Get-ChildItem (Join-Path $q "failed\*.cmd")).Count
      if ($failed -gt 0) { Tell "The job list is finished. $failed job(s) failed in total." }
      Tell "All done! Every job on the list has run ($failed failed). The Windows PC is idle now." "discord-jobs.txt"
      $ran = 0
    }
    Start-Sleep 30
    continue
  }
  $ran++
  $running = Join-Path $q "running\$($job.Name)"
  Move-Item $job.FullName $running -Force
  $log = Join-Path $q "logs\$($job.BaseName).log"
  "started $(Get-Date -Format s)" | Out-File $log -Encoding ascii
  $began = Get-Date
  $title = Title $running
  Tell "**Now running:** $(if ($between) { '(between jobs) ' })$title`n$(Queued)" "discord-jobs.txt"
  Push-Location $root
  # A job that hangs (a crashed GPU job can sit forever) is stopped after 4x its
  # expected time ("rem EXPECT: minutes"; at least an hour, 24 h if none given).
  $expect = Select-String -Path $running -Pattern "^rem EXPECT: (\d+)" -List
  $limit = if ($expect) { [math]::Max(60, 4 * [int]$expect.Matches[0].Groups[1].Value) } else { 1440 }
  $p = Start-Process cmd -ArgumentList "/c `"`"$running`" >> `"$log`" 2>&1`"" -NoNewWindow -PassThru
  $null = $p.Handle
  $yielded = $false
  if ($between) {
    # Check every minute for a main job; give way to it at once.
    $until = (Get-Date).AddMinutes($limit)
    while (-not $p.WaitForExit(60000)) {
      if (@(Get-ChildItem (Join-Path $q "todo\*.cmd")).Count -gt 0) { taskkill /T /F /PID $p.Id | Out-Null; $yielded = $true; break }
      if ((Get-Date) -gt $until) { break }
    }
  }
  if ($yielded) {
    Pop-Location
    "paused $(Get-Date -Format s) for a main job; starts over when the main list is empty" | Out-File $log -Append -Encoding ascii
    Move-Item $running (Join-Path $q "between") -Force
    Tell "**Paused (between jobs):** $title, to make way for a main job. It starts over when the main list is empty." "discord-jobs.txt"
    continue
  }
  if ($p.HasExited -or $p.WaitForExit($(if ($between) { 0 } else { $limit * 60000 }))) { $code = $p.ExitCode }
  else {
    taskkill /T /F /PID $p.Id | Out-Null
    "stopped after $limit min: it ran more than 4x its expected time, so it was probably stuck" | Out-File $log -Append -Encoding ascii
    $code = 124
  }
  Pop-Location
  "ended $(Get-Date -Format s), exit $code" | Out-File $log -Append -Encoding ascii
  $to = if ($code -eq 0) { "done" } else { "failed" }
  Move-Item $running (Join-Path $q $to) -Force
  $took = [int]((Get-Date) - $began).TotalMinutes
  # A training job's held-out line ("held-out half 1: 3289 of 3824 exactly right"), in plain words.
  $result = ""
  $heldOut = Select-String -Path $log -Pattern "held-out half \d+: (\d+) of (\d+) exactly right" | Select-Object -Last 1
  if ($heldOut) {
    $right, $all = [int]$heldOut.Matches[0].Groups[1].Value, [int]$heldOut.Matches[0].Groups[2].Value
    $result = "`nResult: read $right of $all test boxes exactly right ($([math]::Round(100 * $right / $all, 1))%)."
  }
  if ($code -eq 0) { Tell "**Finished:** $title (took $took min)$result" "discord-jobs.txt" }
  else { Tell "**Failed:** $title (after $took min). Skipping it and moving on." "discord-jobs.txt" }
  if ($code -ne 0) {
    $tail = (Get-Content $log -Tail 6) -join "`n"
    Tell "**A job failed:** $title`nThe PC skipped it and moved on to the next one. Last lines of its output:`n``````$tail``````"
  }
}
