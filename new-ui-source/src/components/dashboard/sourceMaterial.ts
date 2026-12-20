// Source material for "Build with AI": a Word / PDF / PowerPoint / text file the author
// attaches. It is read through the same server-side import used by the storyboard
// (importStoryboardDocument -> /api/storyboard/documents/import/:format).
//
// Two things come out of it: the blocks (headings, text, tables, lists, pictures), which go to
// Samaritan so the course is created from the whole file, and a plain-text version used only to
// draft the objectives. Nothing is stored here.

import { importStoryboardDocument, type ImportFormat } from "@/api/adaptAuthoring";
import { isDefaultSchemaTitle } from "@/components/storyboard/placeholderTitles";
import { friendlyFileError } from "@/components/samaritan/friendlyError";
import { findSourceImages, type FoundImages, type SkippedImage, type SourceImage } from "./sourceImages";

export interface SourceFile {
  // Identifies one attachment, so a late response is matched to ITS entry and never
  // to another file that happens to share the name.
  id?: string;
  // name + size + modified time: the same file attached twice has the same key.
  key?: string;
  name: string;
  status: "reading" | "ready" | "error";
  text: string;
  error?: string;
  // Pictures found in the file that Samaritan may place, and those that could not be used.
  images?: SourceImage[];
  skippedImages?: SkippedImage[];
  // True when the file is mostly pictures: it has pictures to place but too little text to base a course on.
  mostlyPictures?: boolean;
  // The whole file as blocks, pictures reduced to a number (the picture itself stays in the browser).
  blocks?: unknown[];
  // Every heading of the file, so the objectives reflect all of it even when `text` is clipped.
  outline?: string;
}

// Bounds only the text used to draft the objectives. The course itself is created from the
// whole file (see `blocks`), so the file's size does not limit it.
export const MAX_SOURCE_CHARS = 12000;
const MAX_OUTLINE_CHARS = 4000;

// There is no size limit in the wizard: the server's own upload limit applies, as it does in the storyboard.
// One file only.
export const MAX_SOURCE_FILES = 1;

// Below this much real text (after scaffolding is dropped) a file is treated as having
// no readable content, which is what a scanned, image-only PDF looks like.
export const MIN_SOURCE_CHARS = 100;

const FORMAT_BY_EXT: Record<string, ImportFormat> = { docx: "word", pdf: "pdf", pptx: "pptx" };
// Plain-text files need no server import: the browser reads them directly.
const PLAIN_TEXT_EXT = new Set(["txt", "md"]);
const KIND_BY_FORMAT: Record<ImportFormat, string> = { word: "Word", pdf: "PDF", pptx: "PowerPoint" } as Record<ImportFormat, string>;

// The extensions plus their MIME types, so pickers that filter by type (and not only by
// extension) hide everything else.
export const ACCEPTED_SOURCE_TYPES = [
  ".docx",
  ".pdf",
  ".pptx",
  ".txt",
  ".md",
  "text/plain",
  "text/markdown",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation"
].join(",");

export const SOURCE_LIMITS_HINT = "One file: Word, PowerPoint, PDF, text (.txt) or Markdown (.md)";

function extOf(fileName: string): string {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

export function formatFor(fileName: string): ImportFormat | null {
  return FORMAT_BY_EXT[extOf(fileName)] ?? null;
}

function isSupported(fileName: string): boolean {
  return !!formatFor(fileName) || PLAIN_TEXT_EXT.has(extOf(fileName));
}

export function sourceKey(f: { name: string; size: number; lastModified?: number }): string {
  return `${f.name.toLowerCase()}|${f.size}|${f.lastModified ?? 0}`;
}

/** Why a file cannot be attached, before anything is uploaded; null when it can. */
export function validateSourceFile(file: { name: string; size: number }): string | null {
  if (!isSupported(file.name)) {
    return `"${file.name}" isn't a supported file type. Attach a Word (.docx), PowerPoint (.pptx), PDF, text (.txt) or Markdown (.md) file.`;
  }
  if (file.size === 0) return `"${file.name}" is empty.`;
  return null;
}

// Inline content is an array of runs, or - for a table - an object holding rows
// of cells, each cell being inline content (or a { content } wrapper). Walk all
// of those shapes recursively so table text reaches the prompt too.
function inlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(inlineText).join("");
  if (!content || typeof content !== "object") return "";
  const node = content as { text?: unknown; content?: unknown; rows?: unknown };
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.rows)) {
    return node.rows
      .map((row) => {
        const cells = (row as { cells?: unknown }).cells;
        return Array.isArray(cells) ? cells.map(inlineText).join(" | ") : inlineText(row);
      })
      .join("\n");
  }
  return inlineText(node.content);
}

