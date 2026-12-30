/**
 * The pictures the handwriting readers look at, made exactly as in the tests
 * they were scored on (Python and Pillow). A picture that is a little
 * different can give a different number, so everything here is held to the
 * same bytes: `resizeBicubic` is Pillow's own fixed-point arithmetic, and the
 * rounding is Python's (half to even).
 *
 *   box + tallies   448 x 280   the number box, its tally column below
 *   box + row       728 x 280   the number box, the whole row below
 *   box + big row  1120 x 392   the same with the row drawn larger
 */
import type { GrayImage } from "./image";

interface Rect { x: number; y: number; width: number; height: number }

/** Python's round(): halves go to the even number. */
export function pyRound(v: number): number {
  const f = Math.floor(v), d = v - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
}

/** int(numpy.median()): the middle grey, the paper's colour. */
export function medianGray(img: GrayImage): number {
  const counts = new Uint32Array(256), n = img.data.length;
  for (let i = 0; i < n; i++) counts[img.data[i]!]!++;
  const at = (k: number) => { let c = 0; for (let v = 0; v < 256; v++) { c += counts[v]!; if (c > k) return v; } return 255; };
  return n % 2 ? at(n >> 1) : Math.floor((at(n / 2 - 1) + at(n / 2)) / 2);
}

/** Pillow's Image.crop: whatever lies outside the picture is black. */
export function cropBlack(img: GrayImage, x0: number, y0: number, x1: number, y1: number): GrayImage {
  const width = Math.max(0, x1 - x0), height = Math.max(0, y1 - y0), data = new Uint8Array(width * height);
  const a = Math.max(0, x0), b = Math.min(img.width, x1);
  if (b > a) for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++) data.set(img.data.subarray(y * img.width + a, y * img.width + b), (y - y0) * width + a - x0);
  return { width, height, data };
}

const BITS = 22;
function cubic(x: number): number {
  const v = Math.abs(x), a = -0.5;
  if (v < 1) return ((a + 2) * v - (a + 3)) * v * v + 1;
  return v < 2 ? (((v - 5) * v + 8) * v - 4) * a : 0;
}

function weights(from: number, to: number) {
  const scale = from / to, stretch = Math.max(1, scale), support = 2 * stretch, ss = 1 / stretch;
  return Array.from({ length: to }, (_, i) => {
    const centre = (i + 0.5) * scale;
    const first = Math.max(0, Math.trunc(centre - support + 0.5)), last = Math.min(from, Math.trunc(centre + support + 0.5));
    const k: number[] = []; let sum = 0;
    for (let x = first; x < last; x++) { const w = cubic((x - centre + 0.5) * ss); k.push(w); sum += w; }
    return { first, k: k.map((w) => { const q = (sum !== 0 ? w / sum : w) * (1 << BITS); return Math.trunc(q < 0 ? q - 0.5 : q + 0.5); }) };
  });
}

const clip = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Pillow's Image.resize(..., BICUBIC) on a grey picture: across first, then down. */
export function resizeBicubic(img: GrayImage, width: number, height: number): GrayImage {
  let { data } = img;
  if (width !== img.width) {
    const out = new Uint8Array(width * img.height);
    weights(img.width, width).forEach(({ first, k }, x) => {
      for (let y = 0; y < img.height; y++) {
        let s = 1 << (BITS - 1); const at = y * img.width + first;
        for (let i = 0; i < k.length; i++) s += data[at + i]! * k[i]!;
        out[y * width + x] = clip(s >> BITS);
      }
    });
    data = out;
  }
  if (height !== img.height) {
    const out = new Uint8Array(width * height);
    weights(img.height, height).forEach(({ first, k }, y) => {
      for (let x = 0; x < width; x++) {
        let s = 1 << (BITS - 1);
        for (let i = 0; i < k.length; i++) s += data[(first + i) * width + x]! * k[i]!;
        out[y * width + x] = clip(s >> BITS);
      }
    });
    data = out;
  }
  return { width, height, data: data === img.data ? data.slice() : data };
}

function paste(page: GrayImage, img: GrayImage, left: number, top: number) {
  for (let y = 0; y < img.height; y++) page.data.set(img.data.subarray(y * img.width, (y + 1) * img.width), (top + y) * page.width + left);
}

/** The picture as large as fits, centred on its own paper colour. */
export function fit(img: GrayImage, width: number, height: number): GrayImage {
  const s = Math.min(height / img.height, width / img.width);
  const small = resizeBicubic(img, Math.max(1, pyRound(img.width * s)), Math.max(1, pyRound(img.height * s)));
  const page = { width, height, data: new Uint8Array(width * height).fill(medianGray(small)) };
  paste(page, small, Math.floor((width - small.width) / 2), Math.floor((height - small.height) / 2));
  return page;
}

