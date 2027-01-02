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
 * - Light pencil gets a second look from a reader that was taught on it. It never
 *   changes a number, only whether a person is asked (`askAgain`).
 */
export type Reader = "more" | "count" | "full" | "hard" | "crowd" | "bigrow" | "soup" | "clean2" | "marks" | "again";
/** A number and how sure the reader is of it, 0 to 1. */
export type Reading = readonly [value: number, sure: number];

export interface ReadBox {
  card: string;
  row: number;
  /** `clean2` always, `count` unless `askSecond` says no, `full` only when `settled` says no, the other six only when `agreed` says no too, and the last of those, `bigrow`, only when `askLast` says so. `again` where `askAgain` says so. */
  reads: Partial<Record<Reader, Reading>>;
  /** Read with the written number covered. Null where that changes nothing (`checksFor`). */
  tally: Reading | null;
  /** What the untuned reader copies from the box, and from the whole row. Null: not copied, nobody doubts the number (`checksFor`). */
  copy: string | null;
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
  /** How many things the words in a write-in row come to ("tape 2, a cup" is 3), and how many are named (2). */
  things?: number;
  named?: number;
  /** An "Other" row with writing beside its box (`writtenBeside`) or an ordinary one with a word there (`hasOwnWord`), and the last row with writing under it (`writtenBelow`). */
  beside?: boolean;
  below?: boolean;
  /** The number in the box is the one of the row next door, over the printed line, and was read in both (`numberNextDoor`). */
  nextDoor?: boolean;
  /** The scan ends before the box does (`markCutOff`). */
  cutOff?: boolean;
}
export type Why = "sum or note" | "word" | "a digit in front" | "one with tallies" | "tallies do not fit" | "100 not in the copy" | "copy is shorter" | "readers disagree" | "tally or mark";
/** `sure`: how much of the readers' belief is on the number, 0 to 1. */
export interface BoxAnswer { value: number; why: Why | null; sure: number }

const VOTE: readonly Reader[] = ["more", "count", "full", "hard", "crowd", "bigrow", "soup", "clean2"];
const FIRST: readonly Reader[] = ["clean2", "count"];
/** `soup` twice: for the average of three readers that stood here, which said the same and cost a reading. */
const DOUBT: readonly Reader[] = ["marks", "full", "hard", "bigrow", "soup", "crowd", "soup"];
const TALLY: readonly Reader[] = ["more", "count", "marks", "full", "hard", "bigrow", "soup"];
const SURE = 0.995;
/** Most boxes a person is asked to look at per cleanup; notes and strong disagreements come on top. */
export const MOST_SHOWN = 40;

const get = (b: ReadBox, r: Reader): Reading => {
  const v = b.reads[r] ?? (r !== "clean2" && r !== "count" && r !== "full" && agreed(b) ? [b.reads.clean2![0], lowest(b)] as const
    : r === "bigrow" && !askLast(b) ? [leading(b)[0], 0.5] as const : undefined);
  if (!v) throw new Error(`card ${b.card} row ${b.row}: reader ${r} has not read this box`);
  return v;
};

/** A reader's text as a number: its digits, four at the most. No digits, or raised or circled ones among them, is 0. */
export function readNumber(text: string): number {
  return /[¹²³⁰⁴-⁹₀-₉①-⑨]/.test(text) ? 0 : Number(text.replace(/[^0-9]/g, "").slice(0, 4));
}

/**
 * A row of the light-pencil search that the first reader is this sure is empty,
 * four in five of them: over 13 cleanups the same rows with a number are missed
 * without the second, and 51 mistakes get past a person instead of 53
 * (31 December 2026).
 */
function emptyAlone(b: ReadBox): boolean {
  const a = get(b, "clean2");
  return !!b.unfound && a[0] === 0 && a[1] >= EMPTY_ALONE;
}
const EMPTY_ALONE = 0.998;

/**
 * The first reader is as good as certain of a number, as it is of 2 in 10. Where
 * the second agrees its tallies are not counted. The second is asked all the same:
 * it was not for a day, which changed nothing on 22,260 test rows, and then a 58
 * on a card from none of them was read as 50, 99.997% sure (1 January 2027).
 */
function certain(b: ReadBox): boolean {
  const a = b.reads.clean2;
  return !!a && a[0] > 0 && a[1] >= CERTAIN;
}
const CERTAIN = 0.9999;

