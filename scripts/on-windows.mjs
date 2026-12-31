/**
 * Run one command on the Windows PC (scripts/lib/windows.mjs) and bring its
 * results back, so a second training run can go there while the Mac does
 * another:
 *
 *   node scripts/on-windows.mjs --send out/boxes --get out/models/trocr-ours-h1 -- python scripts/train-trocr.py --half 1
 *
 * --send PATH   a file or folder the command reads (the code always goes)
 * --get PATH    a file or folder the command writes, copied back here after
 * --env NAME    a setting to pass along; one that names a file or folder sends it
 *
 * "python" runs the Python there that has PyTorch for its AMD GPU (the
 * training scripts pick "cuda", which is what PyTorch calls it). That GPU is
 * about 4x slower than this Mac's (1 November 2026, a TrOCR-base-sized step:
 * 1.4 s here, 5.4-6.2 s there), so it is for an extra run alongside, not for
 * splitting one.
 */
import * as pc from "./lib/windows.mjs";

const argv = process.argv.slice(2);
const cut = argv.indexOf("--");
if (cut < 0 || cut === argv.length - 1) {
  console.error("usage: node scripts/on-windows.mjs [--send PATH] [--get PATH] [--env NAME] -- command ...");
  process.exit(1);
}
const opts = argv.slice(0, cut);
const command = argv.slice(cut + 1);
const all = (name) => opts.flatMap((o, i) => (o === name ? [opts[i + 1]] : []));

if (!pc.reachable()) {
  console.error(`${pc.HOST} does not answer: is it on, awake, and on the home Wi-Fi?`);
  process.exit(1);
}
pc.syncCode();
pc.sync(all("--send"));
const env = pc.forwardEnv(all("--env"));
if (command[0] === "python") command[0] = pc.PYTHON;
await pc.run(command.map((a) => (/[\s"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a)).join(" "), env, { stdout: true });
for (const p of all("--get")) pc.fetchBack(p);
