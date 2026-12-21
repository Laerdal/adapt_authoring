// Pictures inside an attached source file (a Word chart appendix, for one).
//
// The importer hands them back as image blocks with the picture embedded. They are kept in the
// browser: Samaritan only ever sees a number and a short description (the [Image N] marker in the
// source text), and chooses which section each one belongs with. After the author approves the plan,
// attachSourceImages uploads the chosen pictures to the asset library and fills the empty Graphic
// components the plan created. Nothing is stored for a plan that is cancelled.

import { apiClient } from "@/api/client";
import { linkContentAsset, uploadAsset, type Asset } from "@/api/adaptAuthoring";

// The wizard sets no limit on the file, but one picture is limited so an upload stays quick and reliable.
export const MAX_IMAGE_MB = 5;
// Keeps the plan reviewable: every picture is one more change to check before approving.
export const MAX_SOURCE_IMAGES = 20;

const USABLE_MIME: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export interface SourceImage {
  /** The number Samaritan refers to ([Image 3]). Only usable pictures are numbered. */
  ref: number;
  alt: string;
  dataUrl: string;
  mime: string;
  bytes: number;
}

export interface SkippedImage {
  label: string;
  reason: string;
}

export interface FoundImages {
  images: SourceImage[];
  skipped: SkippedImage[];
  /** image block -> the marker line shown to Samaritan in the source text */
  markers: Map<object, string>;
  /** paragraph blocks that are only an image's file name, which is not text */
  captionBlocks: Set<object>;
}

type Block = { id?: string; type?: string; props?: { kind?: string; data?: string; level?: number }; content?: unknown; children?: unknown[] };

const FILE_NAME_CAPTION = /\.(png|jpe?g|gif|svg|webp|bmp|tiff?)$/i;

