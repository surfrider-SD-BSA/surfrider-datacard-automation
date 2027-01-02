/**
 * Write-ins: what volunteers write beside "Other (write-in):" on the back of
 * the card ("string, sandpaper, confetti", "paper clip |"), read by the phone's
 * own text reader (Apple Vision) and listed in the spreadsheet with how many of
 * each. A volunteer asked for it: the chapter's sheet has one "Other" count per
 * section and nowhere to say what the things were.
 *
 * The phone reads a picture of each write-in row (`writeInRegion`): the row
 * from the column's left edge up to the TOTAL box, and the room below it where
 * words hang off the line. `cleanWriteIn` takes what it read and drops the
 * card's own printing; `writeInItems` splits what is left into things and
 * counts for the spreadsheet.
 */
import type { Rect } from "./cells";
import type { GrayImage } from "./image";
import { CARD_LABELS } from "./card-labels";
import { TAXONOMY } from "./taxonomy";

/** The "Other (write-in)" rows, all on the back of the card. */
export const WRITE_IN_ROWS: ReadonlySet<number> = new Set(
  TAXONOMY.filter((item) => item.name.startsWith("Other (do not write")).map((item) => item.row),
);

/**
 * Where to read a write-in row, in the registered page's coordinates: from the
 * column's left edge (the page's edge, or the middle of the page for the right
 * column) to just short of the TOTAL box, and from the top of the row to one
 * and a half rows below it at the foot of the page, where there is room to
 * write. The other four have a dark heading below them, and past it the next
 * row's label, which came out as a write-in when it was cut in half
 * ("Condiame" for Condoms).
 */
export function writeInRegion(total: Rect, tally: Rect, page: { width: number; height: number }): Rect {
  const top = Math.min(total.y, tally.y), bottom = Math.max(total.y + total.height, tally.y + tally.height);
  const h = bottom - top;
  const x0 = tally.x > page.width / 2 ? Math.round(page.width * 0.52) : 0;
  const y0 = Math.max(0, Math.floor(top - 0.15 * h));
  const x1 = Math.max(x0 + 1, Math.floor(total.x - 2));
  const y1 = Math.min(page.height, Math.ceil(bottom + (bottom > 0.85 * page.height ? 1.5 : 0.9) * h));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Whether the text reader is given a row. With the handwriting readers
 * (`rowCut`) every write-in row: "duct tape 1, confetti 100" beside an empty box
 * has no number to go by, only what looks like tallies, and was left out until 31
 * December 2026. Otherwise only a row with a number has something to name.
 */
export const readsWords = (cell: { writeIn?: unknown; hasValue: boolean; rowCut?: unknown }) => !!cell.writeIn && (cell.hasValue || !!cell.rowCut);

/**
 * A write-in row's picture with light pencil made dark: whatever is a little
 * darker than the paper (the level two fifths of the picture are lighter
 * than) comes out four times as dark. The phone's text reader finds words in 41
 * rows it reads nothing in otherwise, and misses 18 others, so it gets both.
 */
export function darkened({ width, height, data }: GrayImage): GrayImage {
  const count = new Uint32Array(256);
  for (const v of data) count[v]!++;
  let paper = 255;
  for (let n = 0; paper > 0; paper--) if ((n += count[paper]!) > 0.4 * data.length) break;
  return { width, height, data: data.map((v) => Math.max(0, Math.min(255, 255 - (paper - 6 - v) * 4))) };
}

/**
 * A write-in row's picture with the next section's dark heading painted white.
 * The 2026 card prints a line through "RUBBER & LATEX", which the text reader
 * took for writing ("HUBBER", "OBBE"): 12 empty rows on 41 cards got a number
 * and were shown to a person. Painted and not cut off, as the reader misses more
 * words in a lower picture. The heading is the first five lines in a row, below
 * the top third, that are mostly dark; it starts up to eight lines higher, where
 * the edge of a tilted one comes in.
 */
export function withoutHeading({ width, height, data }: GrayImage): GrayImage {
  const dark = Array.from({ length: height }, (_, y) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (data[y * width + x]! < 150) n++;
    return n / width;
  });
  let top = -1;
  for (let y = Math.floor(0.3 * height); y < height - 4 && top < 0; y++) if (dark.slice(y, y + 5).every((d) => d >= 0.6)) top = y;
  if (top < 0) return { width, height, data };
  for (let n = 0; n < 8 && dark[top - 1]! > 0.1; n++) top--;
  return { width, height, data: data.map((v, i) => (i >= top * width ? 255 : v)) };
}

/** "N/A" (read "NIA"), "none", "TOTAL" cut in half, and a heading's words read apart ("RUBBER &", "LATEX"). */
const NOTHING = /^\W*(?:n\W*[\/|1Il]\W*a|none|nothing|(?:to)?tal|(?:rubber|paper) &\W*|(?:& )?latex|& wood)\W*$/i;

const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** Everything printed near the write-in rows, as letters only. */
const PRINTED: string[] = [
  ...new Set(
    [
      ...Object.values(CARD_LABELS).flatMap((l) => [l.label, l.note ?? ""]),
      ...TAXONOMY.flatMap((item) => [item.name, item.section]),
      "Total", "Rubber & Latex", "Other Materials", "Metal", "Paper & Wood", "Glass",
      "i.e. pallets; NOT driftwood", "Other (write-in)", "Tires", "Fragments",
    ]
      .map(letters)
      .filter((s) => s.length >= 3),
  ),
];

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j]!;
      row[j] = Math.min(up + 1, row[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length]!;
}

