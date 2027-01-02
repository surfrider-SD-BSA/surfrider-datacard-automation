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
import { penMarks } from "./light-ink";
import { cropGray } from "./marks";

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
  /** The box's left and right printed lines, and the top and height of the two pictures below, in `row`. */
  left: number;
  right: number;
  top: number;
  high: number;
  /** From where to where the number box goes, with the room round it that a hand uses (`boxOf`). */
  box: readonly [from: number, to: number];
  /** From where to where the tally column goes (`talliesOf`). */
  tallies: readonly [from: number, to: number];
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
    row, left, right, top, high: h,
    box: [bx - x0, Math.min(width, left + pyRound(1.08 * t.width))],
    tallies: [Math.max(0, tx), Math.min(width, tx + 4 + Math.max(a.width, left - tx - 4) + 4)],
  };
}

// Cut when needed, not kept: a scan's rows are held until its last box is read.
export const boxOf = (c: RowCut) => cropBlack(c.row, c.box[0], c.top, c.box[1], c.top + c.high);
export const talliesOf = (c: RowCut) => cropBlack(c.row, c.tallies[0], c.top, c.tallies[1], c.top + c.high);

export const boxAndTallies = (c: RowCut) => stacked(boxOf(c), talliesOf(c), 448, 280, 144);
export const boxAndRow = (c: RowCut) => stacked(boxOf(c), c.row, 728, 280, 144);
export const boxAndBigRow = (c: RowCut) => stacked(boxOf(c), c.row, 1120, 392, 156);

/**
 * `boxAndRow` with the written number wiped out, so what is read is the count
 * of the tallies: the box, what sticks out of it above and below, and whatever
 * runs past its printed left line.
 */
export function rowWithoutNumber(c: RowCut): GrayImage {
  const row: GrayImage = { ...c.row, data: c.row.data.slice() }, box = boxOf(c), paper = medianGray(box), { width, height } = row;
  const column = cropBlack(c.row, 0, 0, c.left, height), columnPaper = medianGray(column);
  const from = Math.max(0, c.left - 36), rows = Math.min(height, c.top + c.high) - c.top;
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
  const blank: GrayImage = { ...box, data: new Uint8Array(box.data.length).fill(paper) };
  return stacked(blank, row, 728, 280, 144);
}

/** What the untrained reader copies out word for word, to find sums and notes: the box and what is left of it, or (`whole`) the row from its label. */
export function copyPicture(c: RowCut, whole: boolean): GrayImage {
  const { row, left, right, top } = c;
  return fit(cropBlack(row, whole ? 0 : Math.max(0, left - 170), Math.max(0, top - 6), right + 6, Math.min(row.height, row.height - top + 6)), 728, 280);
}

/**
 * What the untrained reader copies of a row in light pencil: the handwriting
 * alone, from where the label ends to the box's right line, the pencil made as
 * dark as ink. Of the whole row it copies the printed label and nothing else,
 * so a light "10+" was 10 and nobody was shown it (2 January 2027).
 */
export function handwriting({ row, left, right, top, high, box, tallies }: RowCut): GrayImage {
  const x0 = tallies[0], y0 = Math.max(0, top - 4), width = Math.min(row.width, box[1]) - x0, height = Math.min(row.height, top + high + 4) - y0;
  const light = (from: number, to: number) => { // the paper, and how far under it the darkest pencil is
    const v = cropGray(row, { x: from, y: top + 6, width: to - from, height: high - 12 }).data.slice().sort();
    return { paper: v[v.length >> 1]!, ink: v[v.length >> 1]! - v[Math.floor(v.length / 100)]! };
  };
  const beside = light(x0 + 2, left - 6), inside = light(left + 6, right - 6), gain = 230 / Math.max(28, beside.ink, inside.ink);
  const dark = { width, height, data: new Uint8Array(width * height) };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const under = (x0 + x >= left ? inside : beside).paper - 7 - row.data[(y0 + y) * row.width + x0 + x]!; // 7: the grain of the paper
    dark.data[y * width + x] = 255 - Math.min(255, Math.max(0, under) * gain);
  }
  const W = 728, H = 280, z = Math.min(W / width, 130 / height), w = Math.floor(width * z), h = Math.floor(height * z), left0 = (W - w) >> 1, top0 = (H - h) >> 1;
  const page = { width: W, height: H, data: new Uint8Array(W * H).fill(255) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = Math.min(width - 1.01, x / z), fy = Math.min(height - 1.01, y / z), a = Math.floor(fx), u = fx - a, v = fy - Math.floor(fy), i = Math.floor(fy) * width + a;
    page.data[(top0 + y) * W + left0 + x] = (dark.data[i]! * (1 - u) + dark.data[i + 1]! * u) * (1 - v) + (dark.data[i + width]! * (1 - u) + dark.data[i + width + 1]! * u) * v;
  }
  return page;
}