export function blocksToPlainText(blocks: unknown[], depth = 0, found?: FoundImages): string {
  const lines: string[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: string; props?: { level?: number }; content?: unknown; children?: unknown[] };
    const marker = found?.markers.get(block);
    if (marker) {
      lines.push(marker);
      continue;
    }
    // An image's file name ("Chart.Png") is not text the author wrote.
    if (found?.captionBlocks.has(block)) continue;
    const text = inlineText(b.content).trim();
    // The importer scaffolds a document with no text (a scanned PDF, for one) with
    // placeholder headings ("New Section", "New Content"). Those are not the author's words.
    const scaffold = b.type === "heading" && isDefaultSchemaTitle(text);
    if (text && !scaffold) lines.push(b.type === "heading" ? `${"#".repeat(Math.min(b.props?.level ?? 1, 3))} ${text}` : text);
    if (Array.isArray(b.children) && b.children.length) lines.push(blocksToPlainText(b.children, depth + 1, found));
  }
  return lines.filter(Boolean).join("\n");
}

/** How much real text a file yielded, ignoring whitespace and markdown heading marks. */
export function meaningfulLength(text: string): number {
  return text.replace(/^#+\s/gm, "").replace(/\s+/g, "").length;
}

type Run = { type: "text"; text: string; styles: Record<string, never> };
const run = (text: string): Run[] => [{ type: "text", text, styles: {} }];

/** A .txt or .md file as the same kind of blocks the importer returns for the other formats. */
export function textToBlocks(text: string, markdown: boolean): unknown[] {
  const blocks: unknown[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "paragraph", content: run(paragraph.join(" ")), children: [] });
    paragraph = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = markdown ? /^(#{1,6})\s+(.*)$/.exec(line) : null;
    const bullet = markdown ? /^[-*+]\s+(.*)$/.exec(line) : null;
    const numbered = markdown ? /^\d+[.)]\s+(.*)$/.exec(line) : null;
    if (heading) {
      flush();
      blocks.push({ type: "heading", props: { level: heading[1].length }, content: run(heading[2]), children: [] });
    } else if (bullet) {
      flush();
      blocks.push({ type: "bulletListItem", content: run(bullet[1]), children: [] });
    } else if (numbered) {
      flush();
      blocks.push({ type: "numberedListItem", content: run(numbered[1]), children: [] });
    } else if (markdown) {
      paragraph.push(line);
    } else {
      // Plain text: a line break is the author's, so each line is its own paragraph.
      flush();
      blocks.push({ type: "paragraph", content: run(line), children: [] });
    }
  }
  flush();
  return blocks;
}

type AnyBlock = { type?: string; props?: Record<string, unknown>; content?: unknown; children?: unknown[] };

/**
 * The blocks as Samaritan receives them: the same, with each usable picture reduced to its number
 * (the picture stays in the browser) and the file-name paragraphs that only caption a picture left out.
 */
