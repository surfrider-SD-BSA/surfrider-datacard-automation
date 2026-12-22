/**
 * Fill the chapter's Excel template from an extracted event.
 *
 * This is the port of the prototype's `scripts/write_spreadsheet.py`, with one
 * structural change: rather than loading the workbook into a spreadsheet
 * library and saving it back, we patch the worksheet XML in place. See
 * `sheet-patch.ts` for why.
 *
 * Everything here is pure: it maps the template's unzipped parts to a new set
 * of parts. Zip handling lives in `index.ts` so this can be tested without it.
 */

import {
  FIRST_DATA_COLUMN,
  HEADER_ROWS,
  LAST_DATA_COLUMN,
  MAX_VOLUNTEERS,
  TAXONOMY,
  itemForRow,
  type HeaderField,
} from "../taxonomy";
import {
  columnName,
  forceFullCalcOnLoad,
  patchFormulaCache,
  patchSheetXml,
  type CellValue,
} from "./sheet-patch";

const SHEET_PATH = "xl/worksheets/sheet1.xml";
const WORKBOOK_PATH = "xl/workbook.xml";
const PROVENANCE_PATH = "xl/worksheets/sheet2.xml";
const RELS_PATH = "xl/_rels/workbook.xml.rels";
const CONTENT_TYPES_PATH = "[Content_Types].xml";

/** Rows that hold the template's SUM formulas -- column B here is off limits. */
const ITEM_ROWS = new Set(TAXONOMY.map((i) => i.row));

export class ExportError extends Error {}

export interface ExtractedValue {
  /** Template row, i.e. the taxonomy item id. */
  row: number;
  value: number;
  /** Recognizer confidence in [0,1]. Human-entered values are 1. */
  confidence: number;
  /** True when a person accepted or changed the recognized value. */
  corrected: boolean;
}

export interface ExtractedCard {
  /** 1-based position in the stack; decides the spreadsheet column. */
  cardNumber: number;
  /** Source pages in the scanned PDF, for provenance. */
  pageNumbers: number[];
  cardType: "total" | "tally";
  values: ExtractedValue[];
}

/**
 * Optional fields accept `null` as well as `undefined` so a validated
 * `schema.ts` event (which uses `null` for "the volunteer left it blank") can
 * be passed straight through without a lossy adapter.
 */
export interface EventMetadata {
  dataEntryVolunteer?: string | null;
  club?: string | null;
  /** ISO date, e.g. "2025-08-02". */
  date: string;
  shoreline: string;
  /** Null when nobody recorded a head count, which is common. */
  volunteers?: number | null;
  pounds?: number | null;
  durationHours?: number | null;
}

export interface ExportInput {
  event: EventMetadata;
  cards: ExtractedCard[];
  sourcePdfName: string;
  /** Injectable for deterministic tests. */
  generatedAt?: Date;
  /** Boxes a person checked, with their pictures: the hidden Training sheet. */
  training?: TrainingBox[];
  /** What was written beside "Other (write-in)" rows, thing by thing: the Write-ins sheet. */
  writeIns?: WriteIn[];
}

/**
 * The item a volunteer wrote beside an "Other (write-in)" row, typed in by
 * whoever checked it. The template has one "Other" count per section and no
 * column for names, so the names are listed beside the provenance table rather
 * than squeezed into the chapter's sheet.
 */
export interface WriteIn {
  cardNumber: number;
  row: number;
  name: string;
  /** How many of this thing: the number or marks beside it, or the box's number when it is the only thing. */
  value: number | null;
  /** The whole write-in it came from, as read or typed ("string, sandpaper 2"). */
  written?: string;
  /** The TOTAL box's number for that row. */
  box?: number | null;
}

/**
 * A box a volunteer was shown and settled, kept to train the digit reader on.
 *
 * The typed sheets are wrong for about one box in five, which is why a bigger
 * reader trained on them learnt nothing more (HANDOFF.md). A value a person
 * typed or let stand with the picture in front of them is the clean label that
 * was missing, so the apps put each one in the export, out of sight.
 */
export interface TrainingBox {
  cardNumber: number;
  row: number;
  value: number;
  /** True if the person changed what the tool had read. */
  corrected: boolean;
  /** The printed TOTAL box, as a base64 PNG at 200 DPI. */
  png: string;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * ISO date -> the chapter's own format, e.g. "2025-09-06" -> "9.6.25".
 *
 * Taken from a completed datasheet ("9.6.25" in A6). Anything that is not an
 * ISO date is passed through untouched rather than mangled.
 */
export function chapterDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  return `${Number(mo)}.${Number(d)}.${y!.slice(2)}`;
}

