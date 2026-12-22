// Client-side validation for the PWA "App details" step (name + icon). The server re-validates everything
// (400 PWA_BAD_APP_NAME / PWA_ICON_INVALID); these checks only give the author early, inline feedback.
// Pure functions are unit tested; the two browser helpers at the bottom (FileReader / Image) are not.

export const PWA_APP_NAME_MAX = 45;
export const PWA_ICON_MAX_BYTES = 2 * 1024 * 1024;
export const PWA_ICON_MIN_SIZE = 192;
export const PWA_ICON_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export function validatePwaAppName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter an app name.";
  if (trimmed.length > PWA_APP_NAME_MAX) return `Use ${PWA_APP_NAME_MAX} characters or fewer.`;
  return null;
}

/** Type + size check on the chosen file, before it is read. */
export function validatePwaIconFile(type: string, size: number): string | null {
  if (!(PWA_ICON_TYPES as readonly string[]).includes(type)) return "Use a PNG, JPEG or WebP image.";
  if (size > PWA_ICON_MAX_BYTES) return "The image is larger than 2 MB. Choose a smaller file.";
  return null;
}

/** Square and at least 192 px, checked once the image has been decoded. */
export function validatePwaIconDimensions(width: number, height: number): string | null {
  if (!width || !height) return "The image could not be read. Try a different file.";
  if (width !== height) return `The image must be square (this one is ${width} × ${height} px).`;
  if (width < PWA_ICON_MIN_SIZE) return `The image must be at least ${PWA_ICON_MIN_SIZE} × ${PWA_ICON_MIN_SIZE} px (this one is ${width} px).`;
  return null;
}

/** First letter shown on the default icon tile. */
export function defaultIconInitial(name: string): string {
  return (name.trim().charAt(0) || "A").toUpperCase();
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The image could not be read. Try a different file."));
    reader.readAsDataURL(file);
  });
}

export function loadImageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("The image could not be read. Try a different file."));
    image.src = dataUrl;
  });
}

/** navigator.clipboard when available (secure contexts), otherwise a hidden-textarea execCommand fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