/** Whether the second reader looks at a box. */
export function askSecond(b: ReadBox): boolean {
  return !emptyAlone(b);
}

/**
 * The two readers that see the tallies best are both very sure of the same other
 * number: 58, of eleven fives and three, where the rest took an 8 in two loops for
 * a 0. None of the 771 unsure boxes of the 13 cleanups that no person is shown
 * are like this.
 */
function talliesSayOther(b: ReadBox, ours: number): boolean {
  const c = get(b, "count"), m = get(b, "marks");
  return c[0] === m[0] && c[0] !== ours && Math.min(c[1], m[1]) >= 0.99;
}

/** The first two readers agree and are both very sure: no other reader is needed. */
export function settled(b: ReadBox): boolean {
  if (emptyAlone(b)) return false;
  const a = get(b, "clean2"), c = get(b, "count");
  return a[0] === c[0] && Math.min(a[1], c[1]) >= SURE;
}

/**
 * Light pencil is where most mistakes got past a person: 28 of 43 on the 13
 * cleanups. A reader taught on such rows looks at them once more, except where
 * the first one is this sure there is nothing, three in four of them.
 *
 * It does not change the number, it misreads too many others for that. A person
 * is asked where it does not believe the number, and is not where only the first
 * two readers disagreed and it is very sure. On the 13 cleanups 33 mistakes get
 * past a person instead of 43, and 610 boxes are shown instead of 643. Chosen on
 * 6 of them, then tried once on the other 7 (1 January 2027).
 */
export function askAgain(b: ReadBox): boolean {
  const [v, sure] = get(b, "clean2");
  return !!b.faint && !b.slash && (v > 0 || 1 - sure > AGAIN_ASK);
}
const AGAIN_ASK = 0.0025, AGAIN_SURE = 0.99;

/** How sure the second look is of our number; null where it was not asked. */
function secondLook(b: ReadBox, ours: number): number | null {
  const a = b.reads.again;
  return a && askAgain(b) ? (a[0] === ours ? a[1] : 0) : null;
}

const THREE: readonly Reader[] = ["clean2", "count", "full"];
const lowest = (b: ReadBox) => Math.min(...THREE.map((r) => b.reads[r]![1]));

/**
 * Not settled by the first two, but the third says the same number and all three
 * are quite sure: the other six are not asked, and are taken to say the same, as
 * sure as the least sure of the three. That is 6 in 10 of the boxes that are not
 * settled. The same numbers come out on the 4,125 test boxes and on 13 whole
 * cleanups, and no more mistakes get past a person; from 0.9 two more did
 * (31 December 2026).
 */
export function agreed(b: ReadBox): boolean {
  const v = b.reads.clean2?.[0];
  return THREE.every((r) => b.reads[r]?.[0] === v) && lowest(b) >= AGREED;
}
const AGREED = 0.98;

/**
 * Nothing written, and nobody need look again: neither the other readers nor a
 * person. Only for a row that the search for light pencil offered, a quarter of
 * all empty ones; a box with plain ink in it has to be `settled`.
 */
export function empty(b: ReadBox): boolean {
  if (emptyAlone(b)) return true;
  const a = get(b, "clean2"), c = get(b, "count");
  return !!b.unfound && a[0] === 0 && c[0] === 0 && Math.min(a[1], c[1]) >= EMPTY_SURE;
}
export const EMPTY_SURE = 0.98;

/**
 * What is still worth reading after the first two readers. Each thing left out
 * was left out on the 4,125 test boxes and on 13 whole cleanups, and the same
 * numbers come out and no more mistakes get past a person (31 December 2026).
 *
 * - Very sure of a number: copied only to find a plus sign ("10+" was read as 10
 *   and nobody was shown it), not for a 0. Its tallies are counted
 *   under 10; the count is not compared with a larger number beyond 15 (`mustSee`), and
 *   from 10 on it found nothing.
 * - As good as certain (`certain`), and the second agrees: no tallies. Without those counts the same
 *   numbers come out, 45 mistakes get past a person instead of 46 on the 13
 *   cleanups, and fewer right boxes are shown (1 January 2027).
 * - Very sure there is nothing: no check can change that.
 * - Light pencil or tallies only (`faint`) and both say the same: not copied.
 * - The whole row is copied to find the sum beside a number ("50+" read as 50),
 *   so not where both say the same number under 10. In light pencil wherever
 *   there is a number ("10+" in pencil was read 10, 2 January 2027). A
 *   write-in row always is, for its words, and engine.ts adds the empty rows
 *   that may have words in them (`mayHoldWords`).
 *
 * Where three agree (`agreed`) the copies stay: one of them found a 115 read as 50.
 */
