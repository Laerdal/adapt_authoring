import type { ReactNode } from "react";

// Single source of truth for the app's checkbox look: the Life Checkbox (Figma Lib. Life Master › Checkbox, size S).
// A hidden native <input> (real keyboard/a11y semantics) drives a Life-styled box — never the browser's native
// appearance. Styles live in life-components.css (.life-cb).

const CHECK = (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/** The Life checkbox visual. Hover / pressed come from the surrounding <label>; a sibling <input> (if any) drives the
 *  invalid / disabled / focus states. Only layout utilities (self-*, order-*) in className are honoured. */
export function CheckboxIndicator({ checked, className }: { checked: boolean; className?: string }) {
  const layout = (className ?? "").split(/\s+/).filter((token) => /^(self-|order-)/.test(token));
  return (
    <span aria-hidden="true" className={["life-cb", checked ? "is-checked" : "", ...layout].filter(Boolean).join(" ")}>
      <span className="life-cb__box">{checked && CHECK}</span>
    </span>
  );
}

export default function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  invalid = false,
  ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <label className={className ?? `flex items-start gap-3 py-2 px-2 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
        onChange={(event) => onChange(event.target.checked)}
        className="sr-only peer"
      />
      <CheckboxIndicator checked={checked} />
      {label && (
        <span className={`text-sm leading-snug ${disabled ? "text-[var(--life-neutral-300)]" : "text-[var(--life-neutral-700)]"}`}>{label}</span>
      )}
    </label>
  );
}
