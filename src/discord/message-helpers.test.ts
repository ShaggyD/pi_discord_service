import { describe, expect, it } from "vitest";
import { splitDiscordMessage } from "./message-helpers.js";

describe("splitDiscordMessage", () => {
  it("returns a single chunk for short text", () => {
    expect(splitDiscordMessage("hello")).toEqual(["hello"]);
  });

  it("splits long text into multiple chunks", () => {
    const long = Array.from({ length: 3000 }).map((_, i) => (i % 80 === 0 ? "\n" : "x")).join("");
    const chunks = splitDiscordMessage(long, 500);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
    expect(chunks.join("").replace(/\s+/g, "").length).toBeGreaterThan(2000);
  });
});
