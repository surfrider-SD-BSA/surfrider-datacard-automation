/**
 * From what the handwriting readers say to the number, and whether a person
 * looks at the box. The rules are the ones the readers were scored with
 * (their Python twin gives the same answer on every test box):
 *
 * - Two readers go first. Both very sure of the same number: done.
 * - Otherwise eight readers vote, each with as much weight as it is sure, and
 *   two checks follow: a reader that watches for crossed-out numbers and the
 *   next box's digits, and the count of the tallies with the number covered.
 * - A person sees sums, notes and tallies, and the few numbers the readers
 *   strongly disagree on. Everything else is the readers' job.
 */
export type Reader = "more" | "count" | "full" | "hard" | "crowd" | "bigrow" | "soup" | "clean2" | "marks" | "soup4";
/** A number and how sure the reader is of it, 0 to 1. */
export type Reading = readonly [value: number, sure: number];

export interface ReadBox {
  card: string;
  row: number;
  /** `clean2` and `count` always; the other eight only when `settled` says no. */
  reads: Partial<Record<Reader, Reading>>;
  /** Read with the written number covered. Needed in every box. */
  tally: Reading | null;
  /** What the untuned reader copies from the box, and from the whole row. */
  copy: string;
  rowCopy: string;
  /** A row where the volunteer writes the thing's name. */
  writeIn: boolean;
  /** The card has "/" in every empty row, and this is one of them. */
  slash?: boolean;
  /** Only the search for light pencil offered this row (`ExtractedCell.unfound`). */
  unfound?: boolean;
  /**
   * No plain ink number in the box: light pencil, or only tallies beside it. The
   * eight that vote were taught boxes with a number; six of them call one in
   * five of these rows empty. The first two readers' word is taken: `clean2` has
   * 74 of 740 wrong where the vote had 105 (31 December 2026).
   */
  faint?: boolean;
  /** Read the fast way: `clean2`, and `count` only where that one is not sure (`askSecond`). No votes, no checks. */
  fast?: boolean;
  /** How many things the words in a write-in row come to ("tape 2, a cup" is 3), and how many are named (2). */
  things?: number;
  named?: number;
}
export type Why = "sum or note" | "word" | "a digit in front" | "one with tallies" | "tallies do not fit" | "100 not in the copy" | "copy is shorter" | "readers disagree" | "tally or mark";
/** `sure`: how much of the readers' belief is on the number, 0 to 1. */
export interface BoxAnswer { value: number; why: Why | null; sure: number }

const VOTE: readonly Reader[] = ["more", "count", "full", "hard", "crowd", "bigrow", "soup", "clean2"];
const FIRST: readonly Reader[] = ["clean2", "count"];
const DOUBT: readonly Reader[] = ["marks", "full", "hard", "bigrow", "soup", "crowd", "soup4"];
const TALLY: readonly Reader[] = ["more", "count", "marks", "full", "hard", "bigrow", "soup"];
const SURE = 0.995;
/** Most boxes a person is asked to look at per cleanup; notes and strong disagreements come on top. */
export const MOST_SHOWN = 50;

const get = (b: ReadBox, r: Reader): Reading => {
  const v = b.reads[r];
  if (!v) throw new Error(`card ${b.card} row ${b.row}: reader ${r} has not read this box`);
  return v;
};

/** A reader's text as a number: its digits, four at the most. No digits, or raised or circled ones among them, is 0. */
export function readNumber(text: string): number {
  return /[¹²³⁰⁴-⁹₀-₉①-⑨]/.test(text) ? 0 : Number(text.replace(/[^0-9]/g, "").slice(0, 4));
}

/** The first two readers agree and are both very sure: no other reader is needed. */
export function settled(b: ReadBox): boolean {
  const a = get(b, "clean2"), c = get(b, "count");
  return a[0] === c[0] && Math.min(a[1], c[1]) >= SURE;
}

/**
 * Nothing written, and nobody need look again: neither the other readers nor a
 * person. Only for a row that the search for light pencil offered, a quarter of
 * all empty ones; a box with plain ink in it has to be `settled`.
 */
export function empty(b: ReadBox): boolean {
  const a = get(b, "clean2"), c = get(b, "count");
  return !!b.unfound && a[0] === 0 && c[0] === 0 && Math.min(a[1], c[1]) >= EMPTY_SURE;
}
export const EMPTY_SURE = 0.98;

function surest(b: ReadBox, who: readonly Reader[]): number {
  const weight = new Map<number, number>();
  for (const r of who) { const [v, sure] = get(b, r); weight.set(v, (weight.get(v) ?? 0) + Math.max(sure, 0.01)); }
  let best = -1, most = -1;
  for (const [v, w] of weight) if (w > most || (w === most && v < best)) { best = v; most = w; }
  return best;
}

