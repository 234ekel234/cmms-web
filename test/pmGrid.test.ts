import { describe, expect, it } from "vitest";
import { cellKey, gridRows } from "@/lib/pmGrid";

describe("pm grid", () => {
  it("an ordinary checklist keys by question alone and has one row", () => {
    expect(cellKey("q1")).toBe("q1");
    expect(cellKey("q1", null)).toBe("q1");
    expect(gridRows([])).toEqual([{ assetId: null, name: "", required: true }]);
  });

  it("a grid keys by question and asset", () => {
    expect(cellKey("q1", "a1")).not.toBe(cellKey("q1", "a2"));
  });

  it("rows follow the grid, archived ones not required, removed ones kept after", () => {
    const rows = gridRows(
      [
        { assetId: "a1", asset: { name: "FE-01" } },
        { assetId: "a2", asset: { name: "FE-02", archivedAt: "2026-12-01" } },
      ],
      [{ assetId: "a1" }, { assetId: "a9", asset: { id: "a9", name: "FE-09" } }],
    );
    expect(rows.map((r) => [r.name, r.required])).toEqual([["FE-01", true], ["FE-02", false], ["FE-09", false]]);
  });
});
