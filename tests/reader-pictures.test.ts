import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { boxAndBigRow, boxAndRow, boxAndTallies, copyPicture, cutRow, handwriting, numberNextDoor, pyRound, resizeBicubic, rowWithoutNumber, strokeThrough, writtenBelow, writtenBeside } from "../src/lib/reader-pictures";

// A made-up page with a ring in the box, its printed lines, tally strokes and slanted scratches: no real card is needed here.
// The expected values are the bytes Python and Pillow make of the same page with the code the readers were scored with.
const W = 1700, H = 2200, page = { width: W, height: H, data: new Uint8Array(W * H) };
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let v = 225 + ((x * 31 + y * 17 + ((x * y) % 13)) % 23);
  if ((x - 790) ** 2 + (y - 783) ** 2 < 400) v = 40;
  if (y >= 754 && y < 812 && ((x >= 752 && x < 756) || (x >= 852 && x < 856))) v = 30;
  if ((x + y) % 97 < 3) v = 60;
  if (y >= 760 && y < 800 && x % 40 < 4 && x > 260 && x < 560) v = 20;
  page.data[y * W + x] = v;
}
const row = { column: "left", total: { x: 754, y: 754, width: 100, height: 58 }, tally: { x: 218, y: 754, width: 530, height: 58 } };
const foot = { column: "left", total: { x: 735, y: 2140, width: 117, height: 42 }, tally: { x: 223, y: 2140, width: 506, height: 42 } };
const EXPECTED = {
  row: ["ca225b946c60bcef50fc7ae3748a97f0", "2fa447eb66fc2a5b21c5574f700eeb3a", "9d1682a488a1654eed92ea089cd97433", "592005f1a8e03c31a599ea6518a5cd04", "11d2bec8439a9dbb6c130d443a279660", "9bd56c6c6fbdbf8086a9a0a8676c0112"],
  foot: ["bbf8d926dc5d14c9430778a13c0f2347", "75a37fbb851422939d97c65824f7206f", "7e54b0f8d07e973b507e8c2e3179ff82", "c7bba9a72018063770fc50afd1f027d6", "2cc76a2052062dc5aed600371e869c64", "b277691011900c6e3fd74511b14c51c7"],
};

describe("the readers' pictures", () => {
  for (const [name, cell] of [["row", row], ["foot", foot]] as const) {
    it(`are the bytes the readers were scored on (${name === "row" ? "a row in the page" : "the last row, past the page's foot"})`, () => {
      const c = cutRow(page, cell, 0);
      const made = [boxAndTallies(c), boxAndRow(c), boxAndBigRow(c), rowWithoutNumber(c), copyPicture(c, false), copyPicture(c, true)];
      expect(made.map((g) => createHash("md5").update(g.data).digest("hex"))).toEqual(EXPECTED[name]);
    });
  }
  it("makes faint pencil beside the label as dark as ink, and leaves the label and the paper's grain out", () => {
    const data = new Uint8Array(W * H);
    for (let i = 0; i < data.length; i++) data[i] = 232 + (i % 7);
    for (let y = 765; y < 800; y++) { data.fill(20, y * W + 40, y * W + 180); data.fill(205, y * W + 400, y * W + 404); } // the label, a faint stroke
    const g = handwriting(cutRow({ width: W, height: H, data }, row, 0)), middle = Array.from(g.data.subarray(140 * g.width, 141 * g.width));
    expect([g.width, g.height]).toEqual([728, 280]);
    const dark = middle.flatMap((v, x) => (v < 120 ? [x] : []));
    expect(dark.length).toBeGreaterThan(1);
    expect(dark.at(-1)! - dark[0]!).toBeLessThan(8); // the stroke alone
    expect(middle.filter((v) => v === 255).length).toBeGreaterThan(700);
  });
  it("tells a line down the column from a long 1", () => {
    const drawn = (from: number, to: number) => {
      const data = new Uint8Array(W * H).fill(235);
      for (let x = 700; x < 860; x++) for (const y of [753, 812]) data[y * W + x] = 120; // the box's printed lines
      for (let y = from; y < to; y++) for (let x = 0; x < 3; x++) data[y * W + 800 + Math.round((y - 754) / 12) + x] = 150;
      return strokeThrough(cutRow({ width: W, height: H, data }, row, 0));
    };
    expect([drawn(600, 1000), drawn(745, 825), drawn(700, 800), drawn(0, 0)]).toEqual([true, false, false, false]);
  });
  it("tells the number of the row next door, over the printed line, from the box's own", () => {
    const drawn = (from: number, to: number, side: 1 | -1, tallies = 0, counted?: number) => {
      const data = new Uint8Array(W * H).fill(235);
      for (let x = 700; x < 860; x++) for (const y of [753, 812]) data[y * W + x] = 120; // the box's printed lines
      for (let y = from; y < to; y++) data.fill(150, y * W + 780, y * W + 784);
      for (let t = 0; t < tallies; t++) for (let y = 765; y < 800; y++) data.fill(150, y * W + 400 + 15 * t, y * W + 403 + 15 * t);
      return numberNextDoor(cutRow({ width: W, height: H, data }, row, 0), side, counted);
    };
    expect([drawn(795, 850, 1), drawn(795, 850, -1), drawn(718, 768, -1)]).toEqual([true, false, true]);
    expect([drawn(765, 800, 1), drawn(765, 825, 1), drawn(0, 0, 1)]).toEqual([false, false, false]); // its own, its own a little low, nothing
    expect([drawn(795, 850, 1, 4), drawn(795, 850, 1, 4, 4), drawn(795, 850, 1, 4, 0)]).toEqual([false, false, true]); // its own tallies, or a scribble
  });
  it("sees writing beside the last row's box and under it, and neither a speck nor a smudge", () => {
    const drawn = (x0: number, x1: number, y0: number, y1: number, grey = 200) => {
      const data = new Uint8Array(W * H).fill(235);
      for (let x = x0; x < x1; x += 12) for (let y = y0; y < y1; y++) data.fill(grey, y * W + x, y * W + x + 3); // light pencil strokes
      const c = cutRow({ width: W, height: H, data }, { ...foot, total: { ...foot.total, y: 2100 }, tally: { ...foot.tally, y: 2100 } }, 0);
      return [writtenBeside(c), writtenBelow(c)];
    };
    expect(drawn(300, 540, 2106, 2134)).toEqual([true, false]);
    expect(drawn(300, 540, 2155, 2175)).toEqual([false, true]);
    expect([drawn(300, 310, 2115, 2119), drawn(300, 310, 2160, 2166), drawn(0, 0, 0, 0)]).toEqual([[false, false], [false, false], [false, false]]);
  });
  it("rounds halves to even, as Python does", () => {
    expect([0.5, 1.5, 2.5, 3.5, 2.4, 2.6].map(pyRound)).toEqual([0, 2, 2, 4, 2, 3]);
  });
  it("leaves a picture of the right size alone", () => {
    const img = { width: 2, height: 2, data: new Uint8Array([0, 50, 100, 255]) };
    expect([...resizeBicubic(img, 2, 2).data]).toEqual([0, 50, 100, 255]);
  });
});
