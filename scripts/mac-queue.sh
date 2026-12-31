#!/bin/bash
# Mac job runner: runs .worker/macq/todo/*.sh one at a time, oldest name first, forever.
# Started by the LaunchAgent com.surfrider.macqueue (restarts it if it stops, and at login).
# A job moves to running/, then done/ or failed/; its output goes to logs/NAME.log.
# The Mac is kept awake only while a job runs and it is plugged in. Discord (webhook links kept only in .worker/,
# never in git): .worker/discord-jobs.txt gets every start and finish, .worker/discord-webhook.txt failures.
# Replace this file with mv, never edit it in place: bash reads it as it runs.
cd "$(dirname "$0")/.." || exit 1
Q=.worker/macq
mkdir -p "$Q"/{todo,running,done,failed,logs}
tell() { # tell FILE TEXT
  [ -f ".worker/$1" ] || return 0
  /usr/bin/python3 -c 'import json,sys; print(json.dumps({"content": sys.argv[1][:1900]}))' "$2" |
    curl -s -m 20 -H "Content-Type: application/json" -d @- "$(tr -d '[:space:]' < ".worker/$1")" >/dev/null || true
}
first() { for j in "$Q"/todo/*.sh; do [ -e "$j" ] && echo "$j"; return; done; } # by name
title() { sed -n 's/^# TITLE: //p' "$1" | head -1; }
# A job left in running/ by a crash or restart goes back to the front of the list.
for j in "$Q"/running/*.sh; do [ -e "$j" ] && mv "$j" "$Q/todo/"; done
while true; do
  [ -e "$Q/stop" ] && { sleep 60; continue; }
  job=$(first)
  [ -z "$job" ] && { sleep 60; continue; }
  name=$(basename "$job" .sh)
  mv "$job" "$Q/running/"
  t=$(title "$Q/running/$name.sh"); t=${t:-$name}
  echo "started $(date '+%F %T')" > "$Q/logs/$name.log"
  tell discord-jobs.txt "**Mac now running:** $t"
  began=$(date +%s)
  caffeinate -s /bin/bash "$Q/running/$name.sh" >> "$Q/logs/$name.log" 2>&1
  code=$?
  took=$(( ($(date +%s) - began) / 60 ))
  echo "ended $(date '+%F %T'), exit $code" >> "$Q/logs/$name.log"
  if [ $code -eq 0 ]; then
    mv "$Q/running/$name.sh" "$Q/done/"
    res=$(grep -o "held-out half [0-9]*: [0-9]* of [0-9]* exactly right[^\n]*" "$Q/logs/$name.log" | tail -1)
    tell discord-jobs.txt "**Mac finished:** $t (took $took min)${res:+
Result: $res}"
  else
    mv "$Q/running/$name.sh" "$Q/failed/"
    tell discord-jobs.txt "**Mac failed:** $t (after $took min). Moving on to the next one."
    tell discord-webhook.txt "**A Mac job failed:** $t
\`\`\`$(grep -v '^progress' "$Q/logs/$name.log" | tail -6)\`\`\`"
  fi
  if [ -z "$(first)" ]; then tell discord-jobs.txt "**Mac job list is empty**: the Mac is idle now."; fi
done
