import type { GrayImage } from "./image";

/**
 * How tall the tallest pen mark in a piece of a card is, as a share of the
 * piece's height, however light the pencil.
 *
 * `cellsForSide` calls ink what is darker than a fixed grey, 170. On a pale
 * scan a light pencil never gets there: over the 13 cleanups of the big test it
 * left out 707 of 4,382 boxes the chapter's sheets have a number for, plain 5s
 * and 22s among them (30 December 2026). Here ink is what is darker than the
 * paper beside it, by very little (`DEPTH` greys), once the scan's grain is
 * smoothed away; what makes it writing is that it is tall.
 *
 * It lets a good many empty rows through as well, a quarter of them: a smudge,
 * the row below reaching in. That is only good enough because the handwriting
 * readers look at each and say there is nothing.
 *
 * `printed` marks what the blank card has there (`printedOn`): that is not ink,
 * so a tally drawn right up against the printed name can be looked for too.
 */
export function tallestPenMark(piece: GrayImage, printed?: Uint8Array): number {
  return penMarks(piece, DEPTH, printed).tallest;
}

/** The same search at any depth, with how many pixels all the marks that are an eighth of the piece tall come to (`size`). */
export function penMarks({ width: W, height: H, data }: GrayImage, depth: number, printed?: Uint8Array): { tallest: number; size: number } {
  if (W < 8 || H < 8) return { tallest: 0, size: 0 };
  const smooth = new Float32Array(W * H), at = (x: number, y: number) => data[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let v = -1; v < 2; v++) for (let u = -1; u < 2; u++) sum += at(x + u, y + v);
    smooth[y * W + x] = sum / 9;
  }
  // The paper of a column: the lighter part of it and of the 12 columns on either side.
  const lighter = (values: Float32Array) => values.sort()[Math.floor(values.length * 0.6)]!;
  const columns = Float32Array.from({ length: W }, (_, x) => {
    const clear: number[] = [];
    for (let y = 0; y < H; y++) if (!printed?.[y * W + x]) clear.push(smooth[y * W + x]!);
    return lighter(Float32Array.from(clear.length ? clear : { length: H }, (v, y) => (clear.length ? (v as number) : smooth[y * W + x]!)));
  });
  const paper = columns.map((_, x) => lighter(columns.slice(Math.max(0, x - 12), Math.min(W, x + 13))));

  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = !printed?.[i] && paper[i % W]! - smooth[i]! > depth ? 1 : 0;
  for (let y = 0; y < H; y++) { // a printed line across
    let n = 0;
    for (let x = 0; x < W; x++) n += ink[y * W + x]!;
    if (n > 0.6 * W) ink.fill(0, y * W, (y + 1) * W);
  }
  const edge = Math.max(3, Math.round(0.08 * W));
  for (let x = 0; x < W; x++) { // a printed line down one of the sides
    if (x >= edge && x < W - edge) continue;
    let n = 0;
    for (let y = 0; y < H; y++) n += ink[y * W + x]!;
    if (n > 0.85 * H) for (let y = 0; y < H; y++) ink[y * W + x] = 0;
  }

  let tallest = 0, all = 0;
  const todo: number[] = [];
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    ink[i] = 0;
    todo.push(i);
    let size = 0, top = H, foot = 0;
    while (todo.length) {
      const j = todo.pop()!, x = j % W, y = (j - x) / W;
      size++;
      top = Math.min(top, y);
      foot = Math.max(foot, y);
      for (let v = Math.max(0, y - 1); v < Math.min(H, y + 2); v++) for (let u = Math.max(0, x - 1); u < Math.min(W, x + 2); u++) {
        if (ink[v * W + u]) { ink[v * W + u] = 0; todo.push(v * W + u); }
      }
    }
    const tall = (foot - top + 1) / H;
    if (size < 8) continue; // grit
    if ((top === 0 || foot === H - 1) && tall < 0.3) continue; // the row above or below reaching in
    tallest = Math.max(tallest, tall);
    if (tall >= 0.12) all += size;
  }
  return { tallest, size: all };
}
const DEPTH = 6;

/**
 * Where a piece of a card is covered by print: `blank` is the same piece of the
 * blank card, with `ROOM` pixels more on every side, since a straightened scan
 * lies a few pixels off it here and there. The place that covers the most of
 * the scan's black is taken, and grown by `GROW` pixels for the letters' soft
 * edges.
 */
export function printedOn(scan: GrayImage, blank: GrayImage): Uint8Array {
  const { width: W, height: H } = scan, wide = W + 2 * ROOM, print = new Uint8Array(wide * (H + 2 * ROOM));
  if (blank.width !== wide || blank.height !== H + 2 * ROOM) throw new Error("the blank card's piece must be ROOM larger on every side");
  for (let i = 0; i < print.length; i++) print[i] = blank.data[i]! < 170 ? 1 : 0;
  const black: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (scan.data[y * W + x]! < BLACK) black.push((y + ROOM) * wide + x + ROOM);
  let best = 0, most = -1;
  for (let v = -ROOM; v <= ROOM; v++) for (let u = -ROOM; u <= ROOM; u++) {
    const by = v * wide + u;
    let n = 0;
    for (const i of black) n += print[i + by]!;
    n -= 0.001 * (Math.abs(u) + Math.abs(v));
    if (n > most) { most = n; best = by; }
  }
  const out = new Uint8Array(W * H);
  for (let y = -GROW; y < H + GROW; y++) for (let x = -GROW; x < W + GROW; x++) {
    if (!print[(y + ROOM) * wide + x + ROOM + best]) continue;
    for (let v = Math.max(0, y - GROW); v <= Math.min(H - 1, y + GROW); v++) out.fill(1, v * W + Math.max(0, x - GROW), v * W + Math.min(W, x + GROW + 1));
  }
  return out;
}
export const ROOM = 8;
const GROW = 3;
const BLACK = 130;

/**
 * How tall a stroke drawn right on the line down the number box's left side is,
 * as a share of the row between `top` and `foot`. Both searches above leave that
 * line out, and a "1" was now and then drawn on it. The printed line goes on
 * above and below the row and the stroke does not, so what counts is what the
 * band round the line holds here over what it holds there.
 */
export function markOnLine({ width: W, height: H, data }: GrayImage, line: number, top: number, foot: number): number {
  const part = (values: number[], share: number) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * share)] ?? 0;
  const near: number[] = [];
  for (let y = 0; y < H; y++) for (let x = Math.max(0, line - 40); x < Math.min(W, line + 40); x++) near.push(data[y * W + x]!);
  const paper = part(near, 0.6) - 8;
  const dark = Array.from({ length: H }, (_, y) => {
    let sum = 0;
    for (let x = Math.max(0, line - 10); x < Math.min(W, line + 14); x++) sum += Math.max(0, paper - data[y * W + x]!);
    return sum;
  });
  // The lightest quarter: the rows above and below have their own strokes here.
  const print = part([...dark.slice(2, Math.max(3, top - 4)), ...dark.slice(foot + 4, -2)], 0.25);
  let tallest = 0, run = 0, gap = 0;
  for (let y = top; y < foot; y++) {
    if (dark[y]! > print + 120) { run += 1 + gap; gap = 0; tallest = Math.max(tallest, run); }
    else if (++gap > 2) run = gap = 0;
  }
  return tallest / (foot - top);
}
