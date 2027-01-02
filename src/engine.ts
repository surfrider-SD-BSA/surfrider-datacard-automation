/**
 * The reading pipeline, driven from Swift instead of from a page.
 *
 * WHY THIS FILE EXISTS. The iOS app is SwiftUI, and the reading is not
 * reimplemented in Swift -- every figure in HANDOFF.md was measured against the
 * TypeScript in `src/lib/`, and a second implementation would be a second set
 * of numbers to keep in step with. So the phone runs this: the same modules the
 * desktop tool runs, in an off-screen WKWebView, with the interface stripped
 * off. `main.ts` is the browser's front end and this is the phone's back end;
 * neither owns an algorithm.
 *
 * THE PROTOCOL. Swift calls `window.tally.dispatch(json)` and gets everything
 * back through `webkit.messageHandlers.tally`, because the return value of
 * `evaluateJavaScript` cannot carry a promise. Every message is
 * `{ id, ok, result }` or `{ id, ok: false, error }`, except progress, which is
 * `{ event: "progress", ... }` and carries no id.
 *
 * The Android app drives this same file the same way, from Kotlin, and gets its
 * answers through `window.tallyAndroid` instead -- see android/README.md. One
 * protocol and two hosts; the only thing that differs is the name of the
 * mailbox, and `post` is the one place that knows it.
 *
 * WHAT DOES NOT CROSS THE BRIDGE. Page images. A letter page at 200 DPI is
 * 3.7MB of grayscale and a 116-page scan is 430MB of them; they are cut into
 * row crops here and dropped, exactly as `processFile` does in `main.ts`, and
 * Swift asks for one cell picture at a time by card and row. The PDF comes the
 * other way for the same reason -- Swift writes it to the inbox and sends a
 * URL, rather than a base64 string the size of the scan.
 */

import { loadCellMap, type CellMap } from "./lib/cells";
import { CARD_LABELS } from "./lib/card-labels";
import { decodeModel, type DigitModel } from "./lib/digits";
import {
  assembleCard,
  cellsForSide,
  markCutOff,
  type ExtractedCard,
  type ExtractedCell,
  type PageCells,
  viewRect,
} from "./lib/extract";
import { cropToCanvas, toGray, type GrayImage } from "./lib/image";
import {
  autoAcceptedInScan,
  mainReading,
  MIDDLE_DOUBT,
  middleReading,
  votedTuned,
  numberFromReader,
  prefillFor,
  tallyFromReaders,
} from "./lib/prefill";
import { rasterizePdf } from "./lib/pdf";
import {
  pairIntoCards,
  referenceTargets,
  registerAgainstBestSide,
  MIN_BANNER_OVERLAP,
  type PairingProblem,
} from "./lib/register";
import * as pictures from "./lib/reader-pictures";
import {
  answer,
  askLast,
  askAgain,
  askRowCopy,
  askSecond,
  checksFor,
  readCleanup,
  readNumber,
  settled,
  agreed,
  linesDown,
  slashes,
  type BoxAnswer,
  type ReadBox,
  type Reader,
} from "./lib/reader-rules";
import { fillTemplate, suggestFilename } from "./lib/xlsx";
import { cleanWriteIn, darkened, hasOwnWord, readsWords, thingsIn, withoutHeading, WRITE_IN_ROWS, writeInItems } from "./lib/writeins";
import type { ExtractedCard as ExportCard, TrainingBox } from "./lib/xlsx";

// ---------------------------------------------------------------------------
// The bridge
// ---------------------------------------------------------------------------

interface Bridge {
  postMessage(body: string): void;
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { tally?: Bridge } };
    /**
     * The Android host. A `WebMessageListener` scoped to the app's own origin,
     * or a `@JavascriptInterface` on a WebView too old for one -- both put an
     * object here with a `postMessage(string)`, which is all this file uses.
     */
    tallyAndroid?: Bridge;
    tally: { dispatch(json: string): void };
  }
}

function post(message: unknown): void {
  const bridge = window.webkit?.messageHandlers?.tally ?? window.tallyAndroid;
  const body = JSON.stringify(message);
  // Without a host the engine still runs -- `npm run dev` and engine.html in a
  // desktop browser is how this file is debugged, and the console is the only
  // place the answers can go.
  if (bridge) bridge.postMessage(body);
  else console.log("[engine]", body);
}

type Stage = "opening" | "reading" | "pairing" | "done";

function progress(stage: Stage, fraction: number, detail: Record<string, unknown> = {}): void {
  post({ event: "progress", stage, fraction, ...detail });
}

// ---------------------------------------------------------------------------
// Reference assets -- identical to main.ts, and deliberately so
// ---------------------------------------------------------------------------

