import { describe, expect, it } from "vitest";
import { agreed, answer, askAgain, askLast, askRowCopy, askSecond, checksFor, empty, EMPTY_SURE, isNote, lightNote, linesDown, MOST_SHOWN, readCleanup, readNumber, settled, slashes, type ReadBox, type Reader, type Reading } from "../src/lib/reader-rules";

const ALL: Reader[] = ["more", "count", "full", "hard", "crowd", "bigrow", "soup", "clean2", "marks"];
let row = 0;
/** Every reader says `value`, `sure` of it, except those in `other`. Rows are two apart, so no box is another's neighbour. */
function box(value: number, sure: number, other: Partial<Record<Reader, Reading>> = {}, rest: Partial<ReadBox> = {}): ReadBox {
  const reads = Object.fromEntries(ALL.map((r) => [r, other[r] ?? [value, sure]])) as Record<Reader, Reading>;
  return { card: "1", row: (row += 2), reads, tally: [0, 0.9], copy: value ? String(value) : "", rowCopy: "", writeIn: false, ...rest };
}
const why = (b: ReadBox) => readCleanup([b])[0]!.why;

describe("from the readers to a number", () => {
  it("takes N/A in the box for nothing found, and asks nobody", () => {
    // As read on a card of December 2024; the other readers see strokes in it.
    const na = (copy: string, rest: Partial<ReadBox> = {}) => box(114, 0.47, { count: [0, 0.37], marks: [4, 0.5] }, { copy, ...rest });
    for (const t of ["N/A", "n/a", "N / A", "$ N/A $"]) expect(readCleanup([na(t)])[0], t).toEqual({ value: 0, why: null, sure: 1 });
    expect(why(na("114"))).not.toBe(null);
    expect(why(na("N/A 3"))).not.toBe(null);
    expect(why(na("N/A", { writeIn: true, beside: true }))).toBe("word"); // something is written in the row all the same
  });

  it("shows an empty ordinary row with words written in it, and not one that has its number", () => {
    const light = (v: number, beside: boolean) => box(v, 0.999, {}, { faint: true, beside, copy: null, rowCopy: "Fragments entire cork" });
    expect([light(0, true), light(0, false), light(2, true)].map(why)).toEqual(["word", null, null]);
  });

  it("takes the digits of what was read, four at the most", () => { expect(["12", " 7 ", "", "0.5", "12345", "a", "x²"].map(readNumber)).toEqual([12, 7, 0, 5, 1234, 0, 0]); });

  it("asks nobody else when the first two are very sure of the same number", () => {
    const b: ReadBox = { card: "1", row: 1, reads: { clean2: [14, 0.996], count: [14, 0.999] }, tally: [0, 0.9], copy: "14", rowCopy: "", writeIn: false };
    expect(settled(b)).toBe(true);
    expect(readCleanup([b])).toEqual([{ value: 14, why: null, sure: 0.9975 }]);
    expect(settled({ ...b, reads: { clean2: [14, 0.994], count: [14, 0.999] } })).toBe(false);
    expect(() => answer({ ...b, reads: { clean2: [14, 0.996], count: [4, 0.999] } })).toThrow(/has not read/); // never a guess from two
  });

  it("asks nobody about a row of the light-pencil search that the first two say is empty", () => {
    const b = (sure: number, unfound = true, value = 0): ReadBox => ({ card: "1", row: 1, reads: { clean2: [value, sure], count: [value, 0.9999] }, tally: null, copy: "", rowCopy: "", writeIn: false, unfound });
    expect(readCleanup([b(EMPTY_SURE)])).toEqual([{ value: 0, why: null, sure: 1 - (1 - EMPTY_SURE + 1 - 0.9999) / 2 }]);
    expect([b(EMPTY_SURE - 0.001), b(EMPTY_SURE, false), b(EMPTY_SURE, true, 1)].map(empty)).toEqual([false, false, false]);
  });

  it("does not ask the second reader about a light-pencil row the first is very sure is empty", () => {
    const b = (clean2: Reading, unfound = true): ReadBox => ({ card: "1", row: 1, reads: { clean2 }, tally: null, copy: null, rowCopy: "", writeIn: false, unfound, faint: true });
    expect([b([0, 0.998]), b([0, 0.997]), b([0, 0.999], false), b([3, 0.999])].map(askSecond)).toEqual([false, true, true, true]);
    expect(empty(b([0, 0.998]))).toBe(true);
    expect(settled(b([0, 0.998]))).toBe(false);
    expect(checksFor(b([0, 0.998]), true)).toEqual({ tally: false, copy: false, rowCopy: false });
    expect(readCleanup([b([0, 0.998])])).toEqual([{ value: 0, why: null, sure: 0.998 }]);
    expect(readCleanup([{ ...b([0, 0.998]), things: 2 }])[0]).toEqual({ value: 2, why: "word", sure: 0 });
  });

  it("asks the second reader however sure the first is, and counts no tallies where it agrees", () => {
    const b = (clean2: Reading, count: Reading): ReadBox => ({ ...box(0, 1), reads: { clean2, count } });
    expect([b([14, 0.9999], [14, 0.999]), b([8, 1], [8, 0.999])].map(askSecond)).toEqual([true, true]);
    expect([b([8, 1], [8, 0.999]), b([8, 0.999], [8, 0.999]), b([8, 1], [2, 0.6])].map((x) => checksFor(x, false).tally)).toEqual([false, true, true]);
  });

  it("shows a number where both readers that see the tallies are very sure of another", () => {
    // 58, of eleven fives and three, the 8 in two loops: a card of August 2024 that nobody would have been shown.
    const reads = { clean2: [50, 0.99997], count: [58, 0.9994], full: [50, 0.999], hard: [50, 0.999], crowd: [50, 0.999], soup: [50, 0.999], more: [50, 0.92], marks: [58, 0.9997], bigrow: [50, 0.999] } satisfies ReadBox["reads"];
    const ask = (r: ReadBox["reads"]) => readCleanup([{ ...box(50, 1, {}, { copy: "50" }), reads: r }])[0]!.why;
    expect(ask(reads)).toBe("readers disagree");
    expect(ask({ ...reads, marks: [50, 0.999] })).toBe(null);
    expect(ask({ ...reads, count: [58, 0.9] })).toBe(null);
  });

  it("asks a third reader, and the other six only when it does not agree", () => {
    const b = (full?: Reading): ReadBox => ({ card: "1", row: 1, reads: { clean2: [14, 0.985], count: [14, 0.999], ...(full && { full }) }, tally: [0, 0.9], copy: "14", rowCopy: "", writeIn: false });
    expect([b([14, 0.98]), b([14, 0.979]), b([11, 0.999]), b()].map(agreed)).toEqual([true, false, false, false]);
    const [out] = readCleanup([b([14, 0.98])]);
    expect([out!.value, out!.why]).toEqual([14, null]);
    for (const open of [b([14, 0.979]), b([11, 0.999]), b()]) expect(() => answer(open)).toThrow(/has not read/); // never a guess from three that do not agree
    expect(why({ ...b([14, 0.99]), copy: "14+" })).toBe("sum or note"); // the checks still count
  });

  it("leaves the last reader out only where nothing it could say changes the number or what a person sees", () => {
    let seed = 1;
    const some = <T,>(of: readonly T[]): T => of[(seed = (seed * 48271) % 2147483647) % of.length]!;
    const values = [0, 1, 2, 7, 12, 17, 212, 1217], sures = [0.01, 0.3, 0.6, 0.9, 0.97, 0.999];
    let without = 0;
    for (let n = 0; n < 3000; n++) {
      const mostly = some(values), b = box(mostly, some(sures), Object.fromEntries(ALL.filter(() => some([0, 0, 1])).map((r) => [r, [some(values), some(sures)]])), { tally: [some([0, 0, 2, 7, 12]), some(sures)], copy: some(["", "1", "12", "17", "7+", "212"]) });
      delete b.reads.bigrow;
      if (settled(b) || agreed(b)) continue; // none of the six is asked
      if (askLast(b)) { expect(() => answer(b)).toThrow(/has not read/); continue; }
      without++;
      const [ours] = readCleanup([b]);
      for (const v of [...values, 3, 57, 999]) for (const sure of [0, ...sures, 1]) {
        const [other] = readCleanup([{ ...b, reads: { ...b.reads, bigrow: [v, sure] } }]);
        expect([other!.value, other!.why]).toEqual([ours!.value, ours!.why]);
      }
    }
    expect(without).toBeGreaterThan(300);
  });

  it("copies the row only where that could change the number or whether a person looks", () => {
    let n = 1; const some = <T,>(of: readonly T[]) => of[(n = (n * 48271) % 2147483647) % of.length]!;
    const values = [0, 1, 2, 5, 12, 50, 112, 1500], sures = [0.2, 0.5, 0.9, 0.97, 0.99, 0.999]; let without = 0;
    for (let i = 0; i < 4000; i++) {
      const b = box(some(values), some(sures), Object.fromEntries(ALL.filter(() => some([0, 1])).map((r) => [r, [some(values), some(sures)]])), { tally: [some([0, 0, 2, 7, 12]), some(sures)], copy: some(["", "1", "12", "17", "7+", "212", "50+", "?"]) });
      const { bigrow, ...others } = b.reads;
      if (askRowCopy({ ...b, reads: others }, false)) continue; // `bigrow` is not in yet
      without++;
      const [ours] = readCleanup([b]);
      expect(ours!.why).not.toBeNull();
      for (const rowCopy of ["Plastic bags 50+", "Straws 12", "4 or 5"]) {
        const [other] = readCleanup([{ ...b, rowCopy }]);
        expect(other!.value).toBe(ours!.value);
        expect(other!.why).not.toBeNull();
      }
    }
    expect(without).toBeGreaterThan(300);
    expect(askRowCopy(box(1, 0.5, {}, { copy: "50+" }), true)).toBe(true); // a write-in row, for its words
    // An empty row with words beside its box ("entire cork"): the copy is how they are found.
    for (const copy of [null, "", "50+"]) for (const unfound of [true, false]) for (const sure of [0.5, 0.985, 0.999]) expect(askRowCopy(box(0, sure, {}, { copy, unfound, faint: true }), false)).toBe(true);
  });

  it("checks a box only as far as a check could change something", () => {
    const b = (clean2: Reading, count: Reading, unfound = false): ReadBox => ({ card: "1", row: 1, reads: { clean2, count }, tally: null, copy: null, rowCopy: "", writeIn: false, unfound });
    expect(checksFor(b([9, 0.999], [9, 0.999]), false)).toEqual({ tally: true, copy: true, rowCopy: false });
    expect(checksFor(b([14, 0.999], [14, 0.999]), false)).toEqual({ tally: false, copy: true, rowCopy: false });
    expect(checksFor(b([14, 0.999], [14, 0.999]), true)).toEqual({ tally: false, copy: true, rowCopy: true });
    const light = (x: Reading, y: Reading) => checksFor({ ...b(x, y), faint: true }, false);
    expect(light([14, 0.999], [14, 0.999]).copy).toBe(false);
    expect(light([14, 0.95], [14, 0.96])).toEqual({ tally: true, copy: false, rowCopy: true });
    expect(light([14, 0.94], [14, 0.96])).toEqual({ tally: true, copy: true, rowCopy: true });
    expect(light([14, 0.99], [12, 0.99])).toEqual({ tally: true, copy: true, rowCopy: true });
    expect([light([14, 0.999], [14, 0.999]), light([0, 0.9], [0, 0.9])].map((c) => c.rowCopy)).toEqual([true, false]);
    expect(checksFor(b([0, 0.999], [0, 0.999]), false)).toEqual({ tally: false, copy: false, rowCopy: false });
    expect(checksFor(b([14, 0.9], [14, 0.999]), false)).toEqual({ tally: true, copy: true, rowCopy: true });
    expect(checksFor(b([0, 0.985], [0, 0.985], true), true)).toEqual({ tally: false, copy: false, rowCopy: false });
    expect(checksFor(b([4, 0.96], [4, 0.999]), false)).toEqual({ tally: true, copy: true, rowCopy: false });
    expect(checksFor(b([50, 0.96], [50, 0.999]), false).rowCopy).toBe(true);
    // Not copied is not the same as copied and nothing found: nobody is asked about a sure 120.
    expect(why(b([120, 0.999], [120, 0.999]))).toBe(null);
    expect(why({ ...b([120, 0.99], [120, 0.99]), reads: box(120, 0.99).reads, copy: "" })).toBe("100 not in the copy");
    expect(why({ ...b([1, 0.999], [1, 0.999]), tally: [7, 0.95] })).toBe("one with tallies");
  });

  it("shows a person the words that no reader made a number of", () => {
    const b = (value: number, rest: Partial<ReadBox>): ReadBox => ({ card: "1", row: 110, reads: { clean2: [value, 0.9999], count: [value, 0.9999] }, tally: null, copy: value ? String(value) : "", rowCopy: "", writeIn: true, unfound: true, faint: true, ...rest });
    expect([b(0, {}), b(0, { beside: true }), b(0, { below: true }), b(5, { beside: true }), b(5, { below: true })].map(why)).toEqual([null, "word", "word", null, "word"]);
    expect(readCleanup([b(0, { below: true, things: 2 })])[0]).toMatchObject({ value: 2, why: "word" }); // the phone's text reader could count them
  });

  it("lets the sure readers outvote a larger number of unsure ones", () => {
    const unsure: Reading = [7, 0.2];
    expect(answer(box(2, 0.9, { more: unsure, count: unsure, full: unsure, hard: unsure, crowd: unsure }))).toBe(2);
  });

  it("never believes 1,000 or more while a reader says less", () => {
    expect(answer(box(1120, 0.9, { soup: [120, 0.3], marks: [120, 0.5] }))).toBe(120);
    expect(answer(box(1120, 0.9))).toBe(1120);
  });

  it("drops a front digit, or a number, that the crossed-out reader is sure is not there", () => {
    expect(answer(box(112, 0.9, { marks: [12, 0.96] }))).toBe(12);
    expect(answer(box(112, 0.9, { marks: [12, 0.94] }))).toBe(112);
    expect(answer(box(5, 0.9, { marks: [0, 0.97] }))).toBe(0);
    expect(answer(box(12, 0.9, { marks: [112, 0.97] }))).toBe(12);
  });

  it("takes the count of the tallies when three readers say it too", () => {
    const three = { more: [10, 0.4], full: [10, 0.4], soup: [10, 0.4] } as const, two = { more: [10, 0.4], full: [10, 0.4] } as const;
    expect(answer(box(16, 0.9, three, { tally: [10, 0.9] }))).toBe(10);
    expect(answer(box(16, 0.9, two, { tally: [10, 0.9] }))).toBe(16);
  });

  it("finds the slashes side by side, never taking a real 1 on the front for the slashes on the back", () => {
    const side = (name: string, leans: (number | null)[]) => leans.map((lean, row) => ({ side: name, row, lean }));
    expect([...slashes([...side("1 front", [40, 30, 25, 3, 2, 1]), ...side("1 back", [0, 0])])]).toEqual(["1 front:0", "1 front:1", "1 front:2"]);
    expect([...slashes([...side("1 front", [86, 1, 2, 0]), ...side("1 back", [40, 40, 40, 40, 40, 40, 2, 1, 0])])].every((k) => k.startsWith("1 back"))).toBe(true);
    expect(slashes(side("1 front", [40, 40, 24.9, null, null])).size).toBe(0); // three are needed
    expect(slashes(side("1 front", [40, 40, 40, 0, 0, 0, 0, 0])).size).toBe(0); // and 40% of the lone strokes
  });
  it("takes a line down the column for nothing, but keeps a 1 with a tally beside it and a lone long 1", () => {
    const one = (side: string, row: number, through = true, tally: Reading | null = [0, 0.9]) => ({ side, row, through, tally });
    expect([...linesDown([one("1 back", 86), one("1 back", 87, true, null), one("1 back", 88, true, [1, 0.95]), one("1 back", 89, false), one("1 back", 90, true, [5, 0.35])])]).toEqual(["1 back:86", "1 back:87", "1 back:90"]);
    expect(linesDown([one("1 back", 86), one("1 back", 87), one("1 front", 20)]).size).toBe(0);
  });
  it("takes the first two readers' word where the box holds no plain ink number, and shows it when they disagree", () => {
    const b = (clean2: Reading, count: Reading): ReadBox => ({ card: "1", row: 1, reads: { clean2, count }, tally: null, copy: "5", rowCopy: "", writeIn: false, faint: true });
    expect([b([5, 0.9], [5, 0.9]), b([5, 0.6], [0, 0.9])].map(answer)).toEqual([5, 5]);
    expect([b([5, 0.999], [5, 0.996]), b([5, 0.9], [5, 0.9]), b([5, 0.6], [0, 0.9])].map(why)).toEqual([null, "tally or mark", "readers disagree"]);
    const all = Array.from({ length: MOST_SHOWN + 5 }, (_, i) => ({ ...b([5, 0.95 - i / 1000], [5, 0.9]), row: i }));
    expect(readCleanup(all).map((a, i) => (a.why ? i : -1)).filter((i) => i >= 0)).toEqual(Array.from({ length: MOST_SHOWN }, (_, i) => i + 5)); // the doubtful ones first
  });
  it("reads a slash in a card full of slashes as nothing", () => { expect(answer(box(1, 0.99, {}, { slash: true }))).toBe(0); });
});

