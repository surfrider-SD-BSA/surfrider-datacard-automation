# Answers "?" in the Discord #commands channel with what the Windows PC's job list (and its time left)
# (scripts/queue-runner.ps1) is doing, "usg" with the PC's CPU, GPU, memory and
# battery, "time" with the time left on the job and on the whole list, "uptm" with how long the PC has been on, "help" with this list, "skip" / "skip yes" stops a stuck job. Runs as the scheduled task
# "SurfriderQueueChat" next to the runner, and asks Discord for new messages
# every 5 seconds. The task "SurfriderQueueWatch" starts it (and the runner)
# again every 5 minutes if it has stopped; the lock keeps it to one copy.
#
# Needs, kept only on the PC: .worker\discord-bot.txt (the "Jobs Bot" token,
# Discord Developer Portal) and .worker\discord-jobs-channel.txt (the #general
# channel id, where a stuck job is reported) and .worker\discord-commands-channel.txt.

$root = Split-Path -Parent $PSScriptRoot
$q = Join-Path $root ".worker\queue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$token = (Get-Content (Join-Path $root ".worker\discord-bot.txt") -Raw).Trim()
$channel = (Get-Content (Join-Path $root ".worker\discord-jobs-channel.txt") -Raw).Trim()
# Commands are read and answered in #commands; #general keeps only the job posts.
$commands = (Get-Content (Join-Path $root ".worker\discord-commands-channel.txt") -Raw).Trim()
$api = "https://discord.com/api/v10/channels/$commands/messages"
$jobsApi = "https://discord.com/api/v10/channels/$channel/messages"
$headers = @{ Authorization = "Bot $token" }
# Discord turns away requests without a "DiscordBot (...)" user agent (error 40333).
$agent = "DiscordBot (https://github.com/surfrider-SD-BSA, 1)"

$lock = New-Object System.Threading.Mutex($false, "Global\SurfriderQueueChat")
# A copy that was stopped leaves the lock "abandoned": that counts as free.
try { $free = $lock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $free = $true }
if (-not $free) { exit }

function Title($file) {
  $line = Select-String -Path $file -Pattern "^rem TITLE: (.*)" -List
  if ($line) { $line.Matches[0].Groups[1].Value } else { (Get-Item $file).BaseName }
}

# How long a job should take, in minutes: its "rem EXPECT:" line.
function Expect($file) {
  $line = Select-String -Path $file -Pattern "^rem EXPECT: (\d+)" -List
  if ($line) { [int]$line.Matches[0].Groups[1].Value } else { 0 }
}

# How far a training job is, from its log: "training on N boxes, T steps" and
# "epoch E step S of P".
function Progress($log) {
  if (-not (Test-Path $log)) { return "" }
  # New readers (train_vlm.py, train_florence.py): "progress P% (what), S s" covers the whole job, training and reading.
  $new = Select-String -Path $log -Pattern "^progress ([\d.]+)% \((.*)\), (\d+) s" | Select-Object -Last 1
  if ($new) { return " About $([math]::Min(99, [math]::Floor([double]$new.Matches[0].Groups[1].Value)))% done ($($new.Matches[0].Groups[2].Value))." }
  $total = Select-String -Path $log -Pattern "training on \d+ boxes, (\d+) steps" | Select-Object -Last 1
  $step = Select-String -Path $log -Pattern "epoch (\d+) step (\d+) of (\d+)" | Select-Object -Last 1
  if (-not ($total -and $step)) { return "" }
  $t = [int]$total.Matches[0].Groups[1].Value
  $g = $step.Matches[0].Groups
  $done = ([int]$g[1].Value - 1) * [int]$g[3].Value + [int]$g[2].Value
  " About $([math]::Min(99, [math]::Round(100 * $done / $t)))% done."
}

# Minutes left on a training job, from its log: the steps left at the speed so far, less
# the time since the log last moved (it only writes every 200 steps). $null if unknown.
function TrainingLeft($log) {
  if (-not (Test-Path $log)) { return $null }
  $new = Select-String -Path $log -Pattern "^progress ([\d.]+)% \((.*)\), (\d+) s" | Select-Object -Last 1
  if ($new) {
    $pct = [double]$new.Matches[0].Groups[1].Value; $secs = [double]$new.Matches[0].Groups[3].Value
    if ($pct -ge 1) {
      $left = $secs * (100 - $pct) / $pct - ((Get-Date) - (Get-Item $log).LastWriteTime).TotalSeconds
      return [math]::Max(1, $left / 60)
    }
  }
  $total = Select-String -Path $log -Pattern "training on \d+ boxes, (\d+) steps" | Select-Object -Last 1
  $step = Select-String -Path $log -Pattern "epoch (\d+) step (\d+) of (\d+), (\d+) s" | Select-Object -Last 1
  if (-not ($total -and $step)) { return $null }
  $g = $step.Matches[0].Groups
  $done = ([int]$g[1].Value - 1) * [int]$g[3].Value + [int]$g[2].Value
  if ($done -le 0) { return $null }
  $seconds = [double]$g[4].Value
  $left = $seconds / $done * ([int]$total.Matches[0].Groups[1].Value - $done)
  $left -= ((Get-Date) - (Get-Item $log).LastWriteTime).TotalSeconds
  [math]::Max(1, $left / 60)
}