export function slimSourceBlocks(blocks: unknown[], found?: FoundImages): unknown[] {
  const entryOf = (block: object) => (found?.markers.get(block) ? /\[Image (\d+)/.exec(found.markers.get(block)!) : null);
  const walk = (list: unknown[]): unknown[] =>
    list.flatMap((raw): unknown[] => {
      if (!raw || typeof raw !== "object") return [];
      const block = raw as AnyBlock;
      if (found?.captionBlocks.has(block)) return [];
      const ref = entryOf(block);
      if (block.type === "sbComponent" && block.props?.kind === "image") {
        let alt = "";
        try {
          alt = (JSON.parse(String(block.props.data ?? "{}")) as { image?: { alt?: string } }).image?.alt ?? "";
        } catch {
          /* no alt text */
        }
        const imageAlt = ref ? (/\[Image \d+: (.*)\]$/.exec(found!.markers.get(block)!)?.[1] ?? alt) : alt;
        const image = ref ? { alt: imageAlt, ref: Number(ref[1]) } : { alt: imageAlt };
        return [{ ...block, props: { ...block.props, data: JSON.stringify({ image }) } }];
      }
      const children = Array.isArray(block.children) && block.children.length ? walk(block.children) : block.children;
      return [{ ...block, children }];
    });
  return walk(blocks);
}

/** The headings of the whole file, indented by level. */
export function outlineOf(blocks: unknown[]): string {
  const lines: string[] = [];
  const visit = (list: unknown[]) => {
    for (const raw of list) {
      const b = raw as AnyBlock | null;
      if (!b || typeof b !== "object") continue;
      if (b.type === "heading") {
        const text = inlineText(b.content).trim();
        const level = Math.min(Number((b.props as { level?: number } | undefined)?.level ?? 1), 4);
        if (text && !isDefaultSchemaTitle(text)) lines.push(`${"  ".repeat(level - 1)}- ${text}`);
      }
      if (Array.isArray(b.children)) visit(b.children);
    }
  };
  visit(blocks);
  return lines.join("\n").slice(0, MAX_OUTLINE_CHARS);
}

export async function readSourceFile(file: File): Promise<SourceFile> {
  const key = sourceKey(file);
  const invalid = validateSourceFile(file);
  if (invalid) return { name: file.name, key, status: "error", text: "", error: invalid };
  const format = formatFor(file.name);
  try {
    const raw = format ? undefined : await file.text();
    const blocks = format ? (await importStoryboardDocument(format, file)).blocks ?? [] : textToBlocks(raw ?? "", extOf(file.name) === "md");
    const found = format ? findSourceImages(blocks) : undefined;
    const text = format ? blocksToPlainText(blocks, 0, found) : (raw ?? "").trim();
    const images = found?.images ?? [];
    const skippedImages = found?.skipped ?? [];
    // Markers like [Image 3] are not words: they only count when pictures can be used.
    const words = text.replace(/\[Image \d+[^\]]*\]/g, "");
    if (meaningfulLength(words) < MIN_SOURCE_CHARS && !images.length) {
      const scanned = format === "pdf" ? " If it is a scanned PDF, its pages are images and can't be read. Attach a text-based version instead." : "";
      return { name: file.name, key, status: "error", text: "", error: `No readable text found in this file.${scanned}` };
    }
    return {
      name: file.name,
      key,
      status: "ready",
      text,
      images,
      skippedImages,
      mostlyPictures: images.length > 0 && meaningfulLength(words) < MIN_SOURCE_CHARS,
      blocks: slimSourceBlocks(blocks, found),
      outline: outlineOf(blocks)
    };
  } catch (err) {
    console.warn("[build-with-ai] source file could not be read:", err);
    return { name: file.name, key, status: "error", text: "", error: friendlyFileError(err, format ? KIND_BY_FORMAT[format] : "text") };
  }
}

// Splits the character budget evenly across the files so one large document
// cannot crowd out the others.
export function composeSourceText(files: SourceFile[]): { text: string; truncated: boolean } {
  const ready = files.filter((f) => f.status === "ready");
  if (!ready.length) return { text: "", truncated: false };
  const budget = Math.floor(MAX_SOURCE_CHARS / ready.length);
  let truncated = false;
  const parts = ready.map((f) => {
    const clipped = f.text.length > budget;
    if (clipped) truncated = true;
    const outline = clipped && f.outline ? `\n\n[Headings of the whole file]\n${f.outline}` : "";
    return `--- ${f.name} ---\n${clipped ? f.text.slice(0, budget) : f.text}${outline}`;
  });
  return { text: parts.join("\n\n"), truncated };
}