/**
 * Whether a stroke runs down the number box from over half a box above it to as
 * far below: a line drawn through the column, or a streak of the scanner, and
 * not a 1 (`linesDown` in reader-rules.ts). Followed from the top one pixel row
 * at a time, going at most one to the side, over gaps of up to three; a row that
 * is mostly dark is a printed line.
 */
export function strokeThrough({ row, left, right }: RowCut): boolean {
  const from = left + Math.trunc(0.1 * (right - left)), w = right - Math.trunc(0.08 * (right - left)) - from;
  if (w < 20) return false;
  const line = new Uint8Array(w), dark = (y: number): number => {
    const a = row.data.subarray(y * row.width + from, y * row.width + from + w), sorted = a.slice().sort();
    const under = (sorted[(w - 1) >> 1]! + sorted[w >> 1]!) / 2 - 14;
    let n = 0;
    for (let x = 0; x < w; x++) n += line[x] = a[x]! < under ? 1 : 0;
    return n;
  };
  dark(0);
  let at = line.slice(), gap = 0;
  dark(1);
  at = at.map((v, x) => v | line[x]!);
  if (!at.includes(1)) return false;
  for (let y = 1; y < row.height; y++) {
    if (dark(y) > 0.5 * w) { gap = 0; continue; }
    const next = line.map((v, x) => v & ((at[x - 1] ?? 0) | at[x]! | (at[x + 1] ?? 0)));
    if (next.includes(1)) { at = next; gap = 0; } else if (++gap > 3) return false;
  }
  return true;
}

/**
 * Whether something is really written beside the number box, a word or several
 * strokes and not a smudge. Asked of an "Other (write-in)" row that the readers
 * call empty: "entire cork" and "foil ||||" with no number were let go by. On 13
 * cleanups, 1,020 such rows, it says yes to 19, and to all four that the
 * chapter's sheets or the card have a number for and that have any ink in them.
 */
export function writtenBeside({ row, left, top, high, tallies }: RowCut): boolean {
  const x = tallies[0] + 4, y = top + 4, { tallest, size } = penMarks(cropGray(row, { x, y, width: left - 6 - x, height: high - 8 }), 8);
  return tallest >= 0.35 && size >= 400;
}

/**
 * Whether there is writing under the row, for the last one of the back, which
 * has empty paper below it: "glass 1", "stickers 3". People run out of room
 * there, so the box's own number is not all there is. On 268 cards it says yes
 * to 31, and all three numbers that were wrong there with nobody looking are
 * among them.
 */
export function writtenBelow({ row, right, top, high }: RowCut): boolean {
  const y = top + high + 8, height = row.height - y, width = right - 20;
  if (height < 1) return false;
  const { data } = cropGray(row, { x: 20, y, width, height }), sorted = data.slice().sort(), paper = (sorted[(data.length - 1) >> 1]! + sorted[data.length >> 1]!) / 2;
  const columns = new Set<number>();
  let n = 0;
  data.forEach((v, i) => { if (paper - v > 12) { n++; columns.add(i % width); } });
  return n >= 200 && columns.size >= 50;
}

/**
 * Whether what is in the number box is the number of the row next door (`side` 1:
 * the one below, -1: above), written big or low over the printed line, and there
 * are no tallies here (`counted`, if they were): a 17 across the line between
 * balloons and foam was read in both. Each mark in the box belongs to the row that most of its height is in.
 * Asked only where both rows were given the same number. Of 820 such boxes on 17
 * cleanups it says yes to four, and none of the four has a number of its own; two
 * of them nobody was shown (1 January 2027).
 */
