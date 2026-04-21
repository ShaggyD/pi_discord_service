import { z } from "zod";

const SuggestionSchema = z.object({
  question: z.string().min(1).max(300),
  kind: z.enum(["yes_no", "single_choice"]),
  options: z.array(z.string().min(1).max(80)).max(10).default([]),
  allowCustom: z.boolean().default(true),
});

export type UISuggestion = z.infer<typeof SuggestionSchema>;

export function extractUiSuggestion(text: string): { cleanText: string; suggestion?: UISuggestion } {
  const regex = /```ui-prompt\s*([\s\S]*?)```/gi;
  const matches = [...text.matchAll(regex)];
  if (matches.length === 0) {
    return { cleanText: text };
  }

  const last = matches[matches.length - 1];
  const rawJson = last[1]?.trim();
  if (!rawJson) {
    return { cleanText: text.replace(last[0], "").trim() };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    return { cleanText: text };
  }

  const parsed = SuggestionSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { cleanText: text };
  }

  const suggestion = normalizeSuggestion(parsed.data);
  const cleanText = text.replace(last[0], "").trim();
  return { cleanText, suggestion };
}

function normalizeSuggestion(suggestion: UISuggestion): UISuggestion {
  if (suggestion.kind === "yes_no") {
    return {
      ...suggestion,
      options: ["Yes", "No"],
    };
  }

  if (suggestion.options.length === 0) {
    return {
      ...suggestion,
      options: ["Option 1", "Option 2"],
    };
  }

  return suggestion;
}
