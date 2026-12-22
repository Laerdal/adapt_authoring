// Pure helpers for keeping keyboard focus inside a modal dialog (no DOM access, so they are unit testable
// in the node-only vitest environment). The dialog component supplies the DOM wiring.

// `summary`: the toggle of a <details> is natively focusable (only the first summary child counts).
export const FOCUSABLE_SELECTOR =
  'a[href], button, input, select, textarea, details > summary:first-of-type, [tabindex]:not([tabindex="-1"])';

/** The few element members isFocusableInDialog needs (keeps the helper testable without a DOM). */
export interface FocusCandidate {
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  closest(selector: string): FocusCandidate | null;
  parentElement: FocusCandidate | null;
  tagName: string;
}

/**
 * Whether a match of FOCUSABLE_SELECTOR can really receive Tab focus: not disabled / aria-hidden, and not hidden
 * inside a collapsed <details> (only the summary of a collapsed details stays focusable).
 */
export function isFocusableInDialog(el: FocusCandidate): boolean {
  if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") return false;
  const closed = el.closest("details:not([open])");
  if (!closed) return true;
  return el.tagName.toUpperCase() === "SUMMARY" && el.parentElement === closed;
}

/**
 * Index to focus on Tab / Shift+Tab, wrapping at both ends. `current` is the index of the focused element
 * within the dialog's focusable elements, or -1 when focus is elsewhere (e.g. on the dialog container itself).
 * Returns -1 when there is nothing to focus.
 */
export function nextFocusIndex(current: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shiftKey ? count - 1 : 0;
  if (shiftKey) return current === 0 ? count - 1 : current - 1;
  return current === count - 1 ? 0 : current + 1;
}

/** True when Tab would leave the dialog and the keydown must be redirected with nextFocusIndex. */
export function tabLeavesDialog(current: number, count: number, shiftKey: boolean): boolean {
  if (count <= 0 || current < 0 || current >= count) return true;
  return shiftKey ? current === 0 : current === count - 1;
}