async function loadReferenceImage(url: string): Promise<GrayImage> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load ${url} (${res.status})`);
  const bitmap = await createImageBitmap(await res.blob());

  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return toGray(data, canvas.width, canvas.height);
}

/**
 * The handwriting model, or null if it will not load.
 *
 * Null is a supported state and not an error path: the tally counter needs
 * nothing fetched, and a scan is still worth reviewing without the digits. A
 * 1.4MB read failing on a phone at a beach is a thing that will happen, and
 * when it does the app should quietly do less rather than refuse to open.
 */
async function loadDigitModel(): Promise<DigitModel | null> {
  try {
    const res = await fetch("reference/digit-model.json");
    if (!res.ok) return null;
    return decodeModel(await res.json());
  } catch {
    return null;
  }
}

let referencesPromise: Promise<{
  images: { front: GrayImage; back: GrayImage };
  maps: { front: CellMap; back: CellMap };
  digits: DigitModel | null;
}> | null = null;

function loadReferences() {
  referencesPromise ??= (async () => {
    const [front, back, frontMap, backMap, digits] = await Promise.all([
      loadReferenceImage("reference/blank-front.png"),
      loadReferenceImage("reference/blank-back.png"),
      loadCellMap("front", async (u) => (await fetch(u)).json()),
      loadCellMap("back", async (u) => (await fetch(u)).json()),
      loadDigitModel(),
    ]);
    return { images: { front, back }, maps: { front: frontMap, back: backMap }, digits };
  })();
  return referencesPromise;
}

// ---------------------------------------------------------------------------
// What the engine holds between calls
// ---------------------------------------------------------------------------

const state = {
  fileName: "",
  fileSize: 0,
  cards: [] as ExtractedCard[],
  problems: [] as PairingProblem[],
  /** The phone's own reading of a box, keyed "card:row" (SECOND_DISAGREES_CONFIDENCE in lib/prefill.ts). */
  second: new Map<string, number>(),
  /** The open readers' numbers for a box, keyed "card:row" (OTHER_READERS_DISAGREE in lib/prefill.ts). */
  others: new Map<string, (number | null)[]>(),
  /** Our tuned reader's text for a written box, keyed "card:row" (mainReading in lib/prefill.ts). */
  tuned: new Map<string, string>(),
  /** A second tuned reader's text, only where the first read a hundred or more (mainReading). */
  check: new Map<string, string>(),
  /** More tuned readers' text for a doubtful written box, keyed "card:row" (middleReading). */
  middle: new Map<string, (string | null)[]>(),
  /** Our two tally readers' text for a tally-only box, keyed "card:row" (tallyFromReaders in lib/prefill.ts). */
  tally: new Map<string, (string | null)[]>(),
  /** What the handwriting readers have said so far, keyed "card:row" (`handReads`). */
  handBoxes: new Map<string, ReadBox>(),
  /** Their answers once every box is read (`handFinish`): then nothing above has a say any more. */
  hand: null as Map<string, BoxAnswer> | null,
  /** What the phone's text reader made of the write-in rows, keyed "card:row" (`writeInTexts`). */
  written: new Map<string, string>(),
  /** The boxes a person settled before this reading, keyed "card:row" (`ProcessParams.typed`). */
  typed: new Set<string>(),
};

/** Every cell of the scan in order, with its reading and the phone's second opinion, ranked. */
function rankedCells() {
  if (state.hand) {
    const hand = state.hand;
    return state.cards.flatMap((card) =>
      card.cells.map((cell) => {
        const a = hand.get(`${card.cardNumber}:${cell.row}`)!;
        const read = { value: a.value, confidence: a.sure, source: "digits" as const, tally: null, digits: a.value };
        return { card, cell, read, prefill: read, accepted: a.why === null };
      }),
    );
  }
  // A written number is our tuned reader's where it has read the box (mainReading in lib/prefill.ts),
  // and a tally-only box our tally readers' count where they give one (tallyFromReaders).
  const all = state.cards.flatMap((card) =>
    card.cells.filter((cell) => !cell.unfound).map((cell) => {
      const key = `${card.cardNumber}:${cell.row}`;
      const read = prefillFor(cell);
      const counted = read && cell.tallyOnly ? tallyFromReaders(read, state.tally.get(key)) : read;
      // A doubtful box's more readers: two for middleReading, then two that vote on the tuned text.
      const more = state.middle.get(key);
      const tuned = votedTuned(state.tuned.get(key), more?.slice(2));
      const main = counted && mainReading(counted, tuned, state.second.get(key), state.check.get(key));
      return { card, cell, read, prefill: main && middleReading(main, more?.slice(0, 2), state.second.get(key)) };
    }),
  );
  const accepted = autoAcceptedInScan(
    all.map((x) => x.prefill),
    all.map(({ card, cell }) => state.second.get(`${card.cardNumber}:${cell.row}`)),
    all.map(({ cell }) => cell.row),
    all.map(({ card, cell }) => state.others.get(`${card.cardNumber}:${cell.row}`)),
  );
  return all.map((x, i) => ({ ...x, accepted: accepted[i]! && !x.cell.cutOff }));
}

/** Card 1 is column C, and the mapping is never inferred from anything else. */
function columnLetter(cardNumber: number): string {
  let n = cardNumber + 2;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function findCell(cardNumber: number, row: number): ExtractedCell | undefined {
  return state.cards.find((c) => c.cardNumber === cardNumber)?.cells.find((c) => c.row === row);
}

/**
 * Seed the date and beach from the filename, where it follows the chapter's
 * convention. Always shown for confirmation, never used silently.
 */
function seedFromFilename(name: string): { date: string; shoreline: string } | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})[_-](.+?)(?:[_-]CH\d+)?\.pdf$/i.exec(name);
  if (!m) return null;
  const [, mm, dd, yy, place] = m;
  const year = yy!.length === 2 ? `20${yy}` : yy!;
  return {
    date: `${year}-${mm!.padStart(2, "0")}-${dd!.padStart(2, "0")}`,
    shoreline: place!.replace(/[-_]+/g, " ").trim(),
  };
}

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

/**
 * A few workers that line pages up and read them (src/lib/read-worker.ts), so
 * a phone's spare cores read later pages while the first is still going.
 * Reading and registration are about nine tenths of a scan's time and each
 * page is read on its own; the answers are the same, only the order the pages
 * finish in is not, and they are put back in order before pairing.
 *
 * Null where workers cannot be started, and the scan is read on this thread
 * as before. One reader fewer than the cores, at most four: pdf.js decodes on
 * a core of its own, and each reader holds its own copy of the digit model.
 */
type Pool = {
  submit(pageNumber: number, image: GrayImage, rows: boolean, done: (page: PageCells) => void): Promise<void>;
  drain(): Promise<void>;
};

let poolPromise: Promise<Pool | null> | null = null;

function readPool(refs: Awaited<ReturnType<typeof loadReferences>>): Promise<Pool | null> {
  poolPromise ??= (async () => {
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
    const n = Math.max(1, Math.min(4, cores - 1));
    if (n < 2 || typeof Worker === "undefined") return null;
    try {
      const workers = await Promise.all(
        Array.from({ length: n }, () => {
          const w = new Worker(new URL("./lib/read-worker.ts", import.meta.url), { type: "module" });
          return new Promise<Worker>((ready, fail) => {
            w.onmessage = (e) => (e.data?.type === "ready" ? ready(w) : fail(new Error("read worker did not start")));
            w.onerror = (e) => fail(e.error ?? new Error(e.message));
            w.postMessage({ type: "init", images: refs.images, maps: refs.maps, digits: refs.digits });
          });
        }),
      );
      const idle = [...workers];
      const waiting: (() => void)[] = [];
      const busy = new Set<Promise<void>>();
      let failure: Error | null = null;
      const free = (w: Worker) => {
        idle.push(w);
        waiting.shift()?.();
      };
      return {
        async submit(pageNumber, image, rows, done) {
          if (failure) throw failure;
          while (idle.length === 0) await new Promise<void>((r) => waiting.push(r));
          const w = idle.pop()!;
          const job = new Promise<void>((resolve) => {
            w.onmessage = (e) => {
              if (e.data.type === "page") done(e.data.page as PageCells);
              else failure = new Error(e.data.message ?? "read worker failed");
              free(w);
              resolve();
            };
            w.onerror = (e) => {
              failure = e.error ?? new Error(e.message);
              free(w);
              resolve();
            };
          });
          busy.add(job);
          void job.then(() => busy.delete(job));
          w.postMessage({ type: "page", pageNumber, image, rows }, [image.data.buffer]);
        },
        async drain() {
          await Promise.all([...busy]);
          if (failure) throw failure;
        },
      };
    } catch {
      return null;
    }
  })();
  return poolPromise;
}

interface ProcessParams {
  /** A `cleanup://app/__inbox/…` URL Swift has just made readable. */
  url: string;
  fileName: string;
  fileSize: number;
  /** Keep each box's whole row for the handwriting readers (`handPictures`). */
  rows?: boolean;
  /**
   * The boxes a person has already settled on this scan, as [card, row]: a
   * draft's, or the earlier cards' when more are added. They stay on the list
   * whatever is found this time. The other set of readers finds other boxes, and
   * a number somebody typed must not go out where nobody can see it.
   */
  typed?: [number, number][];
}

