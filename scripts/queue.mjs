/**
 * The Windows PC's job list: jobs run there one after another by
 * scripts/queue-runner.ps1, on their own, so they go on while this Mac is
 * closed. Results stay on the PC until fetched.
 *
 *   node scripts/queue.mjs add NAME [--title "plain words"] [--expect MINUTES] [--send PATH] [--env NAME] -- command ...
 *   node scripts/queue.mjs list               what is waiting, running, done, failed
 *   node scripts/queue.mjs eta                jobs left and a rough finish time
 *   node scripts/queue.mjs log NAME           a job's output so far
 *   node scripts/queue.mjs fetch PATH ...     copy results back here
 *   node scripts/queue.mjs stop "why"         stop the running job on purpose (says so in Discord first)
 *   node scripts/queue.mjs pause | go         freeze the running job where it is, or let it go on (lost if the PC shuts down)
 *   node scripts/queue.mjs start              (re)install and start the runner task
 *
 * Jobs run in name order, so a number in front (01-, 02-) sets the order.
 * "python" runs the PC's Python with PyTorch for its GPU, as in on-windows.mjs.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import * as pc from "./lib/windows.mjs";

const REMOTE = pc.REMOTE_CMD;
const Q = ".worker/queue";
const ssh = (cmd) =>
  spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", pc.HOST, cmd], { encoding: "utf8" });

const [verb, ...rest] = process.argv.slice(2);
if (!pc.reachable()) {
  console.error(`${pc.HOST} does not answer: is it on, awake, and on the home Wi-Fi?`);
  process.exit(1);
}

if (verb === "add") {
  const cut = rest.indexOf("--");
  const [name, ...opts] = rest.slice(0, cut);
  const command = rest.slice(cut + 1);
  if (!name || cut < 0 || !command.length) throw new Error("usage: queue.mjs add NAME [--send PATH] [--env NAME] -- command ...");
  const all = (flag) => opts.flatMap((o, i) => (o === flag ? [opts[i + 1]] : []));
  pc.syncCode();
  pc.sync(all("--send"));
  const env = pc.forwardEnv(all("--env"));
  if (command[0] === "python") command[0] = pc.PYTHON;
  const line = command.map((a) => (/[\s"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a)).join(" ");
  const title = all("--title")[0];
  const body = ["@echo off", ...(title ? [`rem TITLE: ${title}`] : []), ...(all("--expect")[0] ? [`rem EXPECT: ${all("--expect")[0]}`] : []), ...Object.entries(env).map(([k, v]) => `set "${k}=${v}"`), line, ""].join("\r\n");
  const local = `${Q}/add/${name}.cmd`;
  mkdirSync(`${Q}/add`, { recursive: true });
  writeFileSync(local, body);
  pc.sync([local]);
  const r = ssh(`cd /d ${REMOTE} && (if not exist .worker\\queue\\todo mkdir .worker\\queue\\todo) && move /y .worker\\queue\\add\\${name}.cmd .worker\\queue\\todo\\ >nul`);
  if (r.status !== 0) throw new Error(r.stderr);
  console.log(`queued ${name}`);
} else if (verb === "list") {
  for (const d of ["running", "todo", "done", "failed", "stopped"]) {
    const r = ssh(`dir /b /o:n ${REMOTE}\\.worker\\queue\\${d}\\*.cmd 2>nul`);
    console.log(`${d}: ${r.stdout.trim().split(/\r?\n/).filter(Boolean).join(", ") || "-"}`);
  }
} else if (verb === "eta") {
  // How many jobs are left and roughly how long: each job's "rem EXPECT: minutes" line, less the time the running one has had.
  const names = (d) => ssh(`dir /b /o:n ${REMOTE}\\.worker\\queue\\${d}\\*.cmd 2>nul`).stdout.trim().split(/\r?\n/).filter(Boolean);
  const expect = (d, n) => +(/rem EXPECT: *(\d+)/.exec(ssh(`type ${REMOTE}\\.worker\\queue\\${d}\\${n}`).stdout)?.[1] ?? 60);
  const running = names("running"), todo = names("todo");
  let mins = 0;
  for (const n of running) {
    const log = ssh(`type ${REMOTE}\\.worker\\queue\\logs\\${n.replace(/\.cmd$/, "")}.log`).stdout;
    const start = /started (\S+)/.exec(log)?.[1];
    const had = start ? (Date.now() - new Date(start).getTime()) / 60000 : 0;
    // New trainers print "progress P% (what), S s" for the whole job: time left from the real speed so far.
    const prog = [...log.matchAll(/^progress ([\d.]+)% \((.*)\), (\d+) s/gm)].pop();
    const pct = prog ? +prog[1] : null;
    const left = pct >= 1 ? Math.max(1, (+prog[3] * (100 - pct)) / pct / 60) : Math.max(10, expect("running", n) - had);
    mins += left;
    console.log(`running: ${n} (${Math.round(had)} min in${pct != null ? `, ${Math.floor(pct)}% done, ${prog[2]}` : had < expect("running", n) ? `, about ${Math.floor((100 * had) / expect("running", n))}% done (guess from expected time)` : ", about 99% done (past its expected time)"}, about ${Math.round(left)} min left)`);
  }
  for (const n of todo) mins += expect("todo", n);
  const end = new Date(Date.now() + mins * 60000);
  console.log(`Whole queue: ${running.length + todo.length} jobs left, about ${Math.round(mins / 60)} hours left, done around ${end.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}`);
} else if (verb === "log") {
  process.stdout.write(ssh(`type ${REMOTE}\\.worker\\queue\\logs\\${rest[0]}.log`).stdout);
} else if (verb === "fetch") {
  for (const p of rest) pc.fetchBack(p);
} else if (verb === "stop") {
  if (!rest[0]) throw new Error('usage: queue.mjs stop "why it is being stopped"');
  pc.syncCode();
  const why = rest.join(" ").replaceAll('"', "'");
  const r = ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${REMOTE}\\scripts\\queue-stop.ps1 -Why "${why}"`);
  console.log((r.stdout + r.stderr).trim());
} else if (verb === "pause" || verb === "go") {
  pc.syncCode();
  const r = ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${REMOTE}\\scripts\\queue-pause.ps1${verb === "go" ? " -Go" : ""}`);
  console.log((r.stdout + r.stderr).trim());
} else if (verb === "start") {
  pc.syncCode();
  const task = `powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${REMOTE}\\scripts\\queue-runner.ps1`;
  for (const cmd of [
    `schtasks /Create /F /TN SurfriderQueue /SC ONLOGON /TR "${task}"`,
    "schtasks /Run /TN SurfriderQueue",
  ]) {
    const r = ssh(cmd);
    console.log((r.stdout + r.stderr).trim());
  }
} else {
  console.error("usage: queue.mjs add|list|eta|log|fetch|stop|pause|go|start (see the top of scripts/queue.mjs)");
  process.exit(1);
}
