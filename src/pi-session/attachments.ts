import fs from "fs-extra";
import path from "node:path";

export interface InlineImageAttachment {
  name: string;
  mediaType: string;
  base64Data: string;
}

export interface InlineFileAttachment {
  name: string;
  content: string;
}

export async function buildPromptWithFiles(
  workspaceCwd: string,
  prompt: string,
  filePaths: string[],
  inlineFiles: InlineFileAttachment[],
): Promise<string> {
  if (filePaths.length === 0 && inlineFiles.length === 0) return prompt;

  const sections: string[] = [prompt, "", "Attached file context:"];

  for (const inputPath of filePaths) {
    const resolved = path.isAbsolute(inputPath) ? inputPath : path.resolve(workspaceCwd, inputPath);
    if (!(await fs.pathExists(resolved))) {
      throw new Error(`File not found: ${inputPath}`);
    }

    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      throw new Error(`Not a regular file: ${inputPath}`);
    }

    const maxBytes = 60_000;
    const raw = await fs.readFile(resolved, "utf8");
    const content = raw.length > maxBytes ? `${raw.slice(0, maxBytes)}\n[truncated]` : raw;

    sections.push(`--- file: ${inputPath} ---`);
    sections.push(content);
  }

  for (const file of inlineFiles) {
    const maxBytes = 60_000;
    const content = file.content.length > maxBytes ? `${file.content.slice(0, maxBytes)}\n[truncated]` : file.content;
    sections.push(`--- discord attachment: ${file.name} ---`);
    sections.push(content);
  }

  return sections.join("\n");
}

export async function buildPromptImages(
  workspaceCwd: string,
  imagePaths: string[],
  inlineImages: InlineImageAttachment[],
): Promise<any[]> {
  const images: any[] = [];
  for (const inputPath of imagePaths) {
    const resolved = path.isAbsolute(inputPath) ? inputPath : path.resolve(workspaceCwd, inputPath);
    if (!(await fs.pathExists(resolved))) {
      throw new Error(`Image not found: ${inputPath}`);
    }

    const data = await fs.readFile(resolved, "base64");
    const mediaType = getMediaType(resolved);
    if (!mediaType) {
      throw new Error(`Unsupported image type: ${inputPath}`);
    }

    images.push({
      type: "image",
      source: {
        type: "base64",
        mediaType,
        data,
      },
    });
  }

  for (const image of inlineImages) {
    images.push({
      type: "image",
      source: {
        type: "base64",
        mediaType: image.mediaType,
        data: image.base64Data,
      },
    });
  }

  return images;
}

function getMediaType(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    default:
      return undefined;
  }
}