export function checksFor(b: ReadBox, writeInRow: boolean): { tally: boolean; copy: boolean; rowCopy: boolean } {
  if (empty(b)) return { tally: false, copy: false, rowCopy: false };
  const sure = settled(b), a = get(b, "clean2"), c = get(b, "count"), same = a[0] === c[0] && Math.min(a[1], c[1]) >= 0.95;
  return { tally: !sure || (a[0] > 0 && a[0] < 10 && !certain(b)), copy: sure ? !b.faint && a[0] > 0 : !(b.faint && same), rowCopy: (b.faint ? answer(b) > 0 : !(sure || (same && a[0] < 10))) || writeInRow };
}

const BUT_LAST = VOTE.filter((r) => r !== "bigrow");

/** What the readers without `bigrow` say together, and how far that is ahead of every other number. */
function leading(b: ReadBox): readonly [value: number, ahead: number] {
  const v = surest(b, BUT_LAST), others = new Map<number, number>();
  let own = 0;
  for (const r of BUT_LAST) { const [n, sure] = get(b, r), w = Math.max(sure, 0.01); if (n === v) own += w; else others.set(n, (others.get(n) ?? 0) + w); }
  return [v, own - Math.max(0, ...others.values())];
}

/**
 * Whether `bigrow` can still change a box: its pictures are large, and one costs
 * as much as twenty of another reader's. Not where the other seven are more than
 * its whole vote ahead, and a person sees the box for the same reason whatever it
 * says. Asked when all the others and the checks are in. Three in ten of the open boxes go without it;
 * on the 13 cleanups every number is the same and one box more is shown (1 January 2027).
 */
export function askLast(b: ReadBox): boolean {
  const [v, ahead] = leading(b), c = b.tally?.[0] ?? 0;
  if (v >= 1000 || ahead <= 1.0001) return true;
  if (c > 0 && c !== v && TALLY.filter((r) => r !== "bigrow" && get(b, r)[0] === c).length === 2) return true;
  const without: ReadBox = { ...b, reads: { ...b.reads, bigrow: [v, 1] } }, ours = answer(without);   // the same number with any reading of `bigrow`
  return !mustSee(b, ours) && !(doubt(b, DOUBT.filter((r) => r !== "bigrow"), ours) * (DOUBT.length - 1) / DOUBT.length > 0.2);
}

/**
 * Whether the row of a box is still to be copied, of those `checksFor` names.
 * Asked when the number in the box is copied and all the others but `bigrow` are
 * in. Always for light pencil and for a box the first two settled: engine.ts has
 * those copied for the words in them (`mayHoldWords`). Of the others, not where
 * that copy is a note already, nor where the readers disagree so much that a person sees the box whichever number comes out and whatever
 * `bigrow` says: the row is only searched for one more reason to ask them. One in
 * five goes without it; on the 13 cleanups every number, every box shown and
 * every reason is the same (1 January 2027).
 */
export function askRowCopy(b: ReadBox, writeInRow: boolean): boolean {
  if (writeInRow) return true;
  if (settled(b) || empty(b) || b.faint) return true;
  if (b.copy !== null && isNote(cleanCopy(b.copy))) return false;
  const who = DOUBT.filter((r) => r !== "bigrow"), said = [...BUT_LAST, "marks" as const].map((r) => get(b, r)[0]);
  return ![...said, b.tally?.[0] ?? 0, -1].every((v) => doubt(b, who, v) * who.length / DOUBT.length > 0.2);   // -1: a number nobody else says
}

function surest(b: ReadBox, who: readonly Reader[]): number {
  const weight = new Map<number, number>();
  for (const r of who) { const [v, sure] = get(b, r); weight.set(v, (weight.get(v) ?? 0) + Math.max(sure, 0.01)); }
  let best = -1, most = -1;
  for (const [v, w] of weight) if (w > most || (w === most && v < best)) { best = v; most = w; }
  return best;
}