/**
 * Build the cell edits for the data sheet.
 *
 * Exported so tests can assert on the edit set -- in particular that column B
 * of an item row is never among the targets.
 */
export function buildCellEdits(input: ExportInput): Map<string, CellValue> {
  const { event, cards } = input;
  const edits = new Map<string, CellValue>();

  const headers: Array<[HeaderField, CellValue | undefined]> = [
    [
      "dataEntryVolunteer",
      event.dataEntryVolunteer
        ? { kind: "text", value: event.dataEntryVolunteer }
        : undefined,
    ],
    ["club", event.club ? { kind: "text", value: event.club } : undefined],
    // The chapter writes dates as "9.6.25", not ISO. Matching their convention
    // keeps completed sheets consistent with the ones already on file.
    ["date", { kind: "text", value: chapterDate(event.date) }],
    ["shoreline", { kind: "text", value: event.shoreline }],
    [
      "volunteers",
      event.volunteers == null ? undefined : { kind: "number", value: event.volunteers },
    ],
    [
      "pounds",
      event.pounds == null ? undefined : { kind: "number", value: event.pounds },
    ],
    [
      "duration",
      event.durationHours == null
        ? undefined
        : { kind: "text", value: `${event.durationHours} hours` },
    ],
  ];

  // Header values go in column A, on the row BELOW their label.
  //
  // Verified against a completed datasheet from the chapter: A1 holds the
  // label "Data Entry Volunteer Name" and A2 the name, A7 "Shoreline" and A8
  // the beach. Column B is not used for headers at all.
  //
  // The prototype's write_spreadsheet.py wrote column B on the label's own row,
  // which put every header value in an empty cell beside its label instead of
  // where the chapter actually reads it.
  for (const [field, value] of headers) {
    if (value === undefined) continue;
    edits.set(`A${HEADER_ROWS[field].valueRow}`, value);
  }

  const seenCardNumbers = new Set<number>();
  for (const card of cards) {
    if (seenCardNumbers.has(card.cardNumber)) {
      throw new ExportError(`duplicate card number ${card.cardNumber}`);
    }
    seenCardNumbers.add(card.cardNumber);

    if (card.cardNumber < 1 || card.cardNumber > MAX_VOLUNTEERS) {
      throw new ExportError(
        `card number ${card.cardNumber} is outside the template's ` +
          `${MAX_VOLUNTEERS} volunteer columns (C..BZ). Split the event across ` +
          `two spreadsheets.`,
      );
    }

    const colIndex = FIRST_DATA_COLUMN + card.cardNumber - 1;
    if (colIndex < FIRST_DATA_COLUMN || colIndex > LAST_DATA_COLUMN) {
      throw new ExportError(`computed column ${colIndex} is out of range`);
    }
    const col = columnName(colIndex);

    for (const v of card.values) {
      if (!itemForRow(v.row)) {
        throw new ExportError(`row ${v.row} is not a taxonomy item row`);
      }
      // Matches the prototype: blanks mean zero and are simply not written,
      // which keeps the sheet visually identical to hand entry.
      if (!Number.isFinite(v.value) || v.value <= 0) continue;
      if (!Number.isInteger(v.value)) {
        throw new ExportError(`row ${v.row}: ${v.value} is not a whole count`);
      }
      edits.set(`${col}${v.row}`, { kind: "number", value: v.value });
    }
  }

  assertNeverWritesFormulaColumn(edits);
  return edits;
}

/**
 * What each item's column B total comes to, from the values being written.
 *
 * The same arithmetic the sheet's own `SUM(Cn:BZn)` does, computed here so the
 * answer can be put in the formula's cache -- see `patchFormulaCache`. Without
 * it every reader that does not recalculate, which includes every preview on a
 * phone, shows the template's saved 0 down the whole totals column.
 *
 * Derived from `edits` rather than from the input, deliberately: this is then
 * a sum of exactly the numbers the sheet will contain, and cannot drift from
 * them by counting a value that was dropped or scaled on the way in.
 */
export function rowTotals(edits: Map<string, CellValue>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [ref, value] of edits) {
    if (value.kind !== "number") continue;
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) throw new ExportError(`malformed cell reference ${ref}`);
    const [, col, rowStr] = m;
    const row = Number(rowStr);
    // Only the volunteer columns feed a total, and only on an item row. The
    // header fields in column A are not counts of anything.
    if (col === "A" || col === "B" || !ITEM_ROWS.has(row)) continue;
    totals.set(`B${row}`, (totals.get(`B${row}`) ?? 0) + value.value);
  }
  return totals;
}

