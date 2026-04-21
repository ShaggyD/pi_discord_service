import { describe, expect, it } from "vitest";
import { formatForDiscord } from "./discord-format.js";

describe("formatForDiscord", () => {
  it("strips ANSI escapes and normalizes spacing", () => {
    const input = "\x1b[31mhello\x1b[0m\r\n\tworld\n\n\nnext";
    expect(formatForDiscord(input)).toBe("hello\n  world\n\nnext");
  });

  it("returns placeholder for empty content", () => {
    expect(formatForDiscord("   \n\n")).toBe("(no output)");
  });

  it("balances odd markdown fences", () => {
    const out = formatForDiscord("```ts\nconst a = 1;");
    expect(out.endsWith("\n\n```")).toBe(true);
  });
});