export function numberNextDoor({ row, top, high, box, tallies }: RowCut, side: 1 | -1, counted?: number): boolean {
  const { height } = row, all = box[1] - box[0], from = box[0] + Math.trunc(0.06 * all), W = box[1] - Math.trunc(0.06 * all) - from, foot = top + high;
  if (W < 20) return false;
  const a = cropGray(row, { x: from, y: 0, width: W, height }), dark = medianGray(a) - 35, ink = a.data.map((v) => (v < dark ? 1 : 0));
  for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < height; y++) n += ink[y * W + x]!; if (n > 0.8 * height) for (let y = 0; y < height; y++) ink[y * W + x] = 0; } // the box's side
  const lines: number[] = [];
  for (let y = 0; y < height; y++) if (ink.subarray(y * W, y * W + W).reduce((n, v) => n + v, 0) > 0.5 * W) { lines.push(y); ink.fill(0, y * W, y * W + W); }
  for (const y of lines) if (y > 0 && y < height - 1) for (let x = 0; x < W; x++) ink[y * W + x] = ink[(y - 1) * W + x]! & ink[(y + 1) * W + x]!; // a stroke goes on across the line
  let here = 0, there = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const mark = [i]; ink[i] = 0;
    for (let k = 0; k < mark.length; k++) {
      const x = mark[k]! % W, y = Math.floor(mark[k]! / W);
      for (let v = Math.max(0, y - 2); v < Math.min(height, y + 3); v++) for (let u = Math.max(0, x - 1); u < Math.min(W, x + 2); u++) if (ink[v * W + u]) { ink[v * W + u] = 0; mark.push(v * W + u); }
    }
    if (mark.length < 12) continue;
    const ys = mark.map((j) => Math.floor(j / W)), first = Math.min(...ys), last = Math.max(...ys), inside = ys.filter((y) => y >= top + 2 && y < foot - 2).length;
    if ((side > 0 ? last - foot : top - first) > Math.min(last, foot) - Math.max(first, top)) there += inside; else here += inside;
  }
  if (there <= 10 || there <= 3 * here) return false;
  if (counted === 0) return true;
  const beside = cropGray(row, { x: tallies[0], y: top + 5, width: box[0] - 8 - tallies[0], height: high - 10 }), paper = medianGray(beside);
  return beside.data.filter((v) => v < paper - 25).length < 100;
}

/**
 * How far the one stroke in a number box leans, in degrees from upright, or
 * null when the box holds anything else. For the cards where the volunteer drew
 * "/" in every empty row, which the readers take for 1 (`slashes` in
 * reader-rules.ts). The printed lines at the box's edges are not strokes.
 */
export function strokeLean(box: GrayImage): number | null {
  const x0 = Math.trunc(0.13 * box.width), y0 = Math.trunc(0.17 * box.height);
  const W = Math.trunc(0.9 * box.width) - x0, H = Math.trunc(0.87 * box.height) - y0;
  if (W < 1 || H < 1) return null;
  const a = cropBlack(box, x0, y0, x0 + W, y0 + H).data, sorted = a.slice().sort(), n = sorted.length;
  const paper = (sorted[(n - 1) >> 1]! + sorted[n >> 1]!) / 2, dark = paper - Math.max(22, 0.35 * (paper - sorted[0]!));
  const seen = new Uint8Array(n), pieces: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || !(a[i]! < dark)) continue;
    const piece = [i]; seen[i] = 1;
    for (let k = 0; k < piece.length; k++) {
      const x = piece[k]! % W, y = Math.floor(piece[k]! / W);
      for (let v = Math.max(0, y - 1); v < Math.min(H, y + 2); v++) for (let u = Math.max(0, x - 1); u < Math.min(W, x + 2); u++) {
        const j = v * W + u;
        if (!seen[j] && a[j]! < dark) { seen[j] = 1; piece.push(j); }
      }
    }
    if (piece.length < 12) continue;
    const xs = piece.map((j) => j % W), ys = piece.map((j) => Math.floor(j / W));
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), foot = Math.max(...ys), w = right - left + 1, h = foot - top + 1;
    if (h >= 0.85 * H && w < 0.08 * W && right < 0.25 * W) continue;            // the box's own left line
    if (w >= 0.6 * W && h < 0.1 * H) continue;
    if ((left === 0 || right === W - 1) && w < 0.12 * W) continue;               // the printed line at the side
    if ((top === 0 || foot === H - 1) && h < 0.15 * H) continue;                 // the one above or below, or the next row's ink
    pieces.push(piece);
  }
  const most = Math.max(0, ...pieces.map((p) => p.length)), big = pieces.filter((p) => p.length >= 0.3 * most);
  if (big.length !== 1) return null;
  const p = big[0]!, m = p.length;
  let mx = 0, my = 0, xx = 0, yy = 0, xy = 0;
  for (const j of p) { mx += (j % W) / m; my += Math.floor(j / W) / m; }
  for (const j of p) { const x = (j % W) - mx, y = Math.floor(j / W) - my; xx += x * x; yy += y * y; xy += x * y; }
  const mid = (xx + yy) / 2, off = Math.hypot((xx - yy) / 2, xy), long = mid + off, short = Math.max(0, mid - off);
  if (long <= 0 || Math.sqrt(short / long) > 0.24) return null;
  return Math.round(Math.abs((Math.atan2(2 * xy, yy - xx) / 2) * (180 / Math.PI)) * 10) / 10; // to a tenth, as when the 25 degrees were chosen
}
