import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CellMap } from "../src/lib/cells";
import { decodeModel, OVERSEGMENTED_CONFIDENCE } from "../src/lib/digits";
import { WRITE_IN_ROWS } from "../src/lib/writeins";
import { cellsForSide, markCutOff, viewRect } from "../src/lib/extract";
import type { GrayImage } from "../src/lib/image";
import { cutRow, rightColumnStart } from "../src/lib/reader-pictures";
import { isAutoAccepted, prefillFor } from "../src/lib/prefill";

const map: CellMap = JSON.parse(
  readFileSync(fileURLToPath(new URL("../assets/reference/cells.front.json", import.meta.url)), "utf8"),
);

/** A blank page the size of the reference, with one drawn-on cell. */
function pageWithMarkIn(row: number): { page: GrayImage; cell: CellMap["cells"][number] } {
  const { width, height } = map.referenceSize;
  const data = new Uint8Array(width * height).fill(248);
  const cell = map.cells.find((c) => c.row === row)!;

  // A stroke down the middle of the TOTAL box: unmistakably handwriting, and
  // somewhere a rebasing mistake would show up as blank paper.
  const x = Math.round(cell.total.x + cell.total.width / 2);
  for (let y = Math.round(cell.total.y + 6); y < cell.total.y + cell.total.height - 6; y++) {
    for (let dx = -1; dx <= 1; dx++) data[y * width + x + dx] = 40;
  }
  return { page: { width, height, data }, cell };
}

