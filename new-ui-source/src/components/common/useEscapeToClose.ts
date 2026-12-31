import { useEffect, useRef, type RefObject } from "react";

/**
 * Closes a dropdown / popover menu when Escape is pressed.
 *
 * - Listens in the capture phase and stops the event, so an open menu consumes
 *   the key press and a surrounding dialog / drawer does not also close.
 * - Returns focus to the element that was focused when the menu opened (or to
 *   `triggerRef` when given), so keyboard users keep their place.
 *
 * Pass `open` as true while any menu handled by `onClose` is showing.
 */
export function useEscapeToClose(
  open: boolean,
  onClose: () => void,
  triggerRef?: RefObject<HTMLElement | null>,
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCloseRef.current();
      const target = triggerRef?.current ?? opener;
      if (target && target.isConnected && typeof target.focus === "function") {
        target.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
    // triggerRef is a stable ref object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