/**
 * "N/A" in the box: nothing of this was found. The number readers were never
 * taught it and made 114, 4 and 0 of it, and it took one of a person's looks; the
 * copy had all six of one card right. In 7,000 copies of other boxes, on 17
 * cleanups, it never says so (1 January 2027).
 */
export const saysNone = (b: ReadBox) => /^n\s*[/\\|]\s*a\s*\.?$/i.test(cleanCopy(b.copy ?? ""));

export function answer(b: ReadBox): number {
  if (b.slash || empty(b) || saysNone(b)) return 0;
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
  /∞|\\infty/,                                                          // "so many" in one sign: it was read as 0
  /\b(?:a lot|alot|lots|many|tons?|about|approx\w*|around|over|more|less|dozens?|hundreds?|half|yards?|ft|feet)\b/i,
];
/** A plus sign, but not a crossed tally at the edge of the box ("+111 33"). */
const isPlus = (t: string) => t.includes("+") && isSum(t.replace(/(?<!\d\s*)\+\s*1+(?!\d)/g, " "));
const isSum = (t: string) => PLUS.some((r) => r.test(t));
/** A sum, a half, "about 30", "a lot": something a single number cannot say. */
export const isNote = (t: string) => isSum(t) || OTHER_NOTES.some((r) => r.test(t));

/**
 * A sum or a note in the copy of a row in light pencil (`handwriting`): "10+",
 * "too many", or the pieces of a sum with no plus, "10, 11, 18". Tallies are
 * copied there as 11, 12.11, 14+1 or 000, and a speck as "?": those are none.
 */
export function lightNote(copy: string): boolean {
  const t = cleanCopy(copy).replace(/\d+(?:\s*\.\s*\d+)+|\+\s*1+(?!\d)|(?<!\d)\s*\?/g, " ");
  return isNote(t) || /\bmuch\b/i.test(t) || new Set((t.match(/(?<!\d)\d{2,3}(?!\d)/g) ?? []).filter((n) => !/^[01]+$/.test(n) || n === "10" || n === "100")).size >= 2;
}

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

/** An ordinary row in light pencil: where it has a number, its handwriting alone is copied. */
export const ofLight = (b: ReadBox) => !!b.faint && !b.writeIn;

/** Signs that a person must look, however sure the readers are. */
function mustSee(b: ReadBox, ours: number): Why | null {
  // Of a box the first two readers settled only a plus sign counts: on 17 cleanups the copy's
  // other signs found no mistake there, and the plus a "10+" nobody was shown (1 January 2027).
  const copy = settled(b) ? null : b.copy;
  const [c, sure] = b.tally ?? [0, 0], s = String(ours), t = copy === null ? s : cleanCopy(copy);
  if (copy !== b.copy && !b.faint && isPlus(cleanCopy(b.copy!))) return "sum or note";
  if (isNote(t) || (ofLight(b) && ours > 0 ? lightNote(b.rowCopy) : isSum(cleanCopy(b.rowCopy)))) return "sum or note";
  if (!b.writeIn && hasWord(copy ?? "")) return "word";
  if (ours > 0 && allDigits(t) && t.length === s.length + 1 && t.endsWith(s) && t[0] !== "1") return "a digit in front"; // "~10" copied 210
  if (ours === 1 && c >= 5 && c !== 6 && sure >= 0.9) return "one with tallies";
  if (c >= 5 && c <= 15 && ours > 0 && c !== ours && c !== ours + 5 && sure >= 0.99) return "tallies do not fit";
  if (ours >= 100 && digitsOf(t).length <= 1) return "100 not in the copy";
  if ((allDigits(t) && s.length > t.length) || /^XX?$/i.test(t)) return "copy is shorter";
  return null;
}

/** Tallies in the box, or writing that is not a number. */
function looksLikeTallies(b: ReadBox, ours: number): boolean {
  const t = cleanCopy(b.copy ?? ""), [c, sure] = b.tally ?? [0, 0], digits = digitsOf(t);
  const written = b.writeIn ? cleanCopy(b.rowCopy).replace(/^[\s\S]*?write[- ]?in\)?\s*:?/i, "") : "";
  return onlyStrokes(t, ours) || !digits || /[A-Za-z]{2,}/.test(written)
    || (ours === 0 && c >= 2 && sure >= 0.9) || (ours > 0 && c > 0 && c !== ours && sure >= 0.99)
    || (ours > 1 && t.includes("11") && digits.length >= 3 && digits !== String(ours))
    || (ours > 0 && /[^\d\s.,|/\\\-_`()IlOo]/.test(t.replace(/`+(?:markdown)?/g, "").trim()))
    || /[[(].*[\])]/.test(t);
}