/**
 * The fast way, for a phone: a quarter of the readings. On the 3,717 test boxes
 * 83 are wrong before a person looks, 81 with all the readers. But nobody looks
 * for sums, notes and tallies, so after a person 11 are still wrong (181 off in
 * all) and not 1 (1 off). The person sees 259 boxes, not 429 (31 December 2026).
 */
const FAST_SURE = 0.98;
/** A person sees the boxes more doubtful than this, the most doubtful first. 0.01 showed 143 and left 22 wrong. */
const FAST_DOUBT = 0.003;
export const askSecond = (b: ReadBox): boolean => get(b, "clean2")[1] < FAST_SURE;

/** The surer of the two, and the doubt: all of it where they give two numbers. */
function fastReading(b: ReadBox): { value: number; doubt: number } {
  const a = get(b, "clean2"), c = b.reads.count ?? a, best = a[1] >= c[1] ? a : c;
  return { value: best[0], doubt: a[0] === c[0] ? 1 - best[1] : 1 };
}

export function answer(b: ReadBox): number {
  if (b.slash) return 0;
  if (b.fast) return fastReading(b).value;
  if (empty(b)) return 0;
  if (settled(b) || b.faint) return get(b, "clean2")[0];
  let v = surest(b, VOTE);
  if (v >= 1000) { // never believed: the readers that say less decide
    const small = VOTE.filter((r) => get(b, r)[0] < 1000);
    if (small.length) v = surest(b, small);
  }
  const [m, sure] = get(b, "marks");
  if (sure >= 0.95 && m < v && (m === 0 || String(v).endsWith(String(m)))) v = m;
  const c = b.tally?.[0] ?? 0;
  return c > 0 && c !== v && TALLY.filter((r) => get(b, r)[0] === c).length >= 3 ? c : v;
}

/** The share of belief that is not on our number. */
function doubt(b: ReadBox, who: readonly Reader[], ours: number): number {
  let sum = 0;
  for (const r of who) { const [v, sure] = get(b, r); sum += v === ours ? 1 - sure : Math.max(sure, 0.5); }
  return sum / who.length;
}

/** The copy as plain text: the reader writes circles and fractions as formulas. */
export function cleanCopy(text: string): string {
  return text.replace(/\\textcircled\{([^}]*)\}/g, "$1").replace(/\\(?:frac|dfrac)\{([^}]*)\}\{([^}]*)\}/g, "$1/$2")
    .replaceAll("\\pm", "±").replaceAll("\\sim", "~").replaceAll("\\approx", "~").replaceAll("½", "1/2").replaceAll("＋", "+")
    .replaceAll("$", " ").replace(/\s+/g, " ").trim();
}