/**
 * Guard the one mistake that silently corrupts the chapter's spreadsheet:
 * overwriting a column B SUM formula with a literal. The totals would still
 * *look* right on the day and would stop updating forever after.
 */
export function assertNeverWritesFormulaColumn(edits: Map<string, CellValue>): void {
  for (const ref of edits.keys()) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) throw new ExportError(`malformed cell reference ${ref}`);
    const [, col, rowStr] = m;
    if (col === "B" && ITEM_ROWS.has(Number(rowStr))) {
      throw new ExportError(
        `refusing to write ${ref}: column B holds the SUM formula for that item`,
      );
    }
  }
}

function provenanceSheetXml(input: ExportInput): string {
  const generatedAt = (input.generatedAt ?? new Date()).toISOString();
  const rows: string[] = [];
  let r = 1;

  const textRow = (cells: string[]) => {
    const tds = cells
      .map(
        (c, i) =>
          `<c r="${columnName(i + 1)}${r}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(
            c,
          )}</t></is></c>`,
      )
      .join("");
    rows.push(`<row r="${r}">${tds}</row>`);
    r += 1;
  };

  textRow(["Source PDF", input.sourcePdfName]);
  textRow(["Generated", generatedAt]);
  textRow(["Event date", input.event.date]);
  textRow(["Shoreline", input.event.shoreline]);
  textRow(["Cards", String(input.cards.length)]);
  textRow([]);
  // The key, said in the sheet itself. Eric asked what "human" meant
  // (South Ponto, 24 Oct 2026); a column nobody can read is not provenance.
  textRow(["Source", "human: typed, corrected, or accepted with Next on the checking screen by the person checking"]);
  textRow(["", "recognized: filled in by the app and not confirmed by anyone -- either read confidently and never shown, or shown and left unanswered"]);
  textRow(["Confidence", "the app's own certainty, 0-1, for recognized values; 1 for human ones"]);
  textRow([]);
  textRow([
    "Card",
    "Column",
    "PDF pages",
    "Card type",
    "Item row",
    "Item",
    "Value",
    "Confidence",
    "Source",
  ]);

  for (const card of input.cards) {
    const col = columnName(FIRST_DATA_COLUMN + card.cardNumber - 1);
    for (const v of card.values) {
      if (!Number.isFinite(v.value) || v.value <= 0) continue;
      textRow([
        String(card.cardNumber),
        col,
        card.pageNumbers.join(", "),
        card.cardType,
        String(v.row),
        itemForRow(v.row)?.name ?? "?",
        String(v.value),
        v.confidence.toFixed(3),
        v.corrected ? "human" : "recognized",
      ]);
    }
  }

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows.join("")}</sheetData>` +
    "</worksheet>"
  );
}

function trainingSheetXml(boxes: TrainingBox[]): string {
  const cell = (ref: string, text: string) =>
    `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  const header = ["Card", "Item row", "Item", "Value", "Checked", "Picture (PNG, base64)"];
  const rows = [
    header,
    ...boxes.map((b) => [
      String(b.cardNumber),
      String(b.row),
      itemForRow(b.row)?.name ?? "?",
      String(b.value),
      b.corrected ? "corrected" : "confirmed",
      b.png,
    ]),
  ];
  const xml = rows
    .map((cells, i) => `<row r="${i + 1}">${cells.map((c, j) => cell(`${columnName(j + 1)}${i + 1}`, c)).join("")}</row>`)
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${xml}</sheetData></worksheet>`
  );
}

/**
 * What volunteers wrote beside "Other (write-in)", thing by thing with how many,
 * then the same things added up over all the cards. A volunteer asked for it:
 * the chapter's sheet has one Other count per section and no names.
 */
function writeInsSheetXml(writeIns: WriteIn[]): string {
  const rows: string[] = [];
  let r = 1;
  const put = (cells: (string | number | null)[]) => {
    const tds = cells
      .map((c, i) =>
        c === null || c === ""
          ? ""
          : typeof c === "number"
            ? `<c r="${columnName(i + 1)}${r}"><v>${c}</v></c>`
            : `<c r="${columnName(i + 1)}${r}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(c)}</t></is></c>`,
      )
      .join("");
    rows.push(`<row r="${r}">${tds}</row>`);
    r += 1;
  };
  const sorted = [...writeIns].sort((a, b) => a.cardNumber - b.cardNumber || a.row - b.row);
  put(["Write-ins", "What volunteers wrote beside \"Other (write-in)\" and how many. Read from the handwriting by the phone, or typed in when checking: the spelling may be off."]);
  put([]);
  put(["Card", "Section", "Thing", "How many", "Written on the card", "Box total"]);
  for (const w of sorted) {
    put([w.cardNumber, itemForRow(w.row)?.section ?? "?", w.name, w.value, w.written ?? w.name, w.box ?? null]);
  }
  put([]);
  put(["All cards together"]);
  put(["Thing", "How many", "Cards"]);
  const total = new Map<string, { name: string; count: number; cards: Set<number> }>();
  for (const w of sorted) {
    const key = w.name.toLowerCase();
    const t = total.get(key) ?? { name: w.name, count: 0, cards: new Set<number>() };
    t.count += w.value ?? 0;
    t.cards.add(w.cardNumber);
    total.set(key, t);
  }
  for (const t of [...total.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))) {
    put([t.name, t.count, t.cards.size]);
  }
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows.join("")}</sheetData>` +
    "</worksheet>"
  );
}

/** Register the provenance worksheet, the write-ins one and the hidden training one, in the workbook. */
function addProvenanceSheet(
  parts: Map<string, string>,
  input: ExportInput,
): void {
  addSheet(parts, PROVENANCE_PATH, "Provenance", "visible", provenanceSheetXml(input));
  if (input.writeIns?.length) {
    addSheet(parts, "xl/worksheets/sheet4.xml", "Write-ins", "visible", writeInsSheetXml(input.writeIns));
  }
  // Hidden: it is for the reader's next training run, not for the chapter.
  if (input.training?.length) {
    addSheet(parts, "xl/worksheets/sheet3.xml", "Training", "hidden", trainingSheetXml(input.training));
  }
}

function addSheet(
  parts: Map<string, string>,
  path: string,
  name: string,
  state: "visible" | "hidden",
  xml: string,
): void {
  const relsXml = parts.get(RELS_PATH);
  const workbookXml = parts.get(WORKBOOK_PATH);
  const typesXml = parts.get(CONTENT_TYPES_PATH);
  if (!relsXml || !workbookXml || !typesXml) {
    throw new ExportError("template is missing workbook, rels, or content types");
  }

  // Pick a relationship id that cannot collide with an existing one.
  const used = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
  const relId = `rId${Math.max(0, ...used) + 1}`;

  const sheetIds = [...workbookXml.matchAll(/sheetId="(\d+)"/g)].map((m) => Number(m[1]));
  const sheetId = Math.max(0, ...sheetIds) + 1;

  parts.set(path, xml);

  parts.set(
    RELS_PATH,
    relsXml.replace(
      "</Relationships>",
      `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${path.replace(/^xl\//, "")}"/></Relationships>`,
    ),
  );

  parts.set(
    WORKBOOK_PATH,
    workbookXml.replace(
      "</sheets>",
      `<sheet state="${state}" name="${name}" sheetId="${sheetId}" r:id="${relId}"/></sheets>`,
    ),
  );

  parts.set(
    CONTENT_TYPES_PATH,
    typesXml.replace(
      "</Types>",
      `<Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml" PartName="/${path}"/></Types>`,
    ),
  );
}

/**
 * Produce the filled workbook parts from the template's parts.
 *
 * `parts` maps zip entry name -> XML text. Entries we do not touch must be
 * carried through byte-for-byte by the caller.
 */
export function fillWorkbookParts(
  parts: Map<string, string>,
  input: ExportInput,
): Map<string, string> {
  const sheetXml = parts.get(SHEET_PATH);
  if (!sheetXml) {
    throw new ExportError(`template is missing ${SHEET_PATH}`);
  }

  const out = new Map(parts);
  const edits = buildCellEdits(input);

  // Values first, then the totals those values come to. Two passes over the
  // same string rather than one: the second must see a cell element it did not
  // write, so that a template whose column B stopped holding formulas raises
  // instead of quietly turning the totals into literals.
  out.set(SHEET_PATH, patchFormulaCache(patchSheetXml(sheetXml, edits), rowTotals(edits)));

  const workbookXml = out.get(WORKBOOK_PATH);
  if (workbookXml) {
    out.set(WORKBOOK_PATH, forceFullCalcOnLoad(workbookXml));
  }

  addProvenanceSheet(out, input);
  return out;
}
