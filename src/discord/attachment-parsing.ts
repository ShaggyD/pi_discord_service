import ExcelJS from "exceljs";
import mammoth from "mammoth";
import pdfParse from "pdf-parse";
import type { Message } from "discord.js";
import type { EventLog } from "../event-log.js";
import type { InlineFileAttachment, InlineImageAttachment } from "../pi-session/attachments.js";
import {
  isLikelyTextFile,
  parseCsvAttachment,
  renderTabularSummary,
  truncateAttachmentContent,
} from "./attachment-text-utils.js";

export interface ParsedDiscordAttachments {
  inlineImages: InlineImageAttachment[];
  inlineFiles: InlineFileAttachment[];
}

interface AttachmentParsingDeps {
  eventLog: Pick<EventLog, "warn">;
  fetchImpl?: typeof fetch;
}

export class DiscordAttachmentParser {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: AttachmentParsingDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async extractFromMessage(message: Message): Promise<ParsedDiscordAttachments> {
    const inlineImages: InlineImageAttachment[] = [];
    const inlineFiles: InlineFileAttachment[] = [];

    for (const attachment of message.attachments.values()) {
      try {
        const response = await this.fetchImpl(attachment.url);
        if (!response.ok) {
          this.deps.eventLog.warn(`Failed to fetch attachment ${attachment.name ?? attachment.id}: ${response.status}`);
          continue;
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        const mediaType = (attachment.contentType ?? "").toLowerCase();
        const name = attachment.name ?? attachment.id;

        if (this.isSupportedImage(mediaType, name)) {
          inlineImages.push({
            name,
            mediaType: this.normalizeImageMediaType(mediaType, name),
            base64Data: buffer.toString("base64"),
          });
          continue;
        }

        if (this.isCsvFile(mediaType, name)) {
          inlineFiles.push({
            name,
            content: truncateAttachmentContent(parseCsvAttachment(name, buffer)),
          });
          continue;
        }

        if (this.isXlsxFile(mediaType, name)) {
          inlineFiles.push({
            name,
            content: truncateAttachmentContent(await this.parseXlsxAttachment(name, buffer)),
          });
          continue;
        }

        if (this.isDocxFile(mediaType, name)) {
          const text = await this.parseDocxAttachment(name, buffer);
          if (text) {
            inlineFiles.push({
              name,
              content: truncateAttachmentContent(text),
            });
          }
          continue;
        }

        if (this.isPdfFile(mediaType, name)) {
          const parsed = await pdfParse(buffer);
          const text = (parsed.text ?? "").trim();
          if (text) {
            inlineFiles.push({
              name,
              content: truncateAttachmentContent(text),
            });
          }
          continue;
        }

        if (isLikelyTextFile(mediaType, name)) {
          const text = buffer.toString("utf8");
          inlineFiles.push({
            name,
            content: truncateAttachmentContent(text),
          });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.deps.eventLog.warn(`Attachment parse failed (${attachment.name ?? attachment.id}): ${msg}`);
      }
    }

    return { inlineImages, inlineFiles };
  }

  private isSupportedImage(contentType: string, fileName: string): boolean {
    if (contentType.startsWith("image/")) {
      return ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"].includes(contentType);
    }
    const lower = fileName.toLowerCase();
    return [".png", ".jpg", ".jpeg", ".gif", ".webp"].some((ext) => lower.endsWith(ext));
  }

  private normalizeImageMediaType(contentType: string, fileName: string): string {
    if (contentType === "image/jpg") return "image/jpeg";
    if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(contentType)) {
      return contentType;
    }

    const lower = fileName.toLowerCase();
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".gif")) return "image/gif";
    if (lower.endsWith(".webp")) return "image/webp";
    return "image/png";
  }

  private isCsvFile(contentType: string, fileName: string): boolean {
    return contentType === "text/csv" || fileName.toLowerCase().endsWith(".csv");
  }

  private isXlsxFile(contentType: string, fileName: string): boolean {
    return contentType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      || fileName.toLowerCase().endsWith(".xlsx");
  }

  private isDocxFile(contentType: string, fileName: string): boolean {
    return contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      || fileName.toLowerCase().endsWith(".docx");
  }

  private isPdfFile(contentType: string, fileName: string): boolean {
    return contentType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");
  }

  private async parseXlsxAttachment(name: string, buffer: Buffer): Promise<string> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as any);

    const worksheetNames = workbook.worksheets.map((w) => w.name);
    const sections: string[] = [`XLSX file: ${name}`, `Sheets: ${worksheetNames.join(", ") || "(none)"}`];

    for (const worksheet of workbook.worksheets.slice(0, 5)) {
      const rows: string[][] = [];
      worksheet.eachRow({ includeEmpty: false }, (row) => {
        const values = row.values as Array<string | number | boolean | Date | null | undefined>;
        const normalized = values
          .slice(1)
          .map((v) => (v == null ? "" : v instanceof Date ? v.toISOString() : String(v)));
        rows.push(normalized);
      });
      sections.push(renderTabularSummary(`Sheet: ${worksheet.name}`, rows));
    }

    if (workbook.worksheets.length > 5) {
      sections.push(`[${workbook.worksheets.length - 5} additional sheet(s) omitted]`);
    }

    return sections.join("\n\n");
  }

  private async parseDocxAttachment(name: string, buffer: Buffer): Promise<string> {
    const parsed = await mammoth.extractRawText({ buffer });
    const text = (parsed.value ?? "").trim();
    if (!text) {
      return `DOCX file: ${name}\nNo extractable text found.`;
    }

    return `DOCX file: ${name}\n\n${text}`;
  }
}
