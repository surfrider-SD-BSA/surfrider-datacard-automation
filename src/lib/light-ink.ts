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
 */
export function tallestPenMark({ width: W, height: H, data }: GrayImage): number {
  if (W < 8 || H < 8) return 0;
  const smooth = new Float32Array(W * H), at = (x: number, y: number) => data[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let v = -1; v < 2; v++) for (let u = -1; u < 2; u++) sum += at(x + u, y + v);
    smooth[y * W + x] = sum / 9;
  }
  // The paper of a column: the lighter part of it and of the 12 columns on either side.
  const lighter = (values: Float32Array) => values.sort()[Math.floor(values.length * 0.6)]!;
  const columns = Float32Array.from({ length: W }, (_, x) => lighter(Float32Array.from({ length: H }, (_, y) => smooth[y * W + x]!)));
  const paper = columns.map((_, x) => lighter(columns.slice(Math.max(0, x - 12), Math.min(W, x + 13))));

  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = paper[i % W]! - smooth[i]! > DEPTH ? 1 : 0;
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

  let tallest = 0;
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
  }
  return tallest;
}
const DEPTH = 6;