function Span($minutes) {
  $m = [int][math]::Ceiling($minutes)
  if ($m -lt 60) { "$m min" } elseif ($m % 60) { "$([math]::Floor($m / 60)) hr $($m % 60) min" } else { "$($m / 60) hr" }
}

# "uptm": how long the PC has been on since it last started (a restart or crash shows as a short time).
function Uptime {
  $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  $m = [int]((Get-Date) - $boot).TotalMinutes
  $d = [math]::Floor($m / 1440)
  $span = if ($d) { "$d day(s) $(Span ($m % 1440))" } else { Span $m }
  "**PC up for:** $span (since $($boot.ToString("ddd MMM d, h:mm tt")))"
}

# "help": the list of commands.
function Help {
  "**Commands**`n" +
  "**?** what the PC is working on, and the time left on the whole list`n" +
  "**time** time left on the current job and on the whole list`n" +
  "**usg** how hard the PC is working (CPU, GPU, memory, battery)`n" +
  "**uptm** how long the PC has been on`n" +
  "**skip** stop the running job if it looks stuck and go on to the next (asks you to send **skip yes** first)`n" +
  "**help** this list"
}

# "skip": asks first; "skip yes" within 5 minutes stops the running job (scripts\queue-stop.ps1, which says so
# in #general and stops only that job's processes). The runner then goes on to the next job.
$script:skipAsk = $null
function SkipAsk {
  $running = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $running) { $script:skipAsk = $null; return "Nothing is running, so there is nothing to skip." }
  $log = Join-Path $q "logs\$($running.BaseName).log"
  $since = if (Test-Path $log) { [int]((Get-Date) - (Get-Item $log).CreationTime).TotalMinutes } else { 0 }
  $script:skipAsk = @{ job = $running.Name; at = Get-Date }
  "Skip **$(Title $running.FullName)**? It has been running $(Span $since) (should take about $(Span (Expect $running.FullName))).`nSend **skip yes** within 5 minutes to stop it and go on to the next job."
}
function SkipYes {
  $running = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  $ask = $script:skipAsk; $script:skipAsk = $null
  if (-not $ask -or ((Get-Date) - $ask.at).TotalMinutes -gt 5) { return "Send **skip** first, then **skip yes** within 5 minutes." }
  if (-not $running -or $running.Name -ne $ask.job) { return "The job changed since you asked, so nothing was stopped. Send **skip** again if needed." }
  $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "queue-stop.ps1") -Why "skipped from Discord (looked stuck)" 2>&1
  "Skipped **$(Title $running.FullName)**. The PC goes on to the next job. ($(@($out | Where-Object { "$_" -like 'stopping*' }).Count) process(es) stopped)"
}

# "time": a training job's time left comes from how fast it has really gone; any
# other job, and the jobs still waiting, from their "rem EXPECT:" lines.
function TimeLeft {
  $running = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  $waiting = @(Get-ChildItem (Join-Path $q "todo\*.cmd") -ErrorAction SilentlyContinue)
  $later = 0
  foreach ($job in $waiting) { $later += Expect $job.FullName }
  if (-not $running) {
    if (-not $waiting.Count) { return "Nothing is running and the list is empty." }
    return "Nothing is running right now.`n**Left on the list:** about $(Span $later) ($($waiting.Count) job(s))"
  }
  $log = Join-Path $q "logs\$($running.BaseName).log"
  $now = TrainingLeft $log
  if ($null -eq $now) {
    $since = if (Test-Path $log) { ((Get-Date) - (Get-Item $log).CreationTime).TotalMinutes } else { 0 }
    $now = [math]::Max(1, (Expect $running.FullName) - $since)
  }
  $finish = (Get-Date).AddMinutes($now + $later).ToString("ddd h:mm tt")
  "**Task:** $(Title $running.FullName)`n**Left on task:** about $(Span $now)`n**Left on the list:** about $(Span ($now + $later)), done around $finish ($($waiting.Count) more job(s) after this)"
}

function Status {
  $running = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $running) { return "Nothing." }
  $log = Join-Path $q "logs\$($running.BaseName).log"
  $since = [int]((Get-Date) - (Get-Item $log).CreationTime).TotalMinutes
  $left = @(Get-ChildItem (Join-Path $q "todo\*.cmd")).Count
  $expect = Expect $running.FullName
  $timing = if ($expect) { "Running for $since min (should take about $expect min)." } else { "Running for $since min." }
  # Jobs without a progress line: a rough % from the time it has had against its expected time.
  $prog = Progress $log
  if (-not $prog -and $expect) {
    $prog = if ($since -lt $expect) { " About $([math]::Floor(100 * $since / $expect))% done (guess from expected time)." } else { " About 99% done (running past its expected time)." }
  }
  $warn = if ($expect -and $since -gt 1.5 * $expect) { "`n:warning: This is taking much longer than it should. Something may be wrong." } else { "" }
  "**Working on:** $(Title $running.FullName)`n$timing$prog $left more job(s) waiting after this.$warn"
}

