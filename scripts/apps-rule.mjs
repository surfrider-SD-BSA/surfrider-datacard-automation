/**
 * What the apps would show and what they would take as read, scan by scan, and
 * how the boxes taken as read compare with the chapter's sheets.
 *
 * The apps show the least-sure `SHOW_SHARE` of each scan's boxes, "nothing
 * read" placeholders counted inside it (`autoAcceptedInScan` in prefill.ts),
 * not every box under `AUTO_ACCEPT`. reading-accuracy.mjs measures against the
 * fixed 0.45 line; this measures against the rule the apps actually use, which
 * is the one every change since 6 October 2026 has been judged by.
 *
 * Reads the cells `scripts/cell-cache.mjs` cut out, each scan with the CNN
 * trained without its event. As with every figure here, the sheet is not
 * ground truth: a disagreement is as often the sheet's (HANDOFF.md).
 *
 * Usage:
 *   CELL_CACHE=out/cells-app npx vite-node scripts/apps-rule.mjs
 *   ... -- --out after.json                     one row per offered box
 *   npx vite-node scripts/apps-rule.mjs -- --compare before.json after.json
 *   ... -- --jobs 4                             the scans split over 4 processes
 *   ... -- --jobs 8 --windows 20 0.5            half the boxes to the Windows PC, 20 processes there
 *
 * --compare needs no cache: it reads two --out files and lists every box that
 * left, arrived, or changed value, source, or shown/taken, with its sheet value.
 * FOLDS_DIR picks another set of trained folds (default out/models/cnn).
 * SECOND=file.json, {"scan:card:row": value}, gives the boxes the phone's own
 * text reader read, as iOS does (SECOND_DISAGREES_CONFIDENCE in prefill.ts).
 * OTHERS=file.json, {"scan:card:row": [value | null, ...]}, gives the open
 * readers' numbers, as iOS reads them (OTHER_READERS_DISAGREE in prefill.ts).
 * TUNED=file.json, {"scan:card:row": text}, gives the tuned reader's text, which
 * iOS fills written boxes with before ranking them (mainReading in prefill.ts).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : args.slice(i + 1);
};

function summarise(rows) {
  const shown = rows.filter((r) => !r.taken);
  const taken = rows.filter((r) => r.taken && r.sheet !== null);
  return {
    offered: rows.length,
    shown: shown.length,
    "shown as nothing read": shown.filter((r) => r.source === "placeholder").length,
    "shown with a reading": shown.filter((r) => r.source !== "placeholder").length,
    "taken, equal to the sheet": taken.filter((r) => r.value === r.sheet).length,
    "taken, not equal to the sheet": taken.filter((r) => r.value !== r.sheet).length,
  };
}

const compare = flag("--compare");
if (compare) {
  const [a, b] = compare.map((p) => new Map(JSON.parse(readFileSync(p, "utf8")).map((r) => [r.key, r])));
  const said = (r) => `${r.value} ${r.source} ${r.taken ? "taken" : "shown"}`;
  const lines = [];
  for (const [k, r] of a) if (!b.has(k)) lines.push(`left     ${k}  ${said(r)}  sheet ${r.sheet}`);
  for (const [k, r] of b) {
    const o = a.get(k);
    if (!o) lines.push(`arrived  ${k}  ${said(r)}  sheet ${r.sheet}`);
    else if (said(o) !== said(r)) lines.push(`changed  ${k}  ${said(o)} -> ${said(r)}  sheet ${r.sheet}`);
  }
  console.log(lines.sort().join("\n"));
  console.log("\nbefore", summarise([...a.values()]));
  console.log("after ", summarise([...b.values()]));
  process.exit(0);
}

const { cachedScans, loadCells } = await import("./lib/cellcache.mjs");
const { cellsForSide } = await import("../src/lib/extract.ts");
const { decodeModel } = await import("../src/lib/digits.ts");
const { prefillFor, autoAcceptedInScan, mainReading, numberFromReader, TUNED_DISAGREES } = await import("../src/lib/prefill.ts");

const FOLDS = process.env.FOLDS_DIR ?? "out/models/cnn";
const modelFor = (scan) =>
  decodeModel(
    JSON.parse(readFileSync(existsSync(join(FOLDS, `${scan}.json`)) ? join(FOLDS, `${scan}.json`) : join(FOLDS, "_all.json"), "utf8")),
  );

// --jobs N: the same run split over N processes, a share of the scans each,
// merged in scan order. Every scan is scored on its own (the 20% is per
// scan), so the result is the same as one process gives, in a fraction of the time.
// --windows N S: also send a share S (0..1, by boxes) of the scans to the
// Windows PC (scripts/lib/windows.mjs), split over N processes there. If the
// PC does not answer, the Mac does all of it.
const jobs = flag("--jobs");
const windows = flag("--windows");
if ((jobs || windows) && !process.env.APPS_RULE_PART) {
  const { spawn } = await import("node:child_process");
  const { statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { CELLS } = await import("./lib/cellcache.mjs");
  const picked = process.env.SCANS ? new Set(process.env.SCANS.split(",")) : null;
  const scans = cachedScans().filter((s) => !picked || picked.has(s));
  let here = scans;
  let remote = null;
  if (windows) {
    const pc = await import("./lib/windows.mjs");
    if (!pc.reachable()) console.error(`${pc.HOST} does not answer: running everything here`);
    else {
      // Biggest scans first, each to the side furthest below its share.
      const share = Number(windows[1] ?? 0.5);
      const size = (s) => statSync(join(CELLS, `${s}.bin`)).size;
      const total = scans.reduce((t, s) => t + size(s), 0);
      let there = 0;
      let mine = 0;
      const away = new Set();
      for (const s of [...scans].sort((a, b) => size(b) - size(a))) {
        if (share > 0 && there * (1 - share) <= mine * share) (away.add(s), (there += size(s)));
        else mine += size(s);
      }
      here = scans.filter((s) => !away.has(s));
      const part = `.worker/apps-rule-${process.pid}.json`;
      pc.syncCode();
      // Every setting this script reads goes along, the defaults spelled out.
      process.env.FOLDS_DIR ??= FOLDS;
      process.env.CELL_CACHE ??= CELLS;
      const names = [...readFileSync(new URL(import.meta.url), "utf8").matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]);
      const env = pc.forwardEnv([...new Set(["CELL_CACHE", ...names])].filter((n) => !["SCANS", "APPS_RULE_PART"].includes(n)));
      console.error(`${pc.HOST}: ${away.size} scans, ${Math.round((100 * there) / total)}% of the boxes`);
      remote = pc
        .run(`npx vite-node scripts/apps-rule.mjs -- --jobs ${windows[0]} --out ${part}`, { ...env, SCANS: [...away].join(",") })
        .then(() => {
          const local = join(tmpdir(), `apps-rule-${process.pid}-windows.json`);
          pc.fetch(part, local);
          return JSON.parse(readFileSync(local, "utf8"));
        });
    }
  }
  const n = Math.max(1, Math.min(here.length, Number(jobs?.[0] ?? 1)));
  const groups = Array.from({ length: n }, (_, i) => here.filter((_, k) => k % n === i)).filter((g) => g.length);
  const parts = await Promise.all([
    ...groups.map(
      (group, i) =>
        new Promise((done, fail) => {
          const part = join(tmpdir(), `apps-rule-${process.pid}-${i}.json`);
          // The vite-node this runs under, not npx again: npx takes seconds to start on Windows.
          const child = spawn(process.execPath, [process.argv[1], "scripts/apps-rule.mjs", "--", "--out", part], {
            env: { ...process.env, SCANS: group.join(","), APPS_RULE_PART: "1" },
            stdio: ["ignore", "ignore", "inherit"],
          });
          child.on("exit", (code) => (code === 0 ? done(JSON.parse(readFileSync(part, "utf8"))) : fail(new Error(`job ${i} exited ${code}`))));
        }),
    ),
    ...(remote ? [remote] : []),
  ]);
  const byScan = new Map(parts.flat().map((r) => [r.key, r]));
  const merged = scans.flatMap((scan) => [...byScan.values()].filter((r) => r.scan === scan));
  const out = flag("--out");
  if (out) writeFileSync(out[0], JSON.stringify(merged));
  console.log(summarise(merged));
  process.exit(0);
}
const second = process.env.SECOND ? JSON.parse(readFileSync(process.env.SECOND, "utf8")) : {};
const others = process.env.OTHERS ? JSON.parse(readFileSync(process.env.OTHERS, "utf8")) : {};
const tuned = process.env.TUNED ? JSON.parse(readFileSync(process.env.TUNED, "utf8")) : {};
// Experiment only: TD= replaces the tuned reader's confidence where it changed the number.
const td = process.env.TD ? Number(process.env.TD) : null;
// AG= makes a written reading the tuned reader agrees with at least that sure.
const ag = process.env.AG ? Number(process.env.AG) : null;
// TCONF= {key: tuned reader's sequence probability}; TK= its changed readings' confidence is
// that times TK; TLOW= agreeing readings it was less sure of than this drop to 0.4.
const tconf = process.env.TCONF ? JSON.parse(readFileSync(process.env.TCONF, "utf8")) : null;
const tk = Number(process.env.TK ?? 0), tlow = Number(process.env.TLOW ?? 0);
// TUNED2= a second tuned reader's texts; T2MODE= how it combines with the first:
// both = change only where both read the same other number, any other doubt -> 0.4;
// doubt = as now, plus 0.4 where only the second disagrees; either = change where either does.
const tuned2 = process.env.TUNED2 ? JSON.parse(readFileSync(process.env.TUNED2, "utf8")) : null;
const t2mode = process.env.T2MODE;
// TGUARD= sanity guard on the tuned reader's change: "big" keeps ours (at TUNED_DISAGREES)
// where the tuned number is >= 100 and ours < 100; "ratio" where either is > 3x the other + 10.
const tguard = process.env.TGUARD;
// CHECK= {key: text} from a second tuned reader (TrOCR-small, wide crops); smartD is smartB that
// also lets the jump stand where that reader read the same number.
// MEDIAN=a.json,b.json: more tuned readers' texts; a digits reading at most MEDIAN_CUT (0.5) sure
// becomes the lower middle of ours, theirs and Apple's (where at least three read a number).
const extras = (process.env.MEDIAN ?? "").split(",").filter(Boolean).map((f) => JSON.parse(readFileSync(f, "utf8")));
const middle = (p, key) => {
  // XZERO=1: a written box the tuned reader read as an X is empty (mainReading), and stays out of the vote.
  if (process.env.XZERO && p && p.source === "digits" && /^\s*[xX×]+\s*$/.test(tuned[key] ?? "")) return { ...p, value: 0, confidence: 0.6 };
  if (!extras.length || !p || p.source !== "digits" || p.confidence > Number(process.env.MEDIAN_CUT ?? 0.5)) return p;
  const vs = [p.value, ...extras.map((e) => numberFromReader(e[key])), second[key] ?? null]
    .filter((v) => v !== null && v !== undefined && v < 999).sort((x, y) => x - y);
  // MEDIANUP=1: the upper middle (or the average of the two middles with MEDIANUP=avg) instead of the lower.
  const lo = vs[(vs.length - 1) >> 1], hi = vs[vs.length >> 1];
  const m = process.env.MEDIANUP === "avg" ? Math.round((lo + hi) / 2) : process.env.MEDIANUP ? hi : lo;
  return vs.length < 3 ? p : { ...p, value: m };
};
const check = process.env.CHECK ? JSON.parse(readFileSync(process.env.CHECK, "utf8")) : {};
// NOGUARD=1: the tuned reader's number as before the hundreds guard in mainReading, so TGUARD
// variants can be tried against it.
const rawMain = (r, text) => {
  const v = numberFromReader(text);
  return r.source !== "digits" || v === null || v === r.value ? r : { ...r, value: v, confidence: TUNED_DISAGREES };
};
const retune = (read, p, t, key) => {
  // SYMGUARD=1: the mirror of the hundreds guard -- ours >= 100 and the tuned number under 100:
  // keep ours, doubted.
  if (process.env.SYMGUARD && read.source === "digits" && read.value >= 100 && p.value < 100 && p.value !== read.value)
    return { ...read, confidence: Math.min(read.confidence, TUNED_DISAGREES) };
  // LONGER=keep|doubt: where our digit reader read more digits than the tuned reader and the
  // tuned number is the end of ours ("125" / "25"), keep ours -- at its own confidence, or doubted.
  if (process.env.LONGER && read.source === "digits" && p.value !== read.value) {
    const o = String(read.value), a = String(p.value);
    if (o.length > a.length && o.endsWith(a)) {
      return process.env.LONGER === "doubt" ? { ...read, confidence: Math.min(read.confidence, TUNED_DISAGREES) } : read;
    }
  }
  // APPLEVETO=1: where the tuned reader changed our number but Apple read ours, keep ours.
  if (process.env.APPLEVETO && read.source === "digits" && p.value !== read.value && second[key] === read.value) return read;
  if (tguard && read.source === "digits" && p.value !== read.value) {
    const a = p.value, o = read.value;
    const odd = tguard === "big" ? a >= 100 && o < 100
      : tguard === "big1" ? a >= 100 && o < 100 && String(a).startsWith("1")
      // smartA: the jump stands where Apple read it too; smartB also where ours (2+ digits) is
      // its start ("20" / "200"); smartC also for a one-digit start ("2" / "200").
      : tguard.startsWith("smart") ? a >= 100 && o < 100 && !(second[key] === a
          || (tguard === "smartD" && numberFromReader(check[key]) === a)
          || (tguard !== "smartA" && String(a).startsWith(String(o)) && (tguard === "smartC" || o >= 10)))
      : a > 3 * o + 10 || o > 3 * a + 10;
    if (odd) return { ...read, confidence: Math.min(read.confidence, TUNED_DISAGREES) };
  }
  if (tuned2 && read.source === "digits") {
    const a = numberFromReader(t), b = numberFromReader(tuned2[key]);
    const doubt = { ...read, confidence: Math.min(read.confidence, TUNED_DISAGREES) };
    if (t2mode === "both") {
      if (a !== null && a === b && a !== read.value) return { ...read, value: a, confidence: TUNED_DISAGREES };
      if ((a !== null && a !== read.value) || (b !== null && b !== read.value)) return doubt;
      return read;
    }
    if (t2mode === "median" && a !== null && b !== null) {
      const m = [read.value, a, b].sort((x, y) => x - y)[1];
      return m === read.value ? read : { ...read, value: m, confidence: TUNED_DISAGREES };
    }
    if (t2mode === "doubt" && p.value === read.value && b !== null && b !== read.value) return doubt;
    if (t2mode === "either" && p.value === read.value && b !== null && b !== read.value)
      return { ...read, value: b, confidence: TUNED_DISAGREES };
  }
  const q = tconf?.[key];
  if (q !== undefined && tk && p.value !== read.value) return { ...p, confidence: Math.min(0.99, q * tk) };
  if (q !== undefined && tlow && read.source === "digits" && p.value === read.value && numberFromReader(t) === read.value && q < tlow)
    return { ...p, confidence: Math.min(p.confidence, 0.4) };
  if (td !== null && p.value !== read.value) return { ...p, confidence: td };
  // APT= a changed reading Apple also read is at least that sure.
  if (process.env.APT && p.value !== read.value && numberFromReader(String(second[key] ?? "")) === p.value)
    return { ...p, confidence: Math.max(p.confidence, Number(process.env.APT)) };
  if (ag !== null && read.source === "digits" && numberFromReader(t) === read.value)
    return { ...p, confidence: Math.max(p.confidence, ag) };
  return p;
};
// TALLY= {key: count} from a new tally counter, for tally-only boxes. TALLYMODE=fixed puts
// it in at TALLYCONF; agree at 0.9 where the app's counter read the same, else TALLYCONF.
const tallyNew = process.env.TALLY ? JSON.parse(readFileSync(process.env.TALLY, "utf8")) : null;
const tallyConf = Number(process.env.TALLYCONF ?? 0.6), tallyMode = process.env.TALLYMODE ?? "fixed";
const retally = (c, p, key) => {
  if (!tallyNew || !c.tallyOnly || tallyNew[key] === undefined) return p;
  const n = tallyNew[key];
  const conf = tallyMode === "keep" && p ? p.confidence : tallyMode === "agree" && p && p.value === n ? 0.9 : tallyConf;
  return { value: n, confidence: conf, source: "tally", tally: null, digits: null };
};
// BIGCAP=k: a reading over k x its row's 99th percentile (min 30) below confidence BIGCONF is left
// blank (value 0): a wild number costs more than a missing one.
const rowStats = process.env.BIGCAP ? JSON.parse(readFileSync("out/exp/fake/rowstats.json", "utf8")) : null;
const bigCap = Number(process.env.BIGCAP ?? 0), bigConf = Number(process.env.BIGCONF ?? 0.9);
// FAIRCAP=1: limits from the OTHER half's sheets (rowstats-fair.json), as the halves score.
const fair = process.env.FAIRCAP ? JSON.parse(readFileSync("out/exp/fake/rowstats-fair.json", "utf8")) : null;
const capped = (p, row, scan) => {
  if (!rowStats || !p) return p;
  const st = fair ? fair.half[1 - (fair.scanHalf[scan] ?? 0)] : rowStats;
  const lim = Math.max(30, bigCap * (st[row]?.p99 ?? 30));
  return p.value > lim && p.confidence < bigConf ? { ...p, value: 0 } : p;
};
const only = process.env.SCANS ? new Set(process.env.SCANS.split(",")) : null;

const rows = [];
for (const scan of cachedScans()) {
  if (only && !only.has(scan)) continue;
  const model = modelFor(scan);
  const { records, page, map } = loadCells(scan);
  const cells = [];
  for (const r of records) {
    const [c] = cellsForSide(page(r), r.pageNumber, map(r), r.side, model);
    const read = c && retally(c, prefillFor(c), r.key);
    if (c) cells.push({ r, c, p: read && middle(capped(retune(read, (process.env.NOGUARD ? rawMain : mainReading)(read, tuned[r.key]), tuned[r.key], r.key), r.row, r.key.split(":")[0]), r.key) });
  }
  const taken = autoAcceptedInScan(
    cells.map((x) => x.p),
    cells.map((x) => (x.p?.source === "digits" ? second[x.r.key] : undefined)),
    cells.map((x) => x.r.row),
    cells.map((x) => (x.p?.source === "digits" ? others[x.r.key] : undefined)),
    // RISK=e: show every box expected to be off by e or more, not a fixed share of each scan.
    process.env.RISK ? Number(process.env.RISK) : undefined,
    // SHARE=s: show that share of each scan instead of SHOW_SHARE.
    process.env.SHARE ? Number(process.env.SHARE) : undefined,
  );
  cells.forEach(({ r, c, p }, i) =>
    rows.push({
      scan,
      key: r.key,
      value: p.value,
      confidence: +p.confidence.toFixed(3),
      source: p.source,
      taken: taken[i],
      sheet: r.typed ?? null,
      tallyOnly: c.tallyOnly,
    }),
  );
}

const out = flag("--out");
if (out) writeFileSync(out[0], JSON.stringify(rows));
console.log(summarise(rows));