const PLUS = [
  /\d\s*\+|\+\s*\d|\d\s*t(?![a-z])/,                                    // 50+12, 50+, +50 (a lone + is often a crossed tally)
  /(?<![A-Za-z\d])[sS][oO0]\s*[+tT](?![a-z])/,                          // 50+ copied SO+, SOT
  /(?<!\d)\d{1,2}0\s*[xX](?![A-Za-z\d])|^[xX=]\s*\d{1,2}0$/,             // 20+ copied 20x, ~20 copied x20 or =40
  /[\da-z]\s*\^\s*\{?\+/,                                               // 6 with a small +
  /\d\s*(?:or|0r)\s*\d|\d\s*&\s*\d/i,                                   // 4 or 5, 1 & 1
  /(?<!\d)\d{1,2}\s*d\s*[o0O6][zZ2](?!\d)/i,                            // 3 doz copied 3d02
];
const OTHER_NOTES = [
  /(?<![\d.,])\d{1,3}[.][1-9]\d?(?![\d.])|(?<!\d)[.]\s*5(?!\d)/,        // 0.5, 1.5, .5
  /(?<!\d)[1-9]\s*\/\s*[2-4](?!\d)/,                                    // 1/2
  /(?<![\d/])(?:\d{2}\s*\/\s*\d{1,2}|\d\s*\/\s*(?:\d{2}|[2-9]))(?![\d/])/, // 20/17, 1/5th
  /[?~±≈]\s*\d|\d\s*[?~±≈]|\?/,                                         // 20?, ~30
  /\b(?:a lot|alot|lots|many|tons?|about|approx\w*|around|over|more|less|dozens?|hundreds?|half|yards?|ft|feet)\b/i,
];
const isSum = (t: string) => PLUS.some((r) => r.test(t));
/** A sum, a half, "about 30", "a lot": something a single number cannot say. */
export const isNote = (t: string) => isSum(t) || OTHER_NOTES.some((r) => r.test(t));

const digitsOf = (t: string) => t.replace(/\D/g, "");
const allDigits = (t: string) => /^\d+$/.test(t);

function hasWord(copy: string): boolean {
  const t = copy.replace(/```(?:markdown)?|\\[a-z]+|[{}$]/g, " ");
  if (/[√✓✔☑]/.test(t) || /^[Vv]$/.test(t.trim())) return true;
  // Strokes are copied as letters like these: "lll", "HH".
  return (t.match(/[A-Za-z]{3,}/g) ?? []).some((w) => !/^[IiLlTtHhMmWwNnUuVvOoSsZz]+$/.test(w)) || /\d\s*[A-Za-z]{3,}/.test(t);
}

function onlyStrokes(t: string, ours: number): boolean {
  const s = t.replaceAll("```markdown", "").replaceAll("```", "").trim();
  if (ours < 2 || /[02-9]/.test(s) || s.replace(/[\s|/\\lI1\-_.,()#H]/g, "")) return false;
  return !(allDigits(s) && Number(s) === ours);
}

/** Signs that a person must look, however sure the readers are. */
function mustSee(b: ReadBox, ours: number): Why | null {
  const t = cleanCopy(b.copy), [c, sure] = b.tally ?? [0, 0], s = String(ours);
  if (isNote(t) || isSum(cleanCopy(b.rowCopy))) return "sum or note";
  if (!b.writeIn && hasWord(b.copy)) return "word";
  if (ours > 0 && allDigits(t) && t.length === s.length + 1 && t.endsWith(s) && t[0] !== "1") return "a digit in front"; // "~10" copied 210
  if (ours === 1 && c >= 5 && c !== 6 && sure >= 0.9) return "one with tallies";
  if (c >= 5 && c <= 15 && ours > 0 && c !== ours && c !== ours + 5 && sure >= 0.99) return "tallies do not fit";
  if (ours >= 100 && digitsOf(t).length <= 1) return "100 not in the copy";
  if ((allDigits(t) && s.length > t.length) || /^XX?$/i.test(t)) return "copy is shorter";
  return null;
}

/** Tallies in the box, or writing that is not a number. */
function looksLikeTallies(b: ReadBox, ours: number): boolean {
  const t = cleanCopy(b.copy), [c, sure] = b.tally ?? [0, 0], digits = digitsOf(t);
  const written = b.writeIn ? cleanCopy(b.rowCopy).replace(/^[\s\S]*?write[- ]?in\)?\s*:?/i, "") : "";
  return onlyStrokes(t, ours) || !digits || /[A-Za-z]{2,}/.test(written)
    || (ours === 0 && c >= 2 && sure >= 0.9) || (ours > 0 && c > 0 && c !== ours && sure >= 0.99)
    || (ours > 1 && t.includes("11") && digits.length >= 3 && digits !== String(ours))
    || (ours > 0 && /[^\d\s.,|/\\\-_`()IlOo]/.test(t.replace(/`+(?:markdown)?/g, "").trim()))
    || /[[(].*[\])]/.test(t);
}

/** Specks, dashes, a lone stroke, a longer copy than our number. */
function looksLikeAMark(b: ReadBox, ours: number): boolean {
  const t = cleanCopy(b.copy), digits = digitsOf(t);
  return /^\d{1,2}\s*\.\s*$/.test(t) || digits.length >= String(ours).length + 2 || ((ours === 11 || ours === 111) && /^1+$/.test(digits))
    || (ours === 0 && /[1-9]/.test(t)) || (ours === 1 && /^[1Il|/\\'.\-]$/.test(t));
}

/**
 * One reader is sure of our number with one more digit before it: "~10" is read
 * as 210. The copy mostly says so too (`mustSee`), but it is a coin toss between
 * "210" and "110". Not a 1, which is how a last tally stroke is read.
 */
function digitInFront(b: ReadBox, ours: number): boolean {
  const s = String(ours);
  return ours > 0 && Object.values(b.reads).some(([v, sure]) => {
    const t = String(v);
    return sure >= 0.9 && t.length === s.length + 1 && t.endsWith(s) && t[0] !== "1";
  });
}

/**
 * On light pencil two readers are asked, and above this they give two different
 * numbers. It was 0.6, which let boxes go by that they were split on evenly: on
 * the 13 cleanups 0.45 shows 4 more boxes a cleanup and leaves 45 wrong after a
 * person instead of 55 (31 December 2026).
 */
const FAINT_DOUBT = 0.45;

/** Every box of one cleanup: its number, and why a person looks at it (null: nobody has to). Same order as given. */
export function readCleanup(boxes: readonly ReadBox[]): BoxAnswer[] {
  const values = boxes.map(answer), at = new Map(boxes.map((b, i) => [`${b.card}:${b.row}`, values[i]!]));
  const out: BoxAnswer[] = boxes.map((b, i) => ({ value: values[i]!, why: null, sure: b.slash ? 1 : b.fast ? 1 - fastReading(b).doubt : 1 - doubt(b, settled(b) || b.faint || empty(b) ? FIRST : VOTE, values[i]!) })), line: { i: number; doubt: number }[] = [];
  let always = 0;
  boxes.forEach((b, i) => {
    if (values[i] === 0 && b.things) { // "paint roller" and no number: the sheets count one of each thing
      out[i] = { value: b.things, why: "word", sure: 0 };
      always++;
      return;
    }
    if (b.fast) {
      if (values[i]! > 0 && (b.named ?? 0) > 1) { out[i]!.why = "sum or note"; always++; return; }
      const d = b.slash ? 0 : fastReading(b).doubt;
      if (d > FAST_DOUBT) line.push({ i, doubt: d });
      return;
    }
    if (empty(b)) return;
    // "Duct tape 1, confetti 100" was read as 1: several things in one row are a sum.
    const v = values[i]!, sign = v > 0 && (b.named ?? 0) > 1 ? "sum or note" : mustSee(b, v);
    if (sign) { out[i]!.why = sign; always++; return; }
    if (settled(b)) return;
    if (b.faint) {
      const d = doubt(b, FIRST, v);
      if (d > FAINT_DOUBT) out[i]!.why = "readers disagree";
      else if (d > 0.01) line.push({ i, doubt: d });
      return;
    }
    const d = doubt(b, DOUBT, v);
    if (d > 0.2 || digitInFront(b, v)) out[i]!.why = "readers disagree";
    const twoRows = v >= 10 && [-1, 1].some((s) => at.get(`${b.card}:${b.row + s}`) === v); // one number written big over two rows
    if ((looksLikeTallies(b, v) && d > 0.005) || ((looksLikeAMark(b, v) || twoRows) && d > 0.02)) line.push({ i, doubt: doubt(b, VOTE, v) });
  });
  line.sort((a, b) => b.doubt - a.doubt);
  for (const { i } of line.slice(0, Math.max(0, MOST_SHOWN - always))) out[i]!.why ??= boxes[i]!.fast ? "readers disagree" : "tally or mark";
  return out;
}

/**
 * A line down the TOTAL column, drawn by hand for "nothing here" or left by the
 * scanner: the readers take the piece in each box for a 1. `through` is
 * `strokeThrough` of the boxes read as 1, `tally` the count of their tallies. Not
 * a number where at least three boxes of a side have it, unless there are surely
 * tallies beside it (a line alone is counted 5, a third sure). Gives "side:row". On 28 cleanups: four cards, and no real 1.
 */
export function linesDown(ones: readonly { side: string; row: number; through: boolean; tally: Reading | null }[]): Set<string> {
  const lines = ones.filter((o) => o.through), out = new Set<string>();
  for (const { side, row, tally } of lines) if (!(tally && tally[0] > 0 && tally[1] >= 0.9) && lines.filter((o) => o.side === side).length >= 3) out.add(`${side}:${row}`);
  return out;
}

/**
 * Cards where the volunteer drew "/" in every empty row: the readers take each
 * for a 1. `lean` is `strokeLean` of the boxes read as 1. A lone stroke that
 * leans 25 degrees or more is nothing written, on a side of a card with at least
 * three of them that are at least 40% of its lone strokes. By side, not by card:
 * that is how the rule was measured, and real 1s on the front must not go
 * because of slashes on the back. Gives "side:row".
 */
export function slashes(ones: readonly { side: string; row: number; lean: number | null }[]): Set<string> {
  const sides = new Map<string, { row: number; lean: number }[]>(), out = new Set<string>();
  for (const { side, row, lean } of ones) if (lean !== null) sides.set(side, [...(sides.get(side) ?? []), { row, lean }]);
  for (const [side, strokes] of sides) {
    const slanted = strokes.filter((s) => s.lean >= 25);
    if (slanted.length >= 3 && slanted.length >= 0.4 * strokes.length) for (const s of slanted) out.add(`${side}:${s.row}`);
  }
  return out;
}