/** One picture above the other with 4 white lines between them. */
function stacked(top: GrayImage, below: GrayImage, width: number, height: number, topHeight: number): GrayImage {
  const page = { width, height, data: new Uint8Array(width * height).fill(255) };
  paste(page, fit(top, width, topHeight), 0, 0);
  paste(page, fit(below, width, height - topHeight - 4), 0, topHeight + 4);
  return page;
}

/** One row of a straightened card, and where things are in it. */
export interface RowCut {
  /** From the printed label to 0.45 of a box past the box's right line, 0.6 of a box more above and below than `box`. */
  row: GrayImage;
  /** The number box and the room round it that a hand uses. */
  box: GrayImage;
  /** The tally column, as high as `box`. */
  tallies: GrayImage;
  /** The box's left and right printed lines and the top of `box`, in `row`. */
  left: number;
  right: number;
  top: number;
}

/** Where the right-hand column's rows begin: just past the left column's boxes. */
export function rightColumnStart(cells: { column: string; total: Rect }[]): number {
  return Math.round(Math.max(...cells.filter((c) => c.column === "left").map((c) => c.total.x + c.total.width)) + 6);
}

/** Cuts one row out of a straightened page. `start` is `rightColumnStart` of that side. */
export function cutRow(page: GrayImage, cell: { column: string; total: Rect; tally: Rect }, start: number): RowCut {
  const t = cell.total, a = cell.tally;
  const bx = Math.max(0, Math.round(t.x - 0.35 * t.width)), by = Math.max(0, Math.round(t.y - 0.15 * t.height));
  const h = Math.min(page.height, Math.round(t.y + 1.15 * t.height)) - by, top = Math.round(0.6 * t.height);
  const x0 = cell.column === "right" ? start : 24, x1 = Math.min(page.width, Math.round(t.x + 1.45 * t.width));
  const width = x1 - x0, height = h + 2 * top, row: GrayImage = { width, height, data: new Uint8Array(width * height) };
  for (let y = 0; y < height; y++) { // past the page's edge, its last line again
    const from = Math.min(page.height - 1, Math.max(0, by - top + y)) * page.width + x0;
    row.data.set(page.data.subarray(from, from + width), y * width);
  }
  const left = Math.round(t.x) - x0, right = Math.round(t.x + t.width) - x0, tx = Math.round(a.x - 4) - x0;
  return {
    row, left, right, top,
    box: cropBlack(row, bx - x0, top, Math.min(width, left + pyRound(1.08 * t.width)), top + h),
    tallies: cropBlack(row, Math.max(0, tx), top, Math.min(width, tx + 4 + Math.max(a.width, left - tx - 4) + 4), top + h),
  };
}

export const boxAndTallies = (c: RowCut) => stacked(c.box, c.tallies, 448, 280, 144);
export const boxAndRow = (c: RowCut) => stacked(c.box, c.row, 728, 280, 144);
export const boxAndBigRow = (c: RowCut) => stacked(c.box, c.row, 1120, 392, 156);

/**
 * `boxAndRow` with the written number wiped out, so what is read is the count
 * of the tallies: the box, what sticks out of it above and below, and whatever
 * runs past its printed left line.
 */
export function rowWithoutNumber(c: RowCut): GrayImage {
  const row: GrayImage = { ...c.row, data: c.row.data.slice() }, paper = medianGray(c.box), { width, height } = row;
  const column = cropBlack(c.row, 0, 0, c.left, height), columnPaper = medianGray(column);
  const from = Math.max(0, c.left - 36), rows = Math.min(height, c.top + c.box.height) - c.top;
  let most = 0, at = 0; // the printed line: the darkest of the last 36 columns
  for (let x = from; x < c.left; x++) {
    let dark = 0;
    for (let y = c.top; y < c.top + rows; y++) if (c.row.data[y * width + x]! < columnPaper - 12) dark++;
    if (dark / rows > most) { most = dark / rows; at = x; }
  }
  const cut = most > 0.5 ? at + 3 : c.left - 6;
  for (let y = 0; y < height; y++) {
    row.data.fill(columnPaper, y * width + Math.min(cut, c.left), y * width + c.left);
    row.data.fill(paper, y * width + c.left, y * width + Math.min(width, c.right));
  }
  const blank: GrayImage = { ...c.box, data: new Uint8Array(c.box.data.length).fill(paper) };
  return stacked(blank, row, 728, 280, 144);
}

/** What the untrained reader copies out word for word, to find sums and notes: the box and what is left of it, or (`whole`) the row from its label. */
export function copyPicture(c: RowCut, whole: boolean): GrayImage {
  const { row, left, right, top } = c;
  return fit(cropBlack(row, whole ? 0 : Math.max(0, left - 170), Math.max(0, top - 6), right + 6, Math.min(row.height, row.height - top + 6)), 728, 280);
}