describe("cells carry their own crop, not the page", () => {
  const row = map.cells[20]!.row;
  const { page } = pageWithMarkIn(row);
  const found = cellsForSide(page, 7, map, "front");

  it("finds the cell that was written in, and only that one", () => {
    expect(found.map((c) => c.row)).toEqual([row]);
  });

  it("keeps the whole row for the new readers only when asked, the same as cut from the page", () => {
    expect(found[0]!.rowCut).toBeUndefined();
    const [kept] = cellsForSide(page, 7, map, "front", null, true);
    const cell = map.cells.find((c) => c.row === row)!;
    expect(kept!.rowCut).toEqual(cutRow(page, cell, rightColumnStart(map.cells)));
    const { rowCut, ...rest } = kept!;
    expect(rest).toEqual(found[0]); // nothing else about the box changes
  });

  it("hands a box written in light pencil, and the write-in rows, to the new readers and to nobody else", () => {
    const light = { ...page, data: page.data.slice() }, cell = map.cells.find((c) => c.row !== row && c.column === "left" && !WRITE_IN_ROWS.has(c.row))!;
    const x = Math.round(cell.total.x + cell.total.width / 2), y0 = Math.round(cell.total.y + cell.total.height / 4), paper = page.data[y0 * page.width + x]!;
    const stroke = (grey: number, tall: number) => { for (let y = y0; y < y0 + tall; y++) for (let dx = 0; dx < 3; dx++) light.data[y * page.width + x + dx] = grey; };
    const handed = () => cellsForSide(light, 7, map, "front", null, true).filter((c) => c.unfound).map((c) => c.row);
    const writeIns = map.cells.map((c) => c.row).filter((r) => WRITE_IN_ROWS.has(r));
    expect(handed()).toEqual(writeIns);
    stroke(paper - 20, 3); // a speck
    expect(handed()).toEqual(writeIns);
    stroke(paper - 20, Math.round(cell.total.height / 2)); // a 1
    expect(handed().sort()).toEqual([...writeIns, cell.row].sort());
    expect(cellsForSide(light, 7, map, "front").map((c) => c.row)).toEqual([row]);
    const found = cellsForSide(light, 7, map, "front", null, true).find((c) => c.row === cell.row)!;
    expect(found.hasValue).toBe(false);
    expect(found.rowCut).toEqual(cutRow(light, cell, rightColumnStart(map.cells)));
  });

  it("finds a tally against the printed name, and not the name itself", () => {
    const cell = map.cells.find((c) => c.row !== row && c.column === "left" && !WRITE_IN_ROWS.has(c.row))!, blank = { ...page, data: new Uint8Array(page.data.length).fill(248) };
    const down = (g: GrayImage, x: number, y0: number, y1: number, grey: number) => { for (let y = y0; y < y1; y++) for (let dx = 0; dx < 3; dx++) g.data[y * g.width + x + dx] = grey; };
    const end = Math.round(cell.tally.x), top = Math.round(cell.total.y + cell.total.height * 0.3), foot = Math.round(cell.total.y + cell.total.height * 0.7);
    for (const x of [end - 60, end - 48, end - 36, end - 24]) down(blank, x, top, foot, 30); // the name
    const scan = { ...blank, data: page.data.slice() };
    for (const x of [end - 60, end - 48, end - 36, end - 24]) down(scan, x + 3, top + 2, foot + 2, 60); // a little off, as scans are
    const handed = () => cellsForSide(scan, 7, map, "front", null, true, blank).some((c) => c.row === cell.row);
    expect(handed()).toBe(false);
    down(scan, end - 12, top - 3, foot + 3, 215);
    expect(handed()).toBe(true);
    expect(cellsForSide(scan, 7, map, "front", null, true).some((c) => c.row === cell.row)).toBe(false); // without the blank card nobody looks there
  });

  it("finds a 1 drawn right on the box's own line, and not the line itself", () => {
    const cell = map.cells.find((c) => c.row !== row && c.column === "left" && !WRITE_IN_ROWS.has(c.row))!, scan = { ...page, data: page.data.slice() };
    const x = Math.round(cell.total.x), { y, height } = cell.total;
    const down = (y0: number, y1: number, grey: number) => { for (let v = Math.round(y0); v < y1; v++) for (let dx = -1; dx < 3; dx++) scan.data[v * scan.width + x + dx] = grey; };
    const handed = () => cellsForSide(scan, 7, map, "front", null, true).some((c) => c.row === cell.row);
    down(y - height, y + 2 * height, 205); // the printed line, on through the rows above and below
    expect(handed()).toBe(false);
    down(y + height * 0.2, y + height * 0.8, 130);
    expect(handed()).toBe(true);
  });

  it("keeps a crop far smaller than the page", () => {
    const kept = found[0]!.image;
    expect(kept.width).toBeLessThan(page.width);
    expect(kept.height).toBeLessThan(page.height);
    // The whole point of the exercise: a page is megabytes, a row is kilobytes.
    expect(kept.width * kept.height).toBeLessThan(page.width * page.height * 0.02);
  });

  it("rebases the rectangles onto that crop, so the picture is the right one", () => {
    // The check that matters. If `rect` still held page coordinates the UI
    // would draw whatever happened to sit at that offset inside the crop --
    // a picture of the wrong part of the card beside the box someone types
    // into, which is the failure this tool exists to prevent.
    const { image, rect } = found[0]!;
    const midX = Math.round(rect.x + rect.width / 2);
    let darkest = 255;
    for (let y = Math.round(rect.y); y < rect.y + rect.height; y++) {
      for (let dx = -2; dx <= 2; dx++) {
        darkest = Math.min(darkest, image.data[y * image.width + midX + dx]!);
      }
    }
    expect(darkest).toBeLessThan(100);
  });

  it("keeps every rectangle inside the crop", () => {
    const { image, rect, tallyRect, contextRect } = found[0]!;
    for (const [name, r] of Object.entries({ rect, tallyRect, contextRect })) {
      expect(r.x, `${name}.x`).toBeGreaterThanOrEqual(0);
      expect(r.y, `${name}.y`).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width, `${name} right edge`).toBeLessThanOrEqual(image.width);
      expect(r.y + r.height, `${name} bottom edge`).toBeLessThanOrEqual(image.height);
    }
  });

  it("leaves room around the number rather than cropping flush to it", () => {
    const { image, rect } = found[0]!;
    expect(rect.x).toBeGreaterThan(0);
    expect(rect.y).toBeGreaterThan(0);
    expect(rect.y + rect.height).toBeLessThan(image.height);
  });

  it("offers nothing at all from a blank page", () => {
    const { width, height } = map.referenceSize;
    const blank: GrayImage = { width, height, data: new Uint8Array(width * height).fill(248) };
    expect(cellsForSide(blank, 1, map, "front")).toEqual([]);
  });
});

