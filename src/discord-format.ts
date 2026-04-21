const ANSI_REGEX = /\x1B\[[0-?]*[ -/]*[@-~]/g;

/**
 * Normalize assistant output for Discord rendering.
 * Keeps markdown, strips terminal artifacts, and smooths spacing.
 */
export function formatForDiscord(text: string): string {
  const cleaned = text
    .replace(ANSI_REGEX, "")
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) return "(no output)";

  // Ensure fenced blocks are balanced so Discord renders predictably.
  const fenceCount = (cleaned.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    return `${cleaned}\n\n\`\`\``;
  }

  return cleaned;
}