/** The scan's cards as Swift shows them. */
function cardsForReview(): unknown[] {
  // Ranked across the whole scan: the least sure share is shown, the rest
  // taken as read. See SHOW_SHARE in lib/prefill.ts.
  const ranked = rankedCells();
  let k = 0;
  return state.cards.map((card) => ({
    cardNumber: card.cardNumber,
    column: columnLetter(card.cardNumber),
    missingSides: card.missingSides,
    cells: card.cells.filter((cell) => state.hand || !cell.unfound).flatMap((cell) => {
      const { accepted, prefill: hand } = ranked[k++]!;
      const why = state.hand?.get(`${card.cardNumber}:${cell.row}`)?.why ?? null;
      // Nothing written there, say the handwriting readers: left blank, like any box the app did not offer.
      if (state.hand && accepted && hand!.value === 0 && !state.typed.has(`${card.cardNumber}:${cell.row}`)) return [];
      const prefill = state.hand ? hand : prefillFor(cell);
      return [{
        row: cell.row,
        itemName: cell.itemName,
        // The card's own words, for the checking screens. The export keeps
        // `itemName`, the template's. See lib/card-labels.ts.
        cardLabel: CARD_LABELS[cell.row]?.label ?? cell.itemName,
        cardNote: CARD_LABELS[cell.row]?.note ?? null,
        section: cell.section,
        side: cell.side,
        hasValue: cell.hasValue,
        tallyOnly: cell.tallyOnly,
        pageNumber: cell.pageNumber,
        // Null only where both readers declined outright; the gate is 0 and
        // fills everything either of them offers. See lib/prefill.ts.
        prefill: prefill && {
          value: prefill.value,
          confidence: prefill.confidence,
          source: prefill.source,
          // Whether this cell is taken as read and kept off the review list.
          // Decided here rather than by comparing confidences on the far
          // side, because which cells a person is shown must not depend on
          // which front end they opened -- the desktop tool and the phone
          // read the threshold from the same constant.
          autoAccepted: accepted,
          // Why a person is asked, when the handwriting readers are the ones asking.
          why,
        },
      }];
    }),
  }));
}