describe("viewRect", () => {
  /** A cell as the crop path produces one: a box inside a slightly bigger crop. */
  const cell = (rect: { x: number; y: number; width: number; height: number }, w: number, h: number) => ({
    rect,
    image: { width: w, height: h, data: new Uint8Array(w * h) },
  });

  it("gives the number room the printed box does not", () => {
    // The defect this exists for: cropping to the box cut the foot off most
    // handwritten numbers, because a hand does not stop at the rule.
    const c = cell({ x: 60, y: 40, width: 100, height: 58 }, 400, 160);
    const v = viewRect(c);

    expect(v.y).toBeLessThan(c.rect.y);
    expect(v.y + v.height).toBeGreaterThan(c.rect.y + c.rect.height);
    expect(v.x).toBeLessThan(c.rect.x);
    expect(v.x + v.width).toBeGreaterThan(c.rect.x + c.rect.width);
  });

  it("never asks for paper the crop does not have", () => {
    // The margin comes out of what `cropRegion` already kept. A box flush to
    // the edge of its crop has to stay inside it, or cropToCanvas silently
    // clamps and the picture is off-centre instead of merely tight.
    const c = cell({ x: 0, y: 0, width: 100, height: 58 }, 100, 58);
    const v = viewRect(c);

    expect(v.x).toBe(0);
    expect(v.y).toBe(0);
    expect(v.x + v.width).toBeLessThanOrEqual(100);
    expect(v.y + v.height).toBeLessThanOrEqual(58);
  });

  it("keeps the whole box, whatever the clamping", () => {
    for (const r of [
      { x: 0, y: 0, width: 100, height: 58 },
      { x: 300, y: 100, width: 100, height: 58 },
      { x: 10, y: 5, width: 40, height: 20 },
    ]) {
      const v = viewRect(cell(r, 400, 160));
      expect(v.x).toBeLessThanOrEqual(r.x);
      expect(v.y).toBeLessThanOrEqual(r.y);
      expect(v.x + v.width).toBeGreaterThanOrEqual(Math.min(400, r.x + r.width));
      expect(v.y + v.height).toBeGreaterThanOrEqual(Math.min(160, r.y + r.height));
    }
  });

  it("widens a tally-only row instead of hugging its box", () => {
    const c = cell({ x: 60, y: 40, width: 100, height: 58 }, 400, 160);
    expect(viewRect(c, true).width).toBeGreaterThan(viewRect(c, false).width);
  });
});

describe("tally marks drawn in the TOTAL box", () => {
  // A stand-in reader that calls every digit a 1, which is what the real one
  // does with an upright stroke.
  const b64 = (values: number[]) => {
    let out = "";
    for (const b of new Uint8Array(new Float32Array(values).buffer)) out += String.fromCharCode(b);
    return btoa(out);
  };
  const readsOnes = decodeModel({
    kind: "cnn-28x28",
    temperature: 1,
    layers: [
      { type: "flatten" },
      { type: "dense", in: 784, out: 10, w: b64(new Array(7840).fill(0)), b: b64([0, 20, 0, 0, 0, 0, 0, 0, 0, 0]) },
    ],
  });

  const row = map.cells[20]!.row;
  const cell = map.cells.find((c) => c.row === row)!;

  /** Three uprights in the TOTAL box, and optionally a tally in the strip too. */
  function page(stripMarks: boolean): GrayImage {
    const { width, height } = map.referenceSize;
    const data = new Uint8Array(width * height).fill(248);
    const draw = (x: number, top: number, bottom: number) => {
      for (let y = Math.round(top); y < bottom; y++) {
        for (let dx = -1; dx <= 1; dx++) data[y * width + Math.round(x) + dx] = 60;
      }
    };
    const { total, tally } = cell;
    for (const dx of [30, 45, 60]) draw(total.x + dx, total.y + 8, total.y + total.height - 8);
    if (stripMarks) for (let i = 0; i < 4; i++) draw(tally.x + 200 + i * 14, tally.y + 19, tally.y + 39);
    return { width, height, data };
  }

  it("counts them, where the digit reader saw 111", () => {
    const [found] = cellsForSide(page(false), 1, map, "front", readsOnes).filter((c) => c.row === row);
    expect(found!.tallyCount).toBe(3);
    expect(found!.digitValue).toBeNull();

    const reading = prefillFor(found!);
    expect(reading.value).toBe(3);
    expect(reading.source).toBe("tally");
    expect(isAutoAccepted(reading)).toBe(false);
  });

  it("leaves the box to the digit reader when the strip beside it holds marks too", () => {
    // There the box is as often a tally run on from the strip, or a number, as
    // a tally of its own; counted anyway, 7 of 20 were wrong or unsettled.
    const [found] = cellsForSide(page(true), 1, map, "front", readsOnes).filter((c) => c.row === row);
    expect(found!.tallyCount).toBeNull();
    // Not 111, though: the strip's 4 is checked against it, and a reading five
    // times the count beside it gives way to the count, shown (`TWO_READERS`).
    expect(found!.digitValue).toBe(4);
    expect(found!.digitConfidence).toBeLessThan(0.2);
  });
});

