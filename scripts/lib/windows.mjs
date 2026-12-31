/**
 * The Windows PC on the home Wi-Fi as a second worker for batch jobs.
 *
 * Which PC, and where the project is on it, is in .worker/windows.json, which
 * is not in git (this repo is public):
 *
 *   { "host": "NAME", "root": "C:/path/to/the/project", "python": "C:\\path\\python.exe" }
 *
 * host is an entry in ~/.ssh/config that logs in with a key; python is the
 * Python there that has PyTorch for its GPU. WINDOWS_HOST, WINDOWS_ROOT and
 * WINDOWS_PYTHON win over the file. Before each job the code, and every file
 * the job's settings point at, is sent there; only files whose size or modified
 * time differ go, so after the first time this takes seconds. Files outside the project (a scratchpad, say) land under
 * .worker/abs/ there with their full path, and the settings are rewritten to
 * match.
 *
 * Windows runs the same code on the same files and gives the same answer
 * (checked box for box on 1 November 2026: apps-rule.mjs, 6,870 boxes,
 * identical files).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { manifest } from "./manifest.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const SETTINGS = resolve(ROOT, ".worker/windows.json");
const saved = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
const setting = (env, name) => {
  const v = process.env[env] ?? saved[name];
  if (!v) throw new Error(`set "${name}" in .worker/windows.json, or ${env} (see the top of scripts/lib/windows.mjs)`);
  return v;
};
export const HOST = setting("WINDOWS_HOST", "host");
const REMOTE = setting("WINDOWS_ROOT", "root").replaceAll("\\", "/");
export const PYTHON = setting("WINDOWS_PYTHON", "python");
export const REMOTE_CMD = REMOTE.replaceAll("/", "\\");
const OUTSIDE = ".worker/abs";
const CODE = ["src", "scripts", "assets", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"];
const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30"];

const ssh = (cmd, opts = {}) => spawnSync("ssh", [...SSH, HOST, cmd], { maxBuffer: 1 << 28, ...opts });
const quote = (s) => `"${s}"`;

/** Whether the PC answers (it may be asleep, off, or on another address). */
export const reachable = () => ssh("echo ok", { timeout: 15000 }).stdout?.toString().trim() === "ok";

function remoteManifest(base, paths) {
  const r = ssh(`cd /d ${REMOTE_CMD} && node scripts/lib/manifest.mjs ${[base, ...paths].map(quote).join(" ")}`);
  try {
    return r.status === 0 ? JSON.parse(r.stdout.toString()) : {};
  } catch {
    return {};
  }
}

function send(base, files, dest) {
  if (!files.length) return;
  const dir = `${REMOTE}/${dest}`;
  const r = spawnSync(
    "sh",
    ["-c", `COPYFILE_DISABLE=1 tar --no-mac-metadata -cf - -C "$0" -T - | ssh ${SSH.join(" ")} ${HOST} "$1"`, base,
      `mkdir ${quote(dir.replaceAll("/", "\\"))} 2>nul & tar -xf - -C ${quote(dir)}`],
    { input: files.join("\n"), stdio: ["pipe", "inherit", "inherit"] },
  );
  if (r.status !== 0) throw new Error(`sending ${files.length} files to ${HOST} failed`);
}

const outside = (abs) => {
  const r = relative(ROOT, abs);
  return r.startsWith("..") || isAbsolute(r);
};

/** Where a local path is on the PC, relative to the project there. */
export const remotePath = (p) => {
  const abs = resolve(p);
  return outside(abs) ? `${OUTSIDE}/${abs.slice(1)}` : relative(ROOT, abs).split("\\").join("/");
};

/** Send the files under these paths that the PC lacks or has another version of. Returns what was sent. */
export function sync(paths) {
  const sets = [
    [ROOT, ".", paths.map((p) => resolve(p)).filter((a) => !outside(a)).map((a) => relative(ROOT, a))],
    ["/", OUTSIDE, paths.map((p) => resolve(p)).filter(outside).map((a) => a.slice(1))],
  ];
  const sent = [];
  for (const [base, dest, rels] of sets) {
    if (!rels.length) continue;
    const here = manifest(base, rels);
    const there = remoteManifest(dest, rels);
    const changed = Object.keys(here).filter((f) => String(here[f]) !== String(there[f]));
    send(base, changed, dest);
    sent.push(...changed);
  }
  return sent;
}

/** Send the code, and reinstall packages there if package-lock.json changed. */
export function syncCode() {
  const sent = sync(CODE.map((p) => resolve(ROOT, p)));
  if (sent.includes("package-lock.json")) {
    const r = ssh(`cd /d ${REMOTE_CMD} && npm ci --no-audit --no-fund`, { stdio: ["ignore", "ignore", "inherit"] });
    if (r.status !== 0) throw new Error(`npm install on ${HOST} failed`);
  }
  return sent;
}

/**
 * The named settings that are set here, for the PC: every part (split on ",")
 * that is a file or folder here is sent, and points at its copy there.
 */
export function forwardEnv(names) {
  const env = {};
  const paths = [];
  for (const name of names) {
    const v = process.env[name];
    if (v === undefined) continue;
    env[name] = v
      .split(",")
      .map((part) => (part && existsSync(part) ? (paths.push(part), remotePath(part)) : part))
      .join(",");
  }
  sync(paths);
  return env;
}

/** Run a command in the project folder on the PC, with these settings; its stderr (and with `stdout`, its stdout) shows here. */
export function run(command, env = {}, { stdout = false } = {}) {
  const sets = Object.entries(env).map(([k, v]) => `set ${quote(`${k}=${v}`)} && `).join("");
  return new Promise((done, fail) => {
    const child = spawn("ssh", [...SSH, HOST, `cd /d ${REMOTE_CMD} && (if not exist .worker mkdir .worker) && ${sets}${command}`], {
      stdio: ["ignore", stdout ? "inherit" : "ignore", "inherit"],
    });
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} on ${HOST} exited ${code}`))));
  });
}

/** Copy a file or folder from the PC back to the same place here. */
export function fetchBack(local) {
  const abs = resolve(local);
  mkdirSync(dirname(abs), { recursive: true });
  const r = spawnSync("scp", ["-r", "-q", ...SSH, `${HOST}:${REMOTE}/${remotePath(abs)}`, dirname(abs)], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`copying ${local} from ${HOST} failed`);
}

/** Copy a file from the project folder on the PC to here. */
export function fetch(remote, local) {
  const r = spawnSync("scp", ["-q", ...SSH, `${HOST}:${REMOTE}/${remote}`, local], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`copying ${remote} from ${HOST} failed`);
}