/**
 * Read a scan, all the way to the cells worth showing someone.
 *
 * One page at a time, through to its crops, and then dropped -- the shape is
 * `processFile` in `main.ts` and the reason is the same: the obvious version
 * holds two full-resolution copies of the whole scan and measured 840MB of
 * browser heap on a 116-page file. That mattered on a laptop. On a phone it
 * decides whether the app survives the scan at all.
 */
async function process(params: ProcessParams) {
  progress("opening", 0);
  const refs = await loadReferences();
  const targets = referenceTargets(refs.images, refs.maps);

  const res = await fetch(params.url);
  if (!res.ok) throw new Error(`could not read the scan (${res.status})`);
  const file = new File([await res.blob()], params.fileName, { type: "application/pdf" });

  state.fileName = params.fileName;
  state.fileSize = params.fileSize;

  state.typed = new Set((params.typed ?? []).map(([card, row]) => `${card}:${row}`));
  const rows = (params.rows ?? false) || state.typed.size > 0;

  const pages: PageCells[] = [];
  const pool = await readPool(refs);
  let read = 0;
  const pageCount = await rasterizePdf(file, async ({ pageNumber, image, total }) => {
    const done = (page: PageCells) => {
      if (!params.rows) for (const cell of page.cells) delete cell.rowCut; // big, and only the handwriting readers want them
      pages.push(page);
      read++;
      progress("reading", (read / total) * 0.98, { pageNumber: read, total });
    };
    if (pool) {
      // Wait for a free reader, not for this page: decoding goes on while the
      // others read, and at most one page per reader is held at a time.
      await pool.submit(pageNumber, image, rows, done);
      return;
    }
    const registered = registerAgainstBestSide(image, targets, pageNumber);
    done({
      pageNumber,
      side: registered.side,
      trusted: registered.trusted,
      bannerOverlap: registered.bannerOverlap,
      ruleOverlap: registered.ruleOverlap,
      cutOff: registered.paper !== null,
      cells: registered.trusted
        ? markCutOff(cellsForSide(registered.image, pageNumber, refs.maps[registered.side], registered.side, refs.digits, rows, refs.images[registered.side]), refs.maps[registered.side], registered.paper)
        : [],
    });
  });
  if (pool) await pool.drain();
  pages.sort((a, b) => a.pageNumber - b.pageNumber);

  if (pageCount === 0) throw new Error("That PDF has no pages.");

  progress("pairing", 0.99);
  const { cards, problems } = pairIntoCards(pages);
  state.cards = cards.map(assembleCard);
  for (const card of state.cards) {
    for (const cell of card.cells) {
      if (cell.unfound && state.typed.has(`${card.cardNumber}:${cell.row}`)) {
        delete cell.unfound;
        cell.hasValue = true;
      }
    }
    if (!params.rows) card.cells = card.cells.filter((cell) => !cell.unfound);
  }
  state.problems = problems;
  state.second.clear();
  state.others.clear();
  state.tuned.clear();
  state.check.clear();
  state.middle.clear();
  state.tally.clear();
  state.handBoxes.clear();
  state.written.clear();
  state.hand = null;
  progress("done", 1);

  return {
    fileName: state.fileName,
    fileSize: state.fileSize,
    pageCount,
    seeded: seedFromFilename(params.fileName),
    /**
     * Every page, whether it was trusted or not, with the figure the refusal
     * was made on. Screen 5 shows the reviewer the real overlap rather than a
     * generic failure, which is the difference between "it did not work" and
     * "retake it in flatter light".
     */
    pages: pages.map((p) => ({
      pageNumber: p.pageNumber,
      side: p.side,
      trusted: p.trusted,
      bannerOverlap: p.bannerOverlap,
      ruleOverlap: p.ruleOverlap,
    })),
    minBannerOverlap: MIN_BANNER_OVERLAP,
    problems: state.problems,
    cards: cardsForReview(),
  };
}

type CropKind = "total" | "marks" | "context";

/**
 * One cell's picture, as a PNG.
 *
 * The enlargements are the desktop tool's, unchanged: 2.4x on the TOTAL box,
 * which is what `renderCell` shows and what the caption on screen 6 claims;
 * 2.0x and 30% wider for a tally-only row, whose number is not there to read;
 * 1.0x for the marks themselves, because counting them is easier at the size
 * they were drawn.
 */
function crop(params: { cardNumber: number; row: number; kind: CropKind }) {
  const cell = findCell(params.cardNumber, params.row);
  if (!cell) throw new Error(`no cell for card ${params.cardNumber} row ${params.row}`);

  let canvas: HTMLCanvasElement;
  switch (params.kind) {
    case "marks":
      canvas = cropToCanvas(
        cell.image,
        cell.tallyRect.x, cell.tallyRect.y, cell.tallyRect.width, cell.tallyRect.height, 1.0,
      );
      break;
    case "context":
      // 2x. The row is shown as a 34pt strip beneath the box, scrolled
      // sideways rather than squeezed to the screen's width, so it needs
      // enough pixels to stand being read at that height and no more --
      // every one of them crosses the bridge as base64.
      canvas = cropToCanvas(
        cell.image,
        cell.contextRect.x, cell.contextRect.y, cell.contextRect.width, cell.contextRect.height, 2.0,
      );
      break;
    default:
      {
        // `viewRect`, not `cell.rect`: the box plus the room a hand actually
        // uses. Cropping to the printed box cut the foot off most numbers --
        // see the note beside VIEW_MARGIN in lib/extract.ts.
        const view = viewRect(cell, cell.tallyOnly);
        canvas = cropToCanvas(
          cell.image, view.x, view.y, view.width, view.height, cell.tallyOnly ? 2.0 : 2.4,
        );
      }
  }

  return {
    width: canvas.width,
    height: canvas.height,
    // Base64 rather than a data URL: Swift wants bytes, and the `data:image/png;base64,`
    // prefix would only be stripped again on the other side.
    png: canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
  };
}