const plain = (content: unknown): string =>
  Array.isArray(content) ? content.map((c) => (c && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("").trim() : "";

/** "Delta Cloud - Source Articles.Png" -> "Delta Cloud - Source Articles" */
export function captionLabel(text: string): string {
  return text.replace(FILE_NAME_CAPTION, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
}

function parseImage(block: Block): { dataUrl: string; alt: string } | null {
  if (block.type !== "sbComponent" || block.props?.kind !== "image") return null;
  try {
    const data = JSON.parse(block.props.data ?? "{}") as { image?: { link?: string; alt?: string } };
    const link = data.image?.link ?? "";
    return link ? { dataUrl: link, alt: (data.image?.alt ?? "").trim() } : null;
  } catch {
    return null;
  }
}

function describeDataUrl(dataUrl: string): { mime: string; bytes: number } | null {
  const m = /^data:([a-z0-9.+/-]+)(?:;[^,]*)?;base64,(.*)$/is.exec(dataUrl);
  if (!m) return null;
  const b64 = m[2];
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return { mime: m[1].toLowerCase(), bytes: Math.floor((b64.length * 3) / 4) - pad };
}

/** Walks the imported blocks in reading order and sorts the pictures into usable and skipped. */
export function findSourceImages(blocks: unknown[]): FoundImages {
  const found: FoundImages = { images: [], skipped: [], markers: new Map(), captionBlocks: new Set() };
  const entryOf = new Map<object, SourceImage>();
  let heading = "";
  // A file-name paragraph right before a picture is its caption (Word puts them above the chart).
  let pendingCaption = "";
  let position = 0;

  const visit = (list: unknown[]) => {
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const block = raw as Block;
      if (block.type === "heading") {
        const text = plain(block.content);
        if (text) heading = text;
        pendingCaption = "";
      }
      const image = parseImage(block);
      if (image) {
        position += 1;
        const info = describeDataUrl(image.dataUrl);
        const label = `Picture ${position}${heading ? ` under "${heading}"` : ""}`;
        const caption = pendingCaption;
        pendingCaption = "";
        if (!info || !USABLE_MIME[info.mime]) {
          found.skipped.push({ label, reason: `its format (${info?.mime ?? "unknown"}) can't be used` });
        } else if (info.bytes > MAX_IMAGE_MB * 1024 * 1024) {
          found.skipped.push({ label, reason: `it is ${(info.bytes / 1024 / 1024).toFixed(1)} MB and the limit is ${MAX_IMAGE_MB} MB per picture` });
        } else if (found.images.length >= MAX_SOURCE_IMAGES) {
          found.skipped.push({ label, reason: `only the first ${MAX_SOURCE_IMAGES} pictures are used` });
        } else {
          const entry: SourceImage = { ref: found.images.length + 1, alt: image.alt || caption, dataUrl: image.dataUrl, mime: info.mime, bytes: info.bytes };
          found.images.push(entry);
          entryOf.set(block, entry);
        }
        continue;
      }
      if (block.type === "paragraph") {
        const text = plain(block.content);
        if (text && FILE_NAME_CAPTION.test(text)) {
          pendingCaption = captionLabel(text);
          found.captionBlocks.add(block);
        } else if (text) {
          pendingCaption = "";
        }
      }
      if (Array.isArray(block.children)) visit(block.children);
    }
  };
  visit(blocks);

  // Markers are written last, once every caption has given its picture a description.
  entryOf.forEach((entry, block) => found.markers.set(block, `[Image ${entry.ref}${entry.alt ? `: ${entry.alt}` : ""}]`));
  return found;
}

/** The skipped pictures, worded for the review step. */
export function skippedImagesNote(skipped: SkippedImage[]): string {
  if (!skipped.length) return "";
  const lines = skipped.slice(0, 6).map((s) => `${s.label}: ${s.reason}`);
  const more = skipped.length > 6 ? `, and ${skipped.length - 6} more` : "";
  return `${skipped.length} picture${skipped.length === 1 ? " was" : "s were"} not used and need to be added by hand (${lines.join("; ")}${more}).`;
}

function dataUrlToFile(image: SourceImage, name: string): File {
  const b64 = image.dataUrl.slice(image.dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: image.mime });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "image";

export interface PlacedImage {
  /** the Graphic component Samaritan created for this picture */
  componentId: string;
  image: SourceImage;
}

export interface AttachOutcome {
  added: number;
  failed: Array<{ label: string; reason: string }>;
}

/**
 * Uploads each placed picture to the asset library and fills in its Graphic component.
 * One picture failing never stops the others; failures are returned so the author can add them by hand.
 */
export async function attachSourceImages(courseId: string, placed: PlacedImage[]): Promise<AttachOutcome> {
  const outcome: AttachOutcome = { added: 0, failed: [] };
  for (const p of placed) {
    const label = p.image.alt ? `"${p.image.alt}"` : `Image ${p.image.ref}`;
    try {
      const ext = USABLE_MIME[p.image.mime] ?? "png";
      const file = dataUrlToFile(p.image, `${slug(p.image.alt)}-${p.image.ref}.${ext}`);
      // The asset library requires a description, so one is always given.
      const assetId = await uploadAsset(file, p.image.alt || file.name, { description: p.image.alt || "Picture from an attached source file" });
      const asset = await apiClient.get<Asset>(`/api/asset/${assetId}`);
      const filename = asset.filename || file.name;
      const link = `course/assets/${filename}`;
      // The component was created with its Graphic fields; read it back so nothing else in
      // `properties` is lost when the whole object is written.
      const current = await apiClient.get<{ _parentId?: string; properties?: Record<string, unknown> }>(`/api/content/component/${p.componentId}`);
      const graphic = { ...((current.properties?._graphic as Record<string, unknown>) ?? {}), src: link, large: link, small: link, alt: p.image.alt };
      await apiClient.put(`/api/content/component/${p.componentId}`, { properties: { ...(current.properties ?? {}), _graphic: graphic } });
      await linkContentAsset(courseId, "component", p.componentId, current._parentId ?? "", filename, assetId);
      outcome.added += 1;
    } catch (err) {
      console.warn("[build-with-ai] could not attach a source image:", err);
      outcome.failed.push({ label, reason: "it could not be uploaded" });
    }
  }
  return outcome;
}
