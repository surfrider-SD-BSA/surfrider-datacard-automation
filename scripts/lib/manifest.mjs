/**
 * Size and modified time (whole seconds, as tar keeps them) of every file
 * under the given paths inside `base`, keyed by path relative to `base`, as JSON.
 *
 * The Windows worker (`windows.mjs`) runs this on both machines to send only
 * the files that differ:
 *
 *   node scripts/lib/manifest.mjs . src scripts out/cells-app
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export function manifest(base, paths) {
  const out = {};
  const walk = (rel) => {
    const p = join(base, rel);
    if (!existsSync(p)) return;
    const s = statSync(p);
    if (s.isDirectory()) for (const f of readdirSync(p)) walk(join(rel, f));
    else out[rel.split("\\").join("/")] = [s.size, Math.floor(s.mtimeMs / 1000)];
  };
  paths.forEach(walk);
  return out;
}

if (process.argv[1]?.endsWith("manifest.mjs")) {
  const [base, ...paths] = process.argv.slice(2);
  process.stdout.write(JSON.stringify(manifest(base, paths)));
}