/**
 * The boxes read as written digits, as PNGs of the printed box and 4 pixels
 * round it at the scan's own resolution, for the phone's text reader to give a
 * second opinion on. That crop is the one it was measured on. `wide` is our
 * tuned reader's: 35% of the box's width more to the left, 8% to the right and
 * 15% of its height above and below.
 */
function secondOpinionBoxes() {
  return rankedCells()
    .filter((x) => x.read?.source === "digits")
    .map(({ card, cell, read }) => {
      const r = cell.rect, m = 4;
      const canvas = cropToCanvas(cell.image, r.x - m, r.y - m, r.width + 2 * m, r.height + 2 * m, 1);
      // Our tuned reader's crop is wider: volunteers write past the box's left
      // edge ("200", "116"), and it was trained on these (scripts/box-crops.mjs).
      const img = cell.image;
      const x0 = Math.max(0, Math.round(r.x - 0.35 * r.width)), x1 = Math.min(img.width, Math.round(r.x + 1.08 * r.width));
      const y0 = Math.max(0, Math.round(r.y - 0.15 * r.height)), y1 = Math.min(img.height, Math.round(r.y + 1.15 * r.height));
      const wide = cropToCanvas(img, x0, y0, x1 - x0, y1 - y0, 1);
      return {
        cardNumber: card.cardNumber,
        row: cell.row,
        png: canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
        wide: wide.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
        // Our reading, so the open readers can stop on a box once it is settled (OtherReaders.swift).
        value: read!.value,
      };
    });
}

/**
 * Every tally-only box (strokes, no number in the TOTAL box) as the strip of
 * strokes, for our tally readers on the phone (OtherReaders.readTally): the
 * tally area and 6 pixels round it, as scripts/tally-strips.mjs cut them for
 * training.
 */
function tallyStripBoxes() {
  return rankedCells()
    .filter((x) => x.cell.tallyOnly && x.read)
    .map(({ card, cell }) => {
      const r = cell.tallyRect, m = 6;
      const x0 = Math.max(0, r.x - m), y0 = Math.max(0, r.y - m);
      const x1 = Math.min(cell.image.width, r.x + r.width + m), y1 = Math.min(cell.image.height, r.y + r.height + m);
      const canvas = cropToCanvas(cell.image, x0, y0, x1 - x0, y1 - y0, 1);
      return {
        cardNumber: card.cardNumber,
        row: cell.row,
        png: canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
      };
    });
}

/**
 * Every "Other (write-in)" row's picture (lib/writeins.ts), for the phone's
 * text reader to read what the volunteer wrote there (`readsWords`). Each row
 * comes twice, as it is and `darkened`, both `withoutHeading`; `writeInTexts` takes the first with words.
 */
function writeInAreas() {
  return [(g: GrayImage) => g, darkened].flatMap((as) => state.cards.flatMap((card) =>
    card.cells
      .filter(readsWords)
      .map((cell) => {
        const w = as(withoutHeading(cell.writeIn!));
        return {
          cardNumber: card.cardNumber,
          row: cell.row,
          png: cropToCanvas(w, 0, 0, w.width, w.height, 1).toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
        };
      }),
  ));
}

/**
 * The lines the phone's text reader found in each write-in picture, as
 * [card, row, [line, ...]], cleaned of the card's printing: [card, row, text]
 * for the rows where something was written.
 */
function writeInTexts(params: { reads: [number, number, string[]][] }) {
  const texts = params.reads
    .map(([card, row, lines]) => [card, row, cleanWriteIn(lines)] as [number, number, string])
    .filter(([, , text]) => text.length > 0);
  const writeIns = texts.filter(([card, row], i) => texts.findIndex((t) => t[0] === card && t[1] === row) === i);
  state.written = new Map(writeIns.map(([card, row, text]) => [`${card}:${row}`, text]));
  return { writeIns };
}

/**
 * Take the phone's readings, as [card, row, value], and the open readers' text
 * as [card, row, [text | null, ...]], and say again which cells are taken as read.
 */
function secondOpinions(params: {
  opinions: [number, number, number][];
  others?: [number, number, (string | null)[]][];
  tuned?: [number, number, string, (string | null)?][];
  tally?: [number, number, (string | null)[]][];
  middle?: [number, number, (string | null)[]][];
}) {
  state.second.clear();
  for (const [card, row, value] of params.opinions) state.second.set(`${card}:${row}`, value);
  state.others.clear();
  for (const [card, row, texts] of params.others ?? []) state.others.set(`${card}:${row}`, texts.map(numberFromReader));
  state.tuned.clear();
  state.check.clear();
  for (const [card, row, text, check] of params.tuned ?? []) {
    state.tuned.set(`${card}:${row}`, text);
    if (check) state.check.set(`${card}:${row}`, check);
  }
  state.tally.clear();
  for (const [card, row, texts] of params.tally ?? []) state.tally.set(`${card}:${row}`, texts);
  state.middle.clear();
  for (const [card, row, texts] of params.middle ?? []) state.middle.set(`${card}:${row}`, texts);
  const ranked = rankedCells();
  // Each cell's taken/shown answer, and the tuned reader's number and confidence where it differs from ours.
  return {
    accepted: ranked.map(({ card, cell, accepted, read, prefill }) => [
      card.cardNumber,
      cell.row,
      accepted,
      prefill && read && prefill.value !== read.value ? prefill.value : null,
      prefill && read && prefill.value !== read.value ? prefill.confidence : null,
    ]),
    // The written boxes doubtful enough for more readers (middleReading), as [card, row].
    doubtful: ranked
      .filter(({ prefill }) => prefill?.source === "digits" && prefill.confidence <= MIDDLE_DOUBT)
      .map(({ card, cell }) => [card.cardNumber, cell.row]),
  };
}