describe("a 1 made of printing or a pen line, not a digit", () => {
  // The same stand-in reader: every piece is a confident 1.
  const b64 = (values: number[]) => {
    let out = "";
    for (const b of new Uint8Array(new Float32Array(values).buffer)) out += String.fromCharCode(b);
    return btoa(out);
  };
  const readsOnes = decodeModel({
    kind: "cnn-28x28",
    temperature: 1,
    layers: [
      { type: "flatten" },
      { type: "dense", in: 784, out: 10, w: b64(new Array(7840).fill(0)), b: b64([0, 20, 0, 0, 0, 0, 0, 0, 0, 0]) },
    ],
  });

  const row = map.cells[20]!.row;
  const { total } = map.cells.find((c) => c.row === row)!;

  /**
   * One upright in the TOTAL box, `half` pixels either side of x, from `top` to
   * `bottom`, between the card's printed rules. Without the rules a lone stroke
   * is too little of the crop to set an ink threshold by, and is read as light
   * pencil.
   */
  function page(half: number, top: number, bottom: number): GrayImage {
    const { width, height } = map.referenceSize;
    const data = new Uint8Array(width * height).fill(248);
    for (const ry of [total.y, total.y + total.height]) {
      for (let y = Math.round(ry) - 1; y <= Math.round(ry); y++) {
        for (let x = Math.round(total.x - total.width); x < total.x + total.width * 1.5; x++) data[y * width + x] = 150;
      }
    }
    const x = Math.round(total.x + total.width / 2);
    for (let y = Math.round(top); y < bottom; y++) {
      for (let dx = -half; dx <= half; dx++) data[y * width + x + dx] = 60;
    }
    return { width, height, data };
  }
  const read = (img: GrayImage) => {
    const [found] = cellsForSide(img, 1, map, "front", readsOnes).filter((c) => c.row === row);
    return prefillFor(found!);
  };

  it("takes a 1 written in the box as read", () => {
    const reading = read(page(1, total.y + 8, total.y + total.height - 8));
    expect(reading.value).toBe(1);
    expect(isAutoAccepted(reading)).toBe(true);
  });

  it("leaves out a 1 that is one stretch of a line drawn down the column", () => {
    // Two volunteers struck out their TOTAL column like this, and every box
    // along it read as a confident 1. With nothing in the strip it is no number.
    const img = page(1, total.y - total.height, total.y + 2 * total.height);
    const found = cellsForSide(img, 1, map, "front", readsOnes).filter((c) => c.row === row);
    expect(found).toHaveLength(0);
  });

  it("caps a 1 that is a solid block of ink", () => {
    // A printed band at the box's edge, or a torn patch of card.
    const reading = read(page(4, total.y + 8, total.y + total.height - 8));
    expect(reading.value).toBe(1);
    expect(reading.confidence).toBeLessThanOrEqual(OVERSEGMENTED_CONFIDENCE);
  });
});

describe("markCutOff", () => {
  it("marks the boxes past the edge of the scan, and the tally space only where there is no number", () => {
    const left = map.cells.find((c) => c.column === "left")!, right = map.cells.find((c) => c.column === "right")!;
    const cells = (hasValue: boolean) => [left, right].map((c) => ({ row: c.row, hasValue }) as ReturnType<typeof cellsForSide>[number]);
    const sheet = { x0: 0, x1: 5000, y0: 0, y1: 5000 }, marked = (hasValue: boolean, paper: typeof sheet | null) => markCutOff(cells(hasValue), map, paper).map((c) => !!c.cutOff);
    expect(marked(true, null)).toEqual([false, false]);
    expect(marked(true, sheet)).toEqual([false, false]);
    expect(marked(true, { ...sheet, x1: right.total.x + 50 })).toEqual([false, true]);
    expect(marked(true, { ...sheet, x0: left.tally.x + 50 })).toEqual([false, false]);
    expect(marked(false, { ...sheet, x0: left.tally.x + 50 })).toEqual([true, false]);
  });
});