/** The card's own printing, read with a slip or two, or a piece of it cut at the picture's edge ("Fal", "Oti"). */
function printed(s: string): boolean {
  const t = letters(s);
  if (t.length === 0) return true;
  return PRINTED.some((p) => (t.length <= 4 && p.startsWith(t)) || distance(t, p) <= Math.max(1, Math.floor(p.length / 5)));
}

/**
 * What a volunteer wrote, from the lines Apple Vision read in a write-in row's
 * picture: the printed "Other (write-in):" taken off the front of a line, the
 * card's other printing and lines with no word in them (tally marks, the box's
 * number) dropped, the rest joined with commas. Empty when nothing was written.
 */
export function cleanWriteIn(lines: string[]): string {
  const kept: string[] = [];
  for (const raw of lines) {
    let line = raw.trim();
    if (printed(line)) continue;
    // "Other (write-in):", however it was read ("ocher (mitoin):", "other (wite-in):").
    // Up to the first colon, when what is before it reads like the label ("(write in:", "Other (wite-in):").
    const colon = line.indexOf(":");
    const head = colon >= 0 && colon <= 24 ? letters(line.slice(0, colon)) : "";
    if (head && (distance(head, "otherwritein") <= 4 || distance(head, "writein") <= 2)) line = line.slice(colon + 1).trim();
    else line = line.replace(/^\s*other\b\s*:?\s*/i, "");
    // A printed caption with marks after it ("Metal Fragments 111"): the caption goes.
    const words = line.split(/\s+/);
    for (let n = Math.min(words.length, 5); n >= 1; n--) {
      if (letters(words.slice(0, n).join(" ")).length >= 5 && printed(words.slice(0, n).join(" "))) {
        line = words.slice(n).join(" ");
        break;
      }
    }
    if (letters(line).length < 3 || printed(line) || NOTHING.test(line)) continue;
    kept.push(line.trim());
  }
  return kept.join(", ");
}

/** How many things a write-in names, each once where no number stands beside it. */
export const thingsIn = (text: string): number => writeInItems(text, null).reduce((n, item) => n + (item.count ?? 1), 0);

export interface WriteInItem {
  name: string;
  /** How many, where the card says: a number or tally marks beside the word, or the box's number when there is one thing. */
  count: number | null;
}

/**
 * The things in a write-in and how many of each: "string, sandpaper, confetti"
 * is three things; "plastic pipe |" is one plastic pipe; "tape 2" two of tape. A
 * lone thing with no count of its own takes the TOTAL box's number.
 */
export function writeInItems(text: string, boxValue: number | null): WriteInItem[] {
  const items: WriteInItem[] = [];
  for (const piece of text.split(/[,;\n+&]|\band\b/i)) {
    let rest = piece.trim(), count: number | null = null;
    // A number before or after the word ("2 tape", "tape - 2", "tape: 2").
    const after = /[\s:=x-]+(\d{1,3})\s*$/i.exec(rest), before = /^(\d{1,3})\s*x?\s+/i.exec(rest);
    // Tally marks after the word, as Vision reads them ("|", "IIII", "1//"). Only 1s
    // count as marks too: "rubber 11" on the cards is two strokes far more often than eleven.
    const marks = /\s+([|lI1!/\\]{1,9})\s*$/.exec(rest);
    if (marks) {
      count = marks[1]!.length;
      rest = rest.slice(0, marks.index);
    } else if (after) {
      count = Number(after[1]);
      rest = rest.slice(0, after.index);
    } else if (before) {
      count = Number(before[1]);
      rest = rest.slice(before[0].length);
    }
    const name = rest
      .replace(/\be\.?\s?g\.?\s*/gi, "")
      .replace(/[()[\]{}"#*:]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[-–.!/\\|]+|[-–.!/\\|]+$/g, "")
      .trim();
    if (letters(name).length < 3) continue;
    items.push({ name, count });
  }
  if (items.length === 1 && items[0]!.count === null && boxValue !== null && boxValue > 0) items[0]!.count = boxValue;
  return items;
}

const PRINTED_WORDS: string[] = [
  ...new Set(
    [...Object.values(CARD_LABELS).flatMap((l) => [l.label, l.note ?? ""]), ...TAXONOMY.map((item) => item.section), "common priority items total food beverage packaging personal care smoking fishing materials write-in"]
      .join(" ").toLowerCase().match(/[a-z]{3,}/g)!,
  ),
];

/** Words a copy is dressed up in, and strokes and squiggles copied as letters ("lll", "HH"). */
const NOT_WORDS = /^(?:markdown|table|textcircled|frac|begin|end|array|hline|cdot|text|boxed|left|right|[ilthmwnuvosz]+)$/;

/**
 * Whether the copy of an ordinary row has a word in it that the card does not
 * print there or anywhere: "entire cork" beside Fragments, "3 glass bottles"
 * beside Plastic Bottles. Asked of a row that is filled in as 0 and has writing beside its
 * box (`mayHoldWords` in engine.ts). Of 1,093 such rows on 23 cleanups it says
 * yes to four, all of them really there, and one was a 1 that nobody was shown
 * (1 January 2027). Not where the row has a number: the word then says what the
 * thing was, and the number was right.
 */
export function hasOwnWord(copy: string): boolean {
  return (copy.toLowerCase().match(/[a-z]{3,}/g) ?? []).some(
    (w) => !NOT_WORDS.test(w) && !PRINTED_WORDS.some((p) => p.startsWith(w) || p.endsWith(w) || distance(w, p) <= (w.length > 4 ? Math.floor(Math.max(w.length, p.length) / 4) : 1)),
  );
}
