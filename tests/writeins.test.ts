import { describe, expect, it } from "vitest";
import { hasOwnWord, cleanWriteIn, darkened, thingsIn, withoutHeading, WRITE_IN_ROWS, writeInItems, writeInRegion, readsWords } from "../src/lib/writeins";

// What Apple Vision read in real write-in rows (out/exp/writein/v40.json, 18 Dec).
describe("cleanWriteIn", () => {
  it("knows the six write-in rows", () => {
    expect([...WRITE_IN_ROWS].sort((a, b) => a - b)).toEqual([78, 82, 94, 100, 105, 110]);
  });
  it("drops the card's printing and keeps the handwriting", () => {
    expect(cleanWriteIn(["Metal Fragments 111", "Other (write-in):", "RUBBER & LATEX", "-", "TOTAL"])).toBe("");
    expect(cleanWriteIn(["Bottles", "other (write-in): plastic Pipe", "P"])).toBe("plastic Pipe");
    expect(cleanWriteIn(["i.e. pallets; NOT driftwood", "ocher (mitoin): string, sandpaper, (unfetti 4", "METAI", "TOTAL"])).toBe(
      "string, sandpaper, (unfetti 4",
    );
    expect(cleanWriteIn(["Metal Fragments", "Other (write-in):", "RUBRER & LATEX", "paper clip", "TOTAL"])).toBe("paper clip");
    expect(cleanWriteIn(["Tires", "Other (write-in):", "rubber band", "OTHER MATERIALS", "TOTAL"])).toBe("rubber band");
    expect(cleanWriteIn(["Fabric / Textiles", "Other (write-in):", "HAIRTIE #// PLASTIC TOY IIN", "2"])).toBe("HAIRTIE #// PLASTIC TOY IIN");
    expect(cleanWriteIn(["Fragments", "Other (write-in):", "PAPER & WOOD", "TOTAL"])).toBe("");
    // What the phone read on the 6.20 scan, card 2.
    expect(cleanWriteIn(["(write in: String, sandpaper confet!"])).toBe("String, sandpaper confet!");
    expect(cleanWriteIn(["other (wite-in): Frurf Scraps"])).toBe("Frurf Scraps");
  });
  it("takes N/A, none and half a TOTAL for nothing written", () => {
    expect(["NIA", "N/A", "none", "TAL"].map((t) => cleanWriteIn([t]))).toEqual(["", "", "", ""]);
    expect([cleanWriteIn(["Other (write-in):", "RUBBER &", "LATEX"]), cleanWriteIn(["rubber duck"])]).toEqual(["", "rubber duck"]);
    expect(cleanWriteIn(["tall candle"])).toBe("tall candle");
  });
  it("stops at the heading below a row, but not at the foot of the page", () => {
    const page = { width: 1700, height: 2200 }, below = (y: number) => { const r = writeInRegion({ x: 1500, y, width: 100, height: 60 }, { x: 900, y, width: 600, height: 60 }, page); return r.y + r.height - (y + 60); };
    expect([below(1400), below(2020)]).toEqual([54, 90]);
  });
  it("counts the things named, one each where no number stands beside them", () => {
    expect(["PAINT ROLLER", "concrete - 1", "ear plugs, hair piece, sack", "Foam, Plastic 2", ""].map(thingsIn)).toEqual([1, 1, 3, 3, 0]);
  });
});

describe("darkened", () => {
  it("makes light pencil dark and leaves the paper white", () => {
    const g = { width: 10, height: 10, data: new Uint8Array(100).fill(245) };
    g.data[5] = 243; g.data[6] = 210; g.data[7] = 60;
    expect([...darkened(g).data.subarray(4, 8)]).toEqual([255, 255, 139, 0]);
  });
});

describe("withoutHeading", () => {
  const page = (dark: [from: number, to: number, share?: number][]) => {
    const g = { width: 20, height: 40, data: new Uint8Array(800).fill(240) };
    for (const [from, to, share = 1] of dark) for (let y = from; y < to; y++) g.data.fill(70, y * 20, y * 20 + 20 * share);
    return g;
  };
  const inked = (g: { width: number; data: Uint8Array }) => [...new Set([...g.data].flatMap((v, i) => (v < 150 ? [Math.floor(i / g.width)] : [])))];
  it("paints the next section's heading white, a tilted edge with it, and keeps the writing above", () => {
    const g = withoutHeading(page([[10, 12, 0.5], [28, 30, 0.3], [30, 40]]));
    expect([g.width, g.height]).toEqual([20, 40]);
    expect(inked(g)).toEqual([10, 11]);
  });
  it("leaves a thin line, the heading above the row and a picture without a heading as they are", () => {
    for (const marks of [[[30, 33]], [[0, 8]], [[20, 40, 0.5]]] as [number, number, number?][][]) expect(inked(withoutHeading(page(marks)))).toEqual(inked(page(marks)));
  });
});

describe("writeInItems", () => {
  it("one thing takes the box's number", () => {
    expect(writeInItems("paper clip", 1)).toEqual([{ name: "paper clip", count: 1 }]);
    expect(writeInItems("rubber band", null)).toEqual([{ name: "rubber band", count: null }]);
  });
  it("reads marks and numbers beside the words", () => {
    expect(writeInItems("plastic Pipe |", 1)).toEqual([{ name: "plastic Pipe", count: 1 }]);
    expect(writeInItems("Plastic Rubber 11", 2)).toEqual([{ name: "Plastic Rubber", count: 2 }]);
    expect(writeInItems("tape: 3, golf ball 10", 13)).toEqual([
      { name: "tape", count: 3 },
      { name: "golf ball", count: 10 },
    ]);
  });
  it("splits a list into things", () => {
    expect(writeInItems("string, sandpaper, (unfetti 4", 4).map((i) => i.name)).toEqual(["string", "sandpaper", "unfetti"]);
    expect(writeInItems("(e.g. cardboard) 1111", 4)).toEqual([{ name: "cardboard", count: 4 }]);
  });

  it("gives the text reader every write-in row when the handwriting readers read, a number in it or not", () => {
    expect(readsWords({ writeIn: {}, hasValue: false, rowCut: {} })).toBe(true); // "duct tape 1, confetti 100", nothing in the box
    expect(readsWords({ writeIn: {}, hasValue: true })).toBe(true);
    expect(readsWords({ writeIn: {}, hasValue: false })).toBe(false);
    expect(readsWords({ hasValue: true, rowCut: {} })).toBe(false);
  });
});

describe("hasOwnWord", () => {
  it("finds what a volunteer wrote in an ordinary row", () => {
    for (const t of ["Fragments entire work", "Diapers Med patch I", "Toothpicks / Floss ribbon", "Plastic Bottles 3 gbss bottles", "Rope Does thread round?\n1 yard = 1 piece"]) expect(hasOwnWord(t), t).toBe(true);
  });

  it("does not take the card's own print for it, misread or cut at the edge, nor strokes", () => {
    for (const t of ["", "Plastic Food Wrappers", "Large Foam\nFragments\nlarger than a dime", "Tampons / Applicaters", "ubber & Latex TOTAL", "Cigar Tips lll HH", "```markdown\nOther (write-in):\n```", "$\\textcircled{1}$ Wipes"]) expect(hasOwnWord(t), t).toBe(false);
  });
});