// ---------------------------------------------------------------------------
// The handwriting readers (ios/SurfriderDataCards/Tally/HandReaders.swift).
//
// Swift runs one reader over many boxes at a time: it asks for the pictures,
// hands back what was read, and at the end this side decides the numbers and
// which boxes a person looks at (lib/reader-rules.ts).
// ---------------------------------------------------------------------------

const PICTURES = {
  tallies: pictures.boxAndTallies,
  row: pictures.boxAndRow,
  big: pictures.boxAndBigRow,
  hidden: pictures.rowWithoutNumber,
  copy: (c: pictures.RowCut) => pictures.copyPicture(c, false),
  copyrow: (c: pictures.RowCut, b: ReadBox) => (pencilled(b) ? pictures.handwriting(c) : pictures.copyPicture(c, true)),
};

/** An ordinary row in light pencil that has a number: its handwriting alone is copied (`lightNote`). */
const pencilled = (b: ReadBox) => !!b.faint && !WRITE_IN_ROWS.has(b.row) && answer(b) > 0;

/** Start the readers on this scan: every box they are to read, as [card, row]. */
function handStart() {
  state.hand = null;
  state.handBoxes.clear();
  for (const card of state.cards) {
    for (const cell of card.cells) {
      if (!cell.rowCut) throw new Error("the scan was read without its rows");
      state.handBoxes.set(`${card.cardNumber}:${cell.row}`, {
        card: String(card.cardNumber), row: cell.row, reads: {}, tally: null, copy: null, rowCopy: "", writeIn: false, unfound: !!cell.unfound, faint: !cell.hasValue, cutOff: !!cell.cutOff,
      });
    }
  }
  return { boxes: [...state.handBoxes.values()].map((b) => [Number(b.card), b.row]) };
}

/** The pictures one reader looks at, grey bytes one after the other. */
function handPictures(params: { kind: keyof typeof PICTURES; boxes: [number, number][] }) {
  const made = params.boxes.map(([card, row]) => PICTURES[params.kind](findCell(card, row)!.rowCut!, state.handBoxes.get(`${card}:${row}`)!));
  const { width, height } = made[0]!;
  let gray = "";
  for (const g of made) for (let i = 0; i < g.data.length; i += 0x8000) gray += String.fromCharCode(...g.data.subarray(i, i + 0x8000));
  return { width, height, gray: btoa(gray) };
}

/** The last row on the back of the card: below it there is only paper. */
const LAST_ROW = Math.max(...WRITE_IN_ROWS);

/** The last row on the front. Things with no row of their own are written under it, and the footer is printed there. */
const LAST_FRONT_ROW = 51;

/** An ordinary row that is filled in as 0 with something written beside its box: words, perhaps (`hasOwnWord`). */
const mayHoldWords = (b: ReadBox) =>
  !!b.faint && b.row !== LAST_FRONT_ROW && !WRITE_IN_ROWS.has(b.row) && answer(b) === 0 && pictures.writtenBeside(findCell(Number(b.card), b.row)!.rowCut!);

/** What one reader said, as [card, row, text, how sure]. */
function handReads(params: { reader: Reader | "tallycount" | "copy" | "copyrow"; reads: [number, number, string, number][] }) {
  for (const [card, row, text, sure] of params.reads) {
    const b = state.handBoxes.get(`${card}:${row}`);
    if (!b) throw new Error(`card ${card} row ${row} was not asked for`);
    if (params.reader === "copy") b.copy = text;
    else if (params.reader === "copyrow") {
      b.rowCopy = text;
      b.writeIn = WRITE_IN_ROWS.has(row) || /write/i.test(text);
    } else if (params.reader === "tallycount") b.tally = [readNumber(text), sure];
    else b.reads[params.reader] = [readNumber(text), sure];
  }
  return { ok: true };
}

/** After the first reader: the boxes the second one looks at. */
function handSecond() {
  return { boxes: [...state.handBoxes.values()].filter(askSecond).map((b) => [Number(b.card), b.row]) };
}

/** Light pencil that a reader taught on it looks at once more. */
function handAgain() {
  return { boxes: [...state.handBoxes.values()].filter(askAgain).map((b) => [Number(b.card), b.row]) };
}

/**
 * After the first two readers: the boxes they do not settle, which a third reads
 * (not the `faint` ones, those are the first two's alone), and the boxes for each
 * check (`checksFor`).
 */
