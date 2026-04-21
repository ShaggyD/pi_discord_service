import { describe, expect, it } from "vitest";
import { extractUiSuggestion } from "./ui-suggestions.js";

describe("extractUiSuggestion", () => {
  it("returns original text when no suggestion block exists", () => {
    const res = extractUiSuggestion("hello world");
    expect(res.cleanText).toBe("hello world");
    expect(res.suggestion).toBeUndefined();
  });

  it("normalizes yes_no options", () => {
    const text = [
      "Please choose:",
      "```ui-prompt",
      JSON.stringify({ question: "Continue?", kind: "yes_no", options: ["a"] }),
      "```",
    ].join("\n");

    const res = extractUiSuggestion(text);
    expect(res.cleanText).toBe("Please choose:");
    expect(res.suggestion?.kind).toBe("yes_no");
    expect(res.suggestion?.options).toEqual(["Yes", "No"]);
  });

  it("fills single_choice default options when empty", () => {
    const text = [
      "Pick one",
      "```ui-prompt",
      JSON.stringify({ question: "Pick", kind: "single_choice", options: [] }),
      "```",
    ].join("\n");

    const res = extractUiSuggestion(text);
    expect(res.suggestion?.kind).toBe("single_choice");
    expect(res.suggestion?.options).toEqual(["Option 1", "Option 2"]);
  });

  it("ignores invalid json block", () => {
    const text = "x\n```ui-prompt\n{bad json}\n```";
    const res = extractUiSuggestion(text);
    expect(res.cleanText).toBe(text);
    expect(res.suggestion).toBeUndefined();
  });
});
