export function truncateAttachmentContent(text: string): string {
  const maxBytes = 60_000;
  if (text.length <= maxBytes) return text;
  return `${text.slice(0, maxBytes)}\n\n[truncated attachment content]`;
}

export function isLikelyTextFile(contentType: string, fileName: string): boolean {
  if (contentType.startsWith("text/")) return true;
  if (["application/json", "application/xml", "application/yaml"].includes(contentType)) return true;

  const lower = fileName.toLowerCase();
  return [
    ".txt", ".md", ".markdown", ".js", ".ts", ".tsx", ".jsx",
    ".py", ".go", ".rs", ".java", ".c", ".cpp", ".h", ".hpp",
    ".json", ".yaml", ".yml", ".xml", ".toml", ".ini", ".sh", ".sql",
  ].some((ext) => lower.endsWith(ext));
}

export function renderTabularSummary(
  label: string,
  rows: string[][],
  opts?: {
    maxRows?: number;
    maxCols?: number;
    maxCellChars?: number;
  },
): string {
  const maxRows = opts?.maxRows ?? 40;
  const maxCols = opts?.maxCols ?? 20;
  const maxCellChars = opts?.maxCellChars ?? 120;

  if (rows.length === 0) {
    return `${label}\n- rows: 0\n- cols: 0`;
  }

  const colCount = Math.max(...rows.map((r) => r.length), 0);
  const header = rows[0] ?? [];
  const body = rows.slice(1, maxRows + 1);

  const fmtCell = (v: string) => {
    const clean = (v ?? "").replace(/\s+/g, " ").trim();
    return clean.length > maxCellChars ? `${clean.slice(0, maxCellChars)}…` : clean;
  };

  const sample = body.slice(0, 8).map((r, i) => {
    const cells = r.slice(0, maxCols).map((c) => `\`${fmtCell(c)}\``).join(" | ");
    return `  ${i + 1}. ${cells}`;
  });

  return [
    label,
    `- rows: ${rows.length - 1}`,
    `- cols: ${colCount}`,
    `- headers: ${header.slice(0, maxCols).map((h) => `\`${fmtCell(h)}\``).join(", ") || "(none)"}`,
    "- sample:",
    ...(sample.length ? sample : ["  (no sample rows)"]),
  ].join("\n");
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (ch === "," && !inQuotes) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }

    cell += ch;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

export function parseCsvAttachment(name: string, buffer: Buffer): string {
  const text = buffer.toString("utf8");
  const rows = parseCsvRows(text);
  return renderTabularSummary(`CSV file: ${name}`, rows);
}