function handUnsettled() {
  const all = [...state.handBoxes.values()], at = (b: ReadBox) => [Number(b.card), b.row];
  const need = all.map((b) => { const c = checksFor(b, WRITE_IN_ROWS.has(b.row)); return { ...c, rowCopy: c.rowCopy || mayHoldWords(b) }; });
  const check = Object.fromEntries((["tally", "copy", "rowCopy"] as const).map((k) => [k, all.filter((_, i) => need[i]![k]).map(at)]));
  // A copy of a settled box is only searched for a plus sign: the phone has a quicker way for those.
  const copy = all.filter((_, i) => need[i]!.copy);
  return { boxes: all.filter((b) => !settled(b) && !b.faint).map(at), ...check, plus: copy.filter(settled).map(at), copy: copy.filter((b) => !settled(b)).map(at) };
}

/** After the third: the boxes it does not agree on, which the other six read. */
function handOpen() {
  return { boxes: [...state.handBoxes.values()].filter((b) => !settled(b) && !b.faint && !agreed(b)).map((b) => [Number(b.card), b.row]) };
}

/** After those and the copies of the numbers: which of the rows `handUnsettled` named are still to be copied (`askRowCopy`). */
function handRows(params: { boxes: [number, number][] }) {
  return { boxes: params.boxes.filter(([card, row]) => askRowCopy(state.handBoxes.get(`${card}:${row}`)!, WRITE_IN_ROWS.has(row))) };
}

/** After those and the checks: the ones the last of the six can still change (`askLast`). */
function handLast() {
  return { boxes: [...state.handBoxes.values()].filter((b) => !settled(b) && !b.faint && !agreed(b) && askLast(b)).map((b) => [Number(b.card), b.row]) };
}

/**
 * Every box is read: the numbers, who looks at what, and the cards as they now
 * are. The rows are let go. `detail` adds what every reader said, for checking
 * the app against the tests.
 */
function handFinish(params: { detail?: boolean }) {
  const boxes = [...state.handBoxes.values()];
  const cellOf = (b: ReadBox) => findCell(Number(b.card), b.row)!, sideOf = (b: ReadBox) => `${b.card} ${cellOf(b).side}`;
  const ones = boxes.filter((b) => answer(b) === 1).map((b) => ({ side: sideOf(b), row: b.row, tally: b.tally, cut: cellOf(b).rowCut! }));
  const nothing = new Set([
    ...slashes(ones.map((o) => ({ ...o, lean: pictures.strokeLean(pictures.boxOf(o.cut)) }))),
    ...linesDown(ones.map((o) => ({ ...o, through: pictures.strokeThrough(o.cut) }))),
  ]);
  for (const b of boxes) b.slash = nothing.has(`${sideOf(b)}:${b.row}`);
  for (const b of boxes) {
    const n = answer(b), cut = cellOf(b).rowCut!;
    b.nextDoor = n > 0 && ([1, -1] as const).some((side) => {
      const other = state.handBoxes.get(`${b.card}:${b.row + side}`);
      return !!other && answer(other) === n && pictures.numberNextDoor(cut, side, b.tally?.[0]);
    });
  }
  for (const b of boxes) {
    if (!WRITE_IN_ROWS.has(b.row)) { b.beside = mayHoldWords(b) && hasOwnWord(b.rowCopy); continue; }
    const cut = cellOf(b).rowCut!;
    b.beside = pictures.writtenBeside(cut);
    b.below = b.row === LAST_ROW && pictures.writtenBelow(cut);
  }
  for (const b of boxes) {
    // Light pencil the phone's text reader misses ("champagne top") is often in the copy of the row.
    const text = state.written.get(`${b.card}:${b.row}`) ?? "";
    b.named = writeInItems(text, null).length;
    b.things = thingsIn(text || (WRITE_IN_ROWS.has(b.row) ? cleanWriteIn(b.rowCopy.split("\n")) : ""));
  }
  const answers = readCleanup(boxes);
  state.hand = new Map(boxes.map((b, i) => [`${b.card}:${b.row}`, answers[i]!]));
  for (const card of state.cards) {
    for (const cell of card.cells) {
      delete cell.rowCut;
      // The readers found a number where the app had seen only a speck.
      if (cell.unfound && (state.hand.get(`${card.cardNumber}:${cell.row}`)!.value > 0)) cell.hasValue = true;
      delete cell.unfound;
    }
  }
  return { cards: cardsForReview(), ...(params.detail ? { detail: boxes.map((b, i) => ({ ...b, ...answers[i]! })) } : {}) };
}

interface ExportParams {
  event: {
    date: string;
    shoreline: string;
    volunteers: number | null;
    pounds: number | null;
    durationHours: number | null;
    dataEntryVolunteer: string | null;
    club: string | null;
  };
  /** cardNumber -> [row, value][]. The typed values, and only those. */
  values: [number, [number, number][]][];
  /**
   * The values still standing as the tool put them, as [card, row] pairs.
   *
   * Swift owns this rather than the engine, because it is a record of what a
   * person has touched and the engine never sees a keystroke. A box that came
   * pre-filled and was then edited is not in here, and is exported as human.
   */
  prefilled: [number, number][];
  confidences: [number, number, number][];
  /**
   * The boxes whose pictures a person had on the review screen, as [card, row]
   * pairs. Without it nothing tells a number somebody looked at and kept from
   * one nobody opened: both are still as the tool put them.
   */
  seen?: [number, number][];
  /**
   * What was written beside "Other (write-in)", as [card, row, text]: read by
   * the phone (writeInTexts) or typed in by whoever checked it. Listed thing by
   * thing on the Write-ins sheet; the template has no column for it.
   */
  writeIns?: [number, number, string][];
}