/** Specks, dashes, a lone stroke, a longer copy than our number. */
function looksLikeAMark(b: ReadBox, ours: number): boolean {
  const t = cleanCopy(b.copy ?? ""), digits = digitsOf(t);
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
/** Light marks that the two call nothing are not worth a look up to this: none of those looks found a mistake on the 13 cleanups (1 January 2027). */
const NOTHING_THERE = 0.2;
/**
 * The places that are left go to the boxes with tallies or an odd mark that the
 * readers are least sure of, and only above this. Nearly sure ones filled the
 * list up to the limit for nothing: of 181 such looks on the 13 cleanups 12
 * found a mistake. This takes away 72 of them and none of the 12. Chosen on 6
 * of the cleanups, then tried once on the other 7 (1 January 2027).
 */
const WORTH_A_LOOK = 0.02;

/** Every box of one cleanup: its number, and why a person looks at it (null: nobody has to). Same order as given. */
export function readCleanup(boxes: readonly ReadBox[]): BoxAnswer[] {
  const values = boxes.map(answer), at = new Map(boxes.map((b, i) => [`${b.card}:${b.row}`, values[i]!]));
  const out: BoxAnswer[] = boxes.map((b, i) => ({ value: values[i]!, why: null, sure: b.slash || saysNone(b) ? 1 : 1 - doubt(b, emptyAlone(b) ? ["clean2"] : settled(b) || b.faint || empty(b) ? FIRST : VOTE, values[i]!) })), line: { i: number; doubt: number }[] = [];
  let always = 0;
  boxes.forEach((b, i) => {
    if (values[i] === 0 && b.things) { // "paint roller" and no number: the sheets count one of each thing
      out[i] = { value: b.things, why: "word", sure: 0 };
      always++;
      return;
    }
    const unread = b.below || (values[i] === 0 && b.beside); // words that no reader made a number of
    if (empty(b) && !unread) return;
    // "Duct tape 1, confetti 100" was read as 1: several things in one row are a sum. Not with a plain ink number in
    // the box, that is the total: of 38 such looks on the 13 cleanups none found a mistake, all 7 that this
    // reason found were in rows without one; nor was one clearly wrong on four cleanups of 2026 (1 January 2027).
    const v = values[i]!, sign = v > 0 && b.faint && (b.named ?? 0) > 1 ? "sum or note" : mustSee(b, v) ?? (unread ? "word" : null);
    if (sign) { out[i]!.why = sign; always++; return; }
    if (saysNone(b)) return;
    // A 7 with the scan's edge through it was read as 0, so a 0 in ink is shown there too.
    if ((b.nextDoor && v > 0) || (b.cutOff && (v > 0 || !b.faint || !settled(b)))) { out[i]!.why = "readers disagree"; return; }
    if (settled(b)) return;
    if (b.faint) {
      const d = doubt(b, FIRST, v);
      if (d > FAINT_DOUBT) { if ((secondLook(b, v) ?? 0) < AGAIN_SURE) out[i]!.why = "readers disagree"; }
      else if (d > 0.01 && (v > 0 || d > NOTHING_THERE)) line.push({ i, doubt: d });
      return;
    }
    const d = doubt(b, DOUBT, v);
    if (d > 0.2 || digitInFront(b, v) || talliesSayOther(b, v)) out[i]!.why = "readers disagree";
    const twoRows = v >= 10 && [-1, 1].some((s) => at.get(`${b.card}:${b.row + s}`) === v); // one number written big over two rows
    if ((looksLikeTallies(b, v) && d > 0.005) || ((looksLikeAMark(b, v) || twoRows) && d > 0.02)) line.push({ i, doubt: doubt(b, VOTE, v) });
  });
  line.sort((a, b) => b.doubt - a.doubt);
  for (const { i } of line.filter((l) => l.doubt > WORTH_A_LOOK).slice(0, Math.max(0, MOST_SHOWN - always))) out[i]!.why ??= "tally or mark";
  boxes.forEach((b, i) => { if (!saysNone(b) && (secondLook(b, values[i]!) ?? 1) < 0.5) out[i]!.why ??= "readers disagree"; });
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
