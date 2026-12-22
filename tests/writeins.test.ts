import { describe, expect, it } from "vitest";
import { cleanWriteIn, WRITE_IN_ROWS, writeInItems } from "../src/lib/writeins";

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
});
