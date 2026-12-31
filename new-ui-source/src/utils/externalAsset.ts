// Validation for externally hosted assets (images, video, audio, ...) that
// authors paste into Studio instead of uploading.
//
// Two levels:
//  1. validateExternalAssetUrl  - instant syntax check.
//  2. verifyExternalAsset       - syntax check + for images, actually loads the
//                                 address in the browser to confirm it is a real,
//                                 reachable image (fetch/HEAD would be blocked by CORS).
// Both return a user-facing error message, or null when the value is fine.

export type ExternalAssetKind = "image" | "video" | "audio" | "h5p" | "other";

/** Largest inline (data:) image accepted; bigger images bloat the course JSON. */
export const MAX_DATA_IMAGE_BYTES = 200 * 1024;

const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/]+={0,2})$/i;

const IMAGE_LOAD_TIMEOUT_MS = 10000;

function describeKind(kind: ExternalAssetKind): string {
  switch (kind) {
    case "video": return "video";
    case "audio": return "audio file";
    case "h5p": return "H5P file";
    case "other": return "file";
    default: return "image";
  }
}

export function isDataImageUrl(value: string): boolean {
  return DATA_IMAGE_RE.test(value.replace(/\s+/g, ""));
}

/**
 * Syntax-only check. Blank values are considered valid (callers treat blank as
 * "clear the asset").
 */
export function validateExternalAssetUrl(raw: string, kind: ExternalAssetKind = "image"): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const label = describeKind(kind);

  if (/^data:/i.test(value)) {
    if (kind !== "image") {
      return `Inline (data:) addresses can only be used for images. Enter an http:// or https:// address for the ${label}.`;
    }
    const compact = value.replace(/\s+/g, "");
    const match = DATA_IMAGE_RE.exec(compact);
    if (!match) {
      return "This inline image is not supported. Use a PNG, JPEG, GIF or WebP image encoded as base64 (data:image/…;base64,…).";
    }
    const base64 = match[2];
    const bytes = Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    if (bytes > MAX_DATA_IMAGE_BYTES) {
      return `This inline image is too large (${Math.round(bytes / 1024)} KB). Inline images must be ${Math.round(MAX_DATA_IMAGE_BYTES / 1024)} KB or smaller — upload larger images as an asset instead.`;
    }
    return null;
  }

  if (/\s/.test(value)) {
    return `The ${label} address must not contain spaces.`;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return `"${value.length > 60 ? `${value.slice(0, 60)}…` : value}" is not a valid address. Enter a full URL starting with http:// or https://.`;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `Only http:// and https:// addresses are supported for the ${label}.`;
  }
  if (!parsed.hostname) {
    return `The ${label} address is missing a host name.`;
  }
  return null;
}

/** Resolves true when the browser can load `url` as an image. */
export function checkImageLoads(url: string, timeoutMs: number = IMAGE_LOAD_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    img.onload = () => finish(img.naturalWidth > 0 || img.width > 0);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

/**
 * Full check used when saving: syntax, then (for images) a real load test.
 * Returns an error message or null.
 */
export async function verifyExternalAsset(raw: string, kind: ExternalAssetKind = "image"): Promise<string | null> {
  const syntaxError = validateExternalAssetUrl(raw, kind);
  if (syntaxError) return syntaxError;
  const value = (raw ?? "").trim();
  if (!value || kind !== "image") return null;

  const loads = await checkImageLoads(value.replace(/\s+/g, ""));
  if (!loads) {
    return "This address could not be loaded as an image. It may be broken, unreachable, or not an image. Check the address and try again.";
  }
  return null;
}
