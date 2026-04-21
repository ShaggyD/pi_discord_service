import { describe, expect, it } from "vitest";
import {
  isLikelyTextFile,
  parseCsvAttachment,
  parseCsvRows,
  renderTabularSummary,
  truncateAttachmentContent,
} from "./attachment-text-utils.js";

describe("attachment-text-utils", () => {
  it("detects likely text files", () => {
    expect(isLikelyTextFile("text/plain", "note.bin")).toBe(true);
    expect(isLikelyTextFile("application/octet-stream", "script.ts")).toBe(true);
    expect(isLikelyTextFile("application/octet-stream", "image.png")).toBe(false);
  });

  it("parses quoted CSV rows", () => {
    const rows = parseCsvRows('a,b\n"c,d",e');
    expect(rows).toEqual([
      ["a", "b"],
      ["c,d", "e"],
    ]);
  });

  it("renders summaries and truncates content", () => {
    const summary = renderTabularSummary("Sheet: Test", [["h1", "h2"], ["v1", "v2"]]);
    expect(summary).toContain("rows: 1");
    expect(summary).toContain("headers:");

    const csvSummary = parseCsvAttachment("data.csv", Buffer.from("a,b\n1,2", "utf8"));
    expect(csvSummary).toContain("CSV file: data.csv");

    const long = "x".repeat(60_010);
    expect(truncateAttachmentContent(long)).toContain("[truncated attachment content]");
  });
});