/**
 * The boxes a person was shown and settled, with their pictures, for the hidden
 * Training sheet of the export (see TrainingBox in lib/xlsx/export.ts). Only
 * boxes with writing in them, not tally-only rows: it is the digit reader that
 * needs them. And only boxes a person was shown: the review list can be left
 * unfinished, and a box nobody opened still holds the reader's own guess,
 * which is no label. The picture is the printed box at the scan's own 200 DPI.
 */
function trainingBoxes(
  values: ExportParams["values"],
  untouched: Set<string>,
  seen: Set<string>,
): TrainingBox[] {
  const all = rankedCells();
  const accepted = all.map((x) => x.accepted);
  const shown = new Set<string>();
  all.forEach(({ card, cell }, i) => {
    const key = `${card.cardNumber}:${cell.row}`;
    if (!accepted[i] && cell.hasValue && !cell.tallyOnly && seen.has(key)) shown.add(key);
  });

  const out: TrainingBox[] = [];
  for (const [cardNumber, rows] of values) {
    for (const [row, value] of rows) {
      const key = `${cardNumber}:${row}`;
      const cell = shown.has(key) ? findCell(cardNumber, row) : null;
      if (!cell) continue;
      // The printed box exactly, as scripts/label-from-spreadsheet.mjs cuts
      // its training digits from, so the same cutting applies to both.
      const r = cell.rect;
      const canvas = cropToCanvas(cell.image, r.x, r.y, r.width, r.height, 1.0);
      out.push({
        cardNumber,
        row,
        value,
        corrected: !untouched.has(key),
        png: canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
      });
    }
  }
  return out;
}

async function exportWorkbook(params: ExportParams) {
  const res = await fetch("template/data-entry-template.xlsx");
  if (!res.ok) throw new Error("could not load the chapter's Excel template");
  const template = new Uint8Array(await res.arrayBuffer());

  const untouched = new Set(params.prefilled.map(([card, row]) => `${card}:${row}`));
  const confidence = new Map(params.confidences.map(([card, row, c]) => [`${card}:${row}`, c]));

  const cards: ExportCard[] = [];
  for (const [cardNumber, rows] of params.values) {
    if (rows.length === 0) continue;
    const source = state.cards.find((c) => c.cardNumber === cardNumber);
    cards.push({
      cardNumber,
      pageNumbers: [...new Set(source?.cells.map((c) => c.pageNumber) ?? [])].sort((a, b) => a - b),
      cardType: source?.cells.some((c) => c.tallyOnly) ? "tally" : "total",
      values: rows.map(([row, value]) => {
        // A machine reading nobody touched carries the confidence it was
        // pre-filled at and is recorded as recognized; a value a person typed
        // or corrected is certain and is recorded as human. The chapter's audit
        // column is the whole reason the two are kept apart.
        const key = `${cardNumber}:${row}`;
        const machine = untouched.has(key);
        return { row, value, confidence: machine ? (confidence.get(key) ?? 1) : 1, corrected: !machine };
      }),
    });
  }

  const valueOf = new Map(params.values.flatMap(([card, rows]) => rows.map(([row, v]) => [`${card}:${row}`, v] as const)));
  const bytes = fillTemplate(template, {
    sourcePdfName: state.fileName,
    event: params.event,
    cards,
    // One line per thing written ("string, sandpaper" is two), with how many where the card says.
    writeIns: (params.writeIns ?? []).flatMap(([cardNumber, row, text]) => {
      const box = valueOf.get(`${cardNumber}:${row}`) ?? null;
      return writeInItems(text, box).map(({ name, count }) => ({ cardNumber, row, name, value: count, written: text, box }));
    }),
    training: trainingBoxes(
      params.values,
      untouched,
      new Set((params.seen ?? []).map(([card, row]) => `${card}:${row}`)),
    ),
  });

  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return {
    filename: suggestFilename(params.event.date, params.event.shoreline),
    xlsx: btoa(binary),
  };
}

/** Let go of a scan's crops. Called when the app leaves an event. */
function reset() {
  state.cards = [];
  state.problems = [];
  state.fileName = "";
  state.fileSize = 0;
  state.second.clear();
  state.others.clear();
  state.tuned.clear();
  state.check.clear();
  state.middle.clear();
  state.tally.clear();
  state.handBoxes.clear();
  state.hand = null;
  return { ok: true };
}

const METHODS: Record<string, (params: any) => unknown | Promise<unknown>> = {
  open: async () => {
    await loadReferences();
    return { ready: true };
  },
  process,
  crop,
  secondOpinionBoxes,
  tallyStripBoxes,
  writeInAreas,
  writeInTexts,
  secondOpinions,
  handStart,
  handSecond,
  handAgain,
  handPictures,
  handReads,
  handUnsettled,
  handOpen,
  handRows,
  handLast,
  handFinish,
  export: exportWorkbook,
  reset,
};

// ---------------------------------------------------------------------------

window.tally = {
  dispatch(json: string) {
    let id = 0;
    void (async () => {
      try {
        const req = JSON.parse(json) as { id: number; method: string; params?: unknown };
        id = req.id;
        const method = METHODS[req.method];
        if (!method) throw new Error(`no such method: ${req.method}`);
        post({ id, ok: true, result: await method(req.params ?? {}) });
      } catch (err) {
        post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
  },
};

// Say so as soon as the modules are parsed. Swift waits for this before it
// sends anything, so a message that arrives first would be dropped.
post({ event: "loaded" });