# "usg": how hard the PC is working right now. The GPU figure is its busiest kind of
# work (3D, compute...), as Task Manager shows it.
function Usage {
  $cpu = (Get-Counter "\Processor(_Total)\% Processor Time" -SampleInterval 1 -MaxSamples 2).CounterSamples | Measure-Object CookedValue -Average
  $os = Get-CimInstance Win32_OperatingSystem
  $ramUsed = ($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB
  $ramAll = $os.TotalVisibleMemorySize / 1MB
  # One reading jumps between 40 and 150 as the GPU works through each step: average 8 of them.
  $readings = 1..8 | ForEach-Object {
    $engines = (Get-Counter "\GPU Engine(*)\Utilization Percentage" -ErrorAction SilentlyContinue).CounterSamples
    $busiest = ($engines | Group-Object { if ($_.InstanceName -match "engtype_(\w+)") { $Matches[1] } else { "other" } } |
      ForEach-Object { ($_.Group | Measure-Object CookedValue -Sum).Sum } | Measure-Object -Maximum).Maximum
    [math]::Min(100, [double]$busiest)
  }
  $gpu = ($readings | Measure-Object -Average).Average
  $b = Get-CimInstance Win32_Battery | Select-Object -First 1
  $battery = if (-not $b) { "none found" } elseif ($b.BatteryStatus -eq 1) { "$($b.EstimatedChargeRemaining)%, on battery :warning:" } else { "$($b.EstimatedChargeRemaining)%, plugged in" }
  "**CPU:** $([math]::Round($cpu.Average))%`n**GPU:** $([math]::Round($gpu))%`n**Memory:** $([math]::Round($ramUsed, 1)) of $([math]::Round($ramAll, 1)) GB`n**Battery:** $battery"
}

function Say($text, $to = $api) {
  $body = @{ content = $text } | ConvertTo-Json
  Invoke-RestMethod -TimeoutSec 30 -UserAgent $agent -Uri $to -Method Post -Headers $headers -ContentType "application/json" -Body $body | Out-Null
}

# Start from the newest message, so old "?"s are not answered again.
$last = $null
while (-not $last) {
  try { $last = (Invoke-RestMethod -TimeoutSec 30 -UserAgent $agent -Uri "$api`?limit=1" -Headers $headers)[0].id } catch { Start-Sleep 30 }
  if (-not $last) { $last = "0" }
}

# A job running twice as long as it should gets one warning, unasked.
$warned = ""
function CheckSlow {
  $running = Get-ChildItem (Join-Path $q "running\*.cmd") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $running -or $script:warned -eq $running.Name) { return }
  $expect = Expect $running.FullName
  $log = Join-Path $q "logs\$($running.BaseName).log"
  if (-not $expect -or -not (Test-Path $log)) { return }
  $since = [int]((Get-Date) - (Get-Item $log).CreationTime).TotalMinutes
  if ($since -gt 2 * $expect) {
    $script:warned = $running.Name
    Say ":warning: **$(Title $running.FullName)** has been running for $since min but should take about $expect min. It may be stuck." $jobsApi
  }
}

$errors = Join-Path $root ".worker\queue\logs\chat-errors.log"
trap { "$(Get-Date -Format s) $_" | Out-File $errors -Append -Encoding ascii; continue }
while ($true) {
  Start-Sleep 5
  try { CheckSlow } catch { "$(Get-Date -Format s) CheckSlow: $_" | Out-File $errors -Append -Encoding ascii }
  try {
    $new = Invoke-RestMethod -TimeoutSec 30 -UserAgent $agent -Uri "$api`?after=$last&limit=50" -Headers $headers
  } catch { Start-Sleep 25; continue }
  foreach ($m in ($new | Sort-Object { [decimal]$_.id })) {
    $last = $m.id
    if (-not $m.author.bot -and $m.content.Trim() -eq "?") {
      # Also the whole list's time left (the last line of "time"), so one "?" says how long everything will take.
      try { Say ((Status) + "`n" + (((TimeLeft) -split "`n") | Select-Object -Last 1)) } catch { try { Say (Status) } catch {} }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "time") {
      try { Say (TimeLeft) } catch { "$(Get-Date -Format s) time: $_" | Out-File $errors -Append -Encoding ascii }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "skip") {
      try { Say (SkipAsk) } catch { "$(Get-Date -Format s) skip: $_" | Out-File $errors -Append -Encoding ascii }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "skip yes") {
      try { Say (SkipYes) } catch { "$(Get-Date -Format s) skip yes: $_" | Out-File $errors -Append -Encoding ascii }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "help") {
      try { Say (Help) } catch { "$(Get-Date -Format s) help: $_" | Out-File $errors -Append -Encoding ascii }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "uptm") {
      try { Say (Uptime) } catch { "$(Get-Date -Format s) uptm: $_" | Out-File $errors -Append -Encoding ascii }
    }
    if (-not $m.author.bot -and $m.content.Trim() -eq "usg") {
      try { Say (Usage) } catch { "$(Get-Date -Format s) usg: $_" | Out-File $errors -Append -Encoding ascii }
    }
  }
}