describe("what a person looks at", () => {
  it("knows sums and notes, however the copy spells them", () => {
    for (const t of ["50+12", "0.5", "50+", "50 t", "+50", "1/2", "~30", "20?", "a lot", "$ \\frac{1}{2} $", "SOT", "20x", "=40", "4 or 5", "3d02", "20/17", "$ e^{+} $", "∞", "$ \\infty $"]) expect(why(box(5, 0.99, {}, { copy: t })), t).toBe("sum or note");
    for (const t of ["12 toys", "$ 7 $", "27", "/", "+", "||||", "1111 11", "SO", "11x", "1/1", "socks 2"]) expect(isNote(t), t).toBe(false);
    expect(why(box(5, 0.9999, {}, { rowCopy: "Straws 12+28" }))).toBe("sum or note");
  });

  it("finds notes and sums in the handwriting of a row in light pencil", () => {
    for (const t of ["10+", "8t", "Too many", "too much", "x20", "20?", "10'11'18", "36 60", "1+10 20"]) expect(lightNote(t), t).toBe(true);
    for (const t of ["", "---", "?", "1 ?", "14+1 6", "1 000=2 5611 2", "11.11", "12.4.14", "111 11", "7.10", "20 20", "18 3", "cork", "$ \\textcircled{1} $"]) expect(lightNote(t), t).toBe(false); // mostly tallies
    const light = (rowCopy: string, rest: Partial<ReadBox> = {}) => why(box(10, 0.9999, {}, { rowCopy, faint: true, copy: null, ...rest }));
    expect([light("Too many"), light("10"), light("10, 11, 18"), light("Too many", { faint: false }), light("Too many", { writeIn: true })]).toEqual(["sum or note", null, "sum or note", null, null]);
    expect(light("14+1 6")).toBe(null); // five crossed strokes and one
    expect(why(box(0, 0.9999, {}, { rowCopy: "too many", faint: true, copy: null }))).toBe(null); // no number: `hasOwnWord`
  });

  it("shows signs that do not fit the number, even when every reader is nearly sure", () => {
    expect(why(box(10, 0.99, {}, { copy: "210" }))).toBe("a digit in front");
    expect(why(box(10, 0.99, {}, { copy: "110" }))).toBe(null);
    expect(why(box(1, 0.9999, {}, { tally: [7, 0.95] }))).toBe("one with tallies");
    expect(why(box(4, 0.9999, {}, { tally: [12, 0.995] }))).toBe("tallies do not fit");
    expect(why(box(4, 0.9999, {}, { tally: [9, 0.995] }))).toBe(null); // the counter says five too many on lone numbers
    expect(why(box(120, 0.99, {}, { copy: "" }))).toBe("100 not in the copy");
    expect(why(box(112, 0.99, {}, { copy: "12" }))).toBe("copy is shorter");
    expect(why(box(5, 0.99, {}, { copy: "5 socks" }))).toBe("word");
    expect(why(box(5, 0.99, {}, { copy: "5 socks", writeIn: true }))).toBe(null);
  });

  it("shows a plus sign however sure the readers are, and nothing else that the copy says of a settled box", () => {
    const sure = (value: number, copy: string) => why(box(value, 0.999, {}, { copy }));
    expect([sure(10, "10+"), sure(16, "16+8"), sure(10, "10+11"), sure(50, "$ 50^{+} $")]).toEqual(Array(4).fill("sum or note"));
    expect([sure(33, "+111 33"), sure(29, "+11111 29"), sure(25, "2.5"), sure(3, "3 III"), sure(120, ""), sure(1, "V")]).toEqual(Array(6).fill(null)); // "+111": crossed tallies
  });

  it("shows tallies and marks only when the readers are not sure, and plain numbers only when they strongly disagree", () => {
    expect(why(box(7, 0.97, {}, { copy: "|||| ||" }))).toBe("tally or mark");
    expect(why(box(7, 0.9999, {}, { copy: "|||| ||" }))).toBe(null);
    expect(why(box(6, 0.97, {}, { copy: "6." }))).toBe("tally or mark");
    expect(why(box(6, 0.97))).toBe(null);
    expect(why(box(6, 0.97, { full: [8, 0.9], hard: [8, 0.9] }))).toBe("readers disagree");
    expect(why(box(10, 0.999, { count: [210, 0.985] }, { copy: "110" }))).toBe("readers disagree"); // "~10"
    expect(why(box(10, 0.999, { count: [210, 0.6] }, { copy: "110" }))).toBe(null);
    expect(why(box(10, 0.999, { count: [110, 0.985] }, { copy: "110" }))).toBe(null);
  });

  it("has light pencil looked at once more, except where there is surely nothing", () => {
    const b = (clean2: Reading, rest: Partial<ReadBox> = {}): ReadBox => ({ ...box(0, 0.9), reads: { clean2, count: clean2 }, faint: true, ...rest });
    expect([b([0, 0.997]), b([0, 0.998]), b([3, 0.999])].map(askAgain)).toEqual([true, false, true]);
    expect([b([3, 0.9], { faint: false }), b([1, 0.9], { slash: true })].map(askAgain)).toEqual([false, false]);
  });

  it("asks a person where that second look does not believe the number, and not where it settles a disagreement", () => {
    const b = (clean2: Reading, count: Reading, again?: Reading, rest: Partial<ReadBox> = {}): ReadBox =>
      ({ ...box(0, 0.9), copy: "", reads: { clean2, count, ...(again ? { again } : {}) }, faint: true, ...rest });
    expect(readCleanup([b([0, 0.99], [0, 0.99], [1, 0.9])])[0]).toMatchObject({ value: 0, why: "readers disagree" }); // the number stays
    expect(why(b([4, 0.999], [4, 0.999], [4, 0.4]))).toBe("readers disagree");
    expect(why(b([0, 0.99], [0, 0.99], [0, 0.9]))).toBe(null);
    expect(why(b([4, 0.9], [5, 0.9]))).toBe("readers disagree"); // not asked: as before
    expect([0.98, 0.99].map((sure) => why(b([4, 0.9], [5, 0.9], [4, sure])))).toEqual(["readers disagree", null]);
    expect(why(b([4, 0.9], [5, 0.9], [5, 0.999]))).toBe("readers disagree");
    expect(why(b([1, 0.999], [1, 0.999], [2, 0.99], { slash: true }))).toBe(null); // "/" in every empty row: nothing there
    expect(why(b([4, 0.9], [5, 0.9], [4, 0.999], { copy: "3+1" }))).toBe("sum or note"); // a sum is always shown
  });

  it("shows a number that is the next row's own, however sure the readers are", () => {
    expect([true, false].map((nextDoor) => why(box(17, 0.999, {}, { nextDoor })))).toEqual(["readers disagree", null]);
  });

  it("shows a box that the scan cuts through, and not a light one that is surely empty", () => {
    expect([17, 0].map((v) => why(box(v, 0.999, {}, { cutOff: true })))).toEqual(["readers disagree", "readers disagree"]);
    expect(why(box(0, 0.999, {}, { cutOff: true, faint: true }))).toBe(null);
  });

  it("never lets the limit cut an infinity sign, which is read as 0", () => {
    const many = Array.from({ length: MOST_SHOWN + 10 }, () => box(7, 0.9, {}, { copy: "|||| ||" })), sign = box(0, 0.9999, { count: [0, 0.79] }, { copy: "∞" });
    expect(readCleanup([...many, sign]).at(-1)).toMatchObject({ value: 0, why: "sum or note" });
  });

  it("sees one number written over two rows", () => {
    const a = box(40, 0.97), b = { ...box(40, 0.97), row: a.row + 1 };
    expect(readCleanup([a, b]).map((x) => x.why)).toEqual(["tally or mark", "tally or mark"]);
    expect(readCleanup([a, { ...b, card: "2" }]).map((x) => x.why)).toEqual([null, null]);
  });

  it("leaves out tallies and marks the readers are nearly sure of, even with room left", () => {
    const faint = (sure: number): ReadBox => ({ ...box(5, sure), faint: true });
    expect([faint(0.985), faint(0.975)].map(why)).toEqual([null, "tally or mark"]);
    expect([box(7, 0.985, {}, { copy: "|||| ||" }), box(7, 0.975, {}, { copy: "|||| ||" })].map(why)).toEqual([null, "tally or mark"]);
    expect(why(box(7, 0.999, {}, { copy: "3+4" }))).toBe("sum or note"); // a sum is always shown
  });

  it(`stops at ${MOST_SHOWN} a cleanup, the most doubtful first, with notes counted in and strong disagreements on top`, () => {
    const marks = Array.from({ length: 60 }, (_, i) => box(7, 0.9 + i / 1000, {}, { copy: "|||| ||" })), notes = Array.from({ length: 5 }, () => box(5, 0.9999, {}, { copy: "50+" }));
    const split = box(6, 0.97, { full: [8, 0.9], hard: [8, 0.9] }), out = readCleanup([...marks, ...notes, split]);
    expect(out.map((x) => x.why === "tally or mark")).toEqual([...marks.map((_, i) => i < MOST_SHOWN - 5), ...notes.map(() => false), false]);
    expect(out.at(-1)!.why).toBe("readers disagree");
  });

  it("shows a write-in row that names several things, or names one without a number, within the limit", () => {
    const b = (v: number, more: Partial<ReadBox>): ReadBox => ({ card: "1", row: 110, reads: { clean2: [v, 0.999], count: [v, 0.999] }, tally: null, copy: "", rowCopy: "", writeIn: true, faint: true, ...more });
    expect(readCleanup([b(1, { things: 101, named: 2 })])[0]).toMatchObject({ value: 1, why: "sum or note" });
    expect(readCleanup([b(1, { things: 101, named: 2, faint: false })])[0]).toMatchObject({ value: 1, why: null }); // an ink number in the box is the total
    expect(readCleanup([b(1, { things: 1, named: 1 })])[0]).toMatchObject({ value: 1, why: null });
    expect(readCleanup([b(0, { things: 2, named: 2 })])[0]).toMatchObject({ value: 2, why: "word" });
    expect(readCleanup([b(0, {})])[0]).toMatchObject({ value: 0, why: null });
    const light = (v: number, sure: number) => readCleanup([b(v, { reads: { clean2: [v, sure], count: [v, sure] } })])[0]!.why;
    expect([light(0, 0.85), light(0, 0.75), light(2, 0.85)]).toEqual([null, "tally or mark", "tally or mark"]); // light marks that are fairly surely nothing
    const words = Array.from({ length: MOST_SHOWN }, () => b(0, { things: 1, named: 1 })), tally = { ...b(5, {}), copy: "5", reads: { clean2: [5, 0.9], count: [5, 0.9] } } as ReadBox;
    expect(readCleanup([tally])[0]!.why).toBe("tally or mark");
    expect(readCleanup([...words, tally]).at(-1)!.why).toBe(null);
  });

  // The phone copies such a box with fewer squares of its paper shown (`HandReaders.plus`), which is only right while this holds.
  it("looks in the copy of a box the first two settled for nothing but a plus sign and N/A", () => {
    for (const value of [1, 4, 10, 12, 60, 117]) for (const rest of [{}, { writeIn: true, things: 2, named: 1 }, { unfound: true }, { tally: [3, 0.99] as Reading }]) {
      const say = (copy: string) => readCleanup([box(value, 0.999, {}, { ...rest, copy })])[0]!;
      for (const copy of ["", "?", "7.", "1111 4", "|||| ||", "50 bags", "2\n3", "71 21"]) expect(say(copy), `${value}: ${copy}`).toEqual(say(String(value)));
      expect(say("10+").why).toBe("sum or note");
      if (!("writeIn" in rest)) expect(say("N/A").value).toBe(0); // in a write-in row the things named are counted all the same
    }
  });
});
