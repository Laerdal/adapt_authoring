// "Publish for offline learning" dialog — readiness check (step 1) + app details (step 2: editable name + icon)
// → create learner link (step 3: live step list fed by the SSE streams; export, then CDN publish when available) → result.
// Visual language mirrors PublishCourseDialog. The result view always shows the "Not available offline"
// table (even when empty) so authors can see exactly what will not work without a connection.

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { resolvePwaDownloadUrl, type PwaImpact, type PwaIssueTarget } from "../../api/pwaExport";
import { buildReadinessIssues, readinessTotals, type PwaExportState, type PwaReadinessIssue, type PwaStartInput, type PwaStepState } from "../../hooks/usePwaExport";
import { FOCUSABLE_SELECTOR, isFocusableInDialog, nextFocusIndex, tabLeavesDialog } from "../../helpers/focusTrap";
import {
  PWA_APP_NAME_MAX,
  copyTextToClipboard,
  defaultIconInitial,
  loadImageSize,
  readFileAsDataUrl,
  validatePwaAppName,
  validatePwaIconDimensions,
  validatePwaIconFile,
} from "../../helpers/pwaAppDetails";

const IMPACT_CLASS: Record<PwaImpact, string> = {
  high: "bg-[var(--life-color-bg-surface-critical-subtle)] text-[var(--life-color-text-critical)]",
  medium: "bg-[var(--life-color-bg-surface-warning-subtle)] text-[var(--life-color-text-default)]",
  low: "bg-[var(--life-color-bg-surface-hover)] text-[var(--life-color-text-muted)]",
};

// Shared look: Life surface card (radius-xl, subtle border, elevation-sm) and a keyboard focus ring for plain controls.
const CARD = "rounded-[var(--radius-xl)] border border-[var(--life-color-border-subtle)] bg-[var(--life-color-bg-surface-default)] shadow-[var(--elevation-sm)] forced-colors:border-[CanvasText]";
const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--life-primary-400)]";
const PILL = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold leading-4";

function Icon({ children, size = 16, className = "" }: { children: ReactNode; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}
const CheckIcon = (p: { size?: number; className?: string }) => (
  <Icon {...p}>
    <polyline points="20 6 9 17 4 12" />
  </Icon>
);
const AlertIcon = (p: { size?: number; className?: string }) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <line x1="12" y1="16" x2="12.01" y2="16" />
  </Icon>
);
const WarnIcon = (p: { size?: number; className?: string }) => (
  <Icon {...p}>
    <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </Icon>
);
const InfoIcon = (p: { size?: number; className?: string }) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </Icon>
);
const Spinner = ({ size = 16, className = "" }: { size?: number; className?: string }) => (
  <Icon size={size} className={`animate-spin motion-reduce:animate-none ${className}`}>
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
  </Icon>
);

// Decorative offline illustration for the hero (hidden from assistive tech; hidden on narrow widths by the caller).
function OfflineIllustration() {
  return (
    <svg width="132" height="96" viewBox="0 0 132 96" fill="none" aria-hidden="true" focusable="false">
      <rect x="30" y="8" width="56" height="80" rx="10" fill="var(--life-base-white)" stroke="var(--life-primary-300)" strokeWidth="2" />
      <rect x="38" y="20" width="40" height="26" rx="5" fill="var(--life-primary-100)" />
      <rect x="38" y="54" width="28" height="5" rx="2.5" fill="var(--life-primary-200)" />
      <rect x="38" y="64" width="20" height="5" rx="2.5" fill="var(--life-primary-100)" />
      <circle cx="96" cy="56" r="22" fill="var(--life-primary-500)" />
      <path d="M96 44v16m0 0l-7-7m7 7l7-7" stroke="var(--life-base-white)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M86 70h20" stroke="var(--life-base-white)" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="18" cy="24" r="4" fill="var(--life-primary-200)" />
      <circle cx="118" cy="20" r="3" fill="var(--life-primary-300)" />
    </svg>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function StepRow({ step }: { step: PwaStepState }) {
  const progress = step.total ? ` (${step.done ?? 0}/${step.total})` : "";
  return (
    <li className="flex items-start gap-3 py-2" data-step={step.id} data-status={step.status}>
      <span className="mt-0.5 w-5 h-5 shrink-0 flex items-center justify-center">
        {step.status === "done" && <CheckIcon size={16} className="text-[var(--life-positive-500)]" />}
        {step.status === "active" && <Spinner className="text-[var(--life-primary-500)]" />}
        {step.status === "pending" && <span className="w-2 h-2 rounded-full bg-[var(--life-neutral-300)]" />}
      </span>
      <span className="flex flex-col min-w-0">
        <span className={`text-sm ${step.status === "pending" ? "text-[var(--life-color-text-muted)]" : "font-semibold text-[var(--life-color-text-default)]"}`}>
          {step.label}
          {step.status === "active" ? progress : ""}
        </span>
        {step.status === "active" && step.message && (
          <span className="text-xs text-[var(--life-color-text-muted)] truncate">{step.message}</span>
        )}
      </span>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-[var(--life-color-border-subtle)] bg-[var(--life-color-bg-surface-subtle)] px-3 py-2.5">
      <div className="text-xl font-bold leading-6 text-[var(--life-color-text-default)]">{value}</div>
      <div className="text-xs text-[var(--life-color-text-muted)]">{label}</div>
    </div>
  );
}

export default function ExportPwaDialog({
  state,
  courseTitle,
  onConfirm,
  onClose,
  onRecheck,
  onAcknowledge,
  onRetryPublish,
  onGoToIssue,
}: {
  state: PwaExportState;
  courseTitle: string;
  /** Create the learner link / package (step 3) with the author's app details; also used by "Try again". */
  onConfirm: (input?: PwaStartInput) => void;
  onClose: () => void;
  onRecheck?: () => void;
  onAcknowledge?: (value: boolean) => void;
  /** Re-run only the CDN publish of the finished package. */
  onRetryPublish?: () => void;
  /** Open the editor at the content an error points to (the host closes the dialog and navigates). */
  onGoToIssue?: (target: PwaIssueTarget) => void;
}) {
  const phase = state.phase;
  const running = phase === "running";
  const result = state.result;
  const report = result?.report;
  const cdnResult = state.cdnResult;
  const downloadUrl = resolvePwaDownloadUrl(result?.downloadUrl);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isOpen = phase !== null;

  const analysis = state.analysis;
  const issues = useMemo(() => buildReadinessIssues(analysis), [analysis]);
  const errorIssues = issues.filter((i) => i.severity === "error");
  const warningIssues = issues.filter((i) => i.severity === "warning");
  const hasErrors = errorIssues.length > 0;
  const hasWarnings = warningIssues.length > 0;
  // Complete counts from the server (its list is capped); the list may therefore be shorter than these.
  const totals = readinessTotals(analysis, issues);
  const finalIssues = useMemo(() => buildReadinessIssues(report), [report]);
  const finalTotals = readinessTotals(report, finalIssues);
  const checking = phase === "analyzing";
  const checkFailed = phase === "analysis-error";
  const inputsLocked = phase === "running" || phase === "success" || phase === "error" || phase === "publish-error";
  // The app details stay editable after a failed export (so "Try again" can use corrected values).
  const formLocked = phase === "running" || phase === "success" || phase === "publish-error";
  const cdn = state.cdn;
  const cdnAvailable = cdn.state === "available";
  const cdnUnavailable = cdn.state === "unavailable";
  const withLink = !cdnUnavailable;
  // Server reasons end with a full stop; the sentences around them add their own.
  const cdnReasonText = (cdn.state === "unavailable" && cdn.reason ? cdn.reason : "CDN publishing isn't configured").replace(/[.\s]+$/, "");
  const currentStep = inputsLocked ? 3 : 1;

  // App details (step 2) — local form state, reset each time the dialog opens.
  const [appName, setAppName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [iconDataUrl, setIconDataUrl] = useState<string | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);
  const [iconBusy, setIconBusy] = useState(false);
  const [iconInputKey, setIconInputKey] = useState(0);
  const iconSeqRef = useRef(0);
  const [copied, setCopied] = useState<"latest" | "version" | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    iconSeqRef.current += 1;
    setAppName(courseTitle.trim().slice(0, PWA_APP_NAME_MAX));
    setNameTouched(false);
    setIconDataUrl(null);
    setIconError(null);
    setIconBusy(false);
    setIconInputKey((k) => k + 1);
    setCopied(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on open/close, not when the title changes mid-session
  }, [isOpen]);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const nameError = validatePwaAppName(appName);
  const showNameError = (nameTouched || state.reviewError?.code === "PWA_BAD_APP_NAME") && nameError;
  const serverNameError = state.reviewError?.code === "PWA_BAD_APP_NAME" ? state.reviewError.message : null;
  const serverIconError = state.reviewError?.code === "PWA_ICON_INVALID" ? state.reviewError.message : null;
  const serverAckError = state.reviewError?.code === "PWA_WARNINGS_NOT_ACKNOWLEDGED" ? state.reviewError.message : null;
  const otherReviewError = state.reviewError && !serverNameError && !serverIconError && !serverAckError ? state.reviewError.message : null;
  const nameMessage = (showNameError ? nameError : null) ?? serverNameError;
  const iconMessage = iconError ?? serverIconError;

  const canCreate =
    phase === "review" && !hasErrors && (!hasWarnings || state.acknowledged) && !nameError && !iconError && !iconBusy && cdn.state !== "checking";

  async function handleIconChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const seq = ++iconSeqRef.current;
    setIconDataUrl(null);
    setIconError(null);
    if (!file) {
      setIconBusy(false);
      return;
    }
    const fileError = validatePwaIconFile(file.type, file.size);
    if (fileError) {
      setIconBusy(false);
      setIconError(fileError);
      return;
    }
    setIconBusy(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const { width, height } = await loadImageSize(dataUrl);
      if (seq !== iconSeqRef.current) return;
      const dimensionError = validatePwaIconDimensions(width, height);
      if (dimensionError) setIconError(dimensionError);
      else setIconDataUrl(dataUrl);
    } catch (error) {
      if (seq !== iconSeqRef.current) return;
      setIconError(error instanceof Error && error.message ? error.message : "The image could not be read. Try a different file.");
    }
    if (seq === iconSeqRef.current) setIconBusy(false);
  }

  function resetIcon() {
    iconSeqRef.current += 1;
    setIconDataUrl(null);
    setIconError(null);
    setIconBusy(false);
    setIconInputKey((k) => k + 1); // clears the native file input
  }

  function confirm() {
    onConfirm({ appName: appName.trim(), iconDataUrl: iconDataUrl ?? undefined });
  }

  async function copy(which: "latest" | "version", text: string) {
    const ok = await copyTextToClipboard(text);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    setCopied(ok ? which : null);
    if (ok) copiedTimer.current = setTimeout(() => setCopied(null), 4000);
  }

  // Move focus into the dialog when it opens and give it back to the element that opened it (the Publish
  // menu item/button) when it closes.
  useEffect(() => {
    if (!isOpen) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (trigger && trigger.isConnected) trigger.focus();
    };
  }, [isOpen]);

  // Each phase swaps the buttons; if the focused one was removed or disabled, keep focus inside the dialog.
  useEffect(() => {
    const root = dialogRef.current;
    if (root && !root.contains(document.activeElement)) root.focus();
  }, [phase]);

  // aria-modal does not constrain focus by itself: wrap Tab / Shift+Tab inside the dialog.
  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusableInDialog);
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (!tabLeavesDialog(current, items.length, event.shiftKey)) return; // the browser moves focus within the dialog
    event.preventDefault();
    const next = nextFocusIndex(current, items.length, event.shiftKey);
    if (next < 0) root.focus();
    else items[next].focus();
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !running) onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, running]);

  if (!phase) return null;

  const secondaryButton = "life-btn life-btn--secondary w-full sm:w-auto";
  const primaryButton = "life-btn life-btn--primary w-full sm:w-auto";
  const createLabel = withLink ? "Create learner link" : "Create offline package";
  const runningLabel = withLink ? "Creating learner link…" : "Creating package…";

  // Readiness banner (step 1) — one layout for every state; text always accompanies colour and icon.
  let banner: { tone: "neutral" | "critical" | "positive" | "warning"; title: string; body: string };
  if (checking) banner = { tone: "neutral", title: "Checking course…", body: "Running launch checks and finding content that needs internet." };
  else if (checkFailed) banner = { tone: "critical", title: "The check could not be completed", body: state.errorMessage || "Something went wrong while checking the course. Run the check again." };
  else if (hasErrors)
    banner = {
      tone: "critical",
      title: `Fix ${totals.errors} ${totals.errors === 1 ? "error" : "errors"} before publishing`,
      body: "The course can't open in learner preview. Fix the issue, then run the check again.",
    };
  else if (hasWarnings) banner = { tone: "warning", title: "Ready with warnings", body: "The course can open offline. Some optional content still needs internet." };
  else banner = { tone: "positive", title: "No errors or warnings", body: `The course passed the readiness check. You can ${withLink ? "create the learner link" : "create the offline package"}.` };

  const BANNER_CLASS = {
    neutral: "bg-[var(--life-color-bg-surface-subtle)] border-[var(--life-color-border-subtle)]",
    critical: "bg-[var(--life-color-bg-surface-critical-subtle)] border-[var(--life-critical-100)]",
    positive: "bg-[var(--life-color-bg-surface-positive-subtle)] border-[var(--life-positive-100)]",
    warning: "bg-[var(--life-color-bg-surface-warning-subtle)] border-[var(--life-warning-100)]",
  } as const;
  const BANNER_ICON_CLASS = {
    neutral: "bg-[var(--life-primary-100)] text-[var(--life-primary-600)]",
    critical: "bg-[var(--life-critical-100)] text-[var(--life-critical-600)]",
    positive: "bg-[var(--life-positive-100)] text-[var(--life-positive-500)]",
    warning: "bg-[var(--life-warning-100)] text-[var(--life-warning-500)]",
  } as const;
  const bannerIcon = checking ? <Spinner size={16} /> : banner.tone === "critical" ? <AlertIcon /> : banner.tone === "warning" ? <WarnIcon /> : <CheckIcon />;

  const steps = [
    { n: 1, label: "Check readiness" },
    { n: 2, label: "Set app details" },
    { n: 3, label: withLink ? "Create learner link" : "Create package" },
  ];

  function renderIssue(issue: PwaReadinessIssue, index: number) {
    const isError = issue.severity === "error";
    const target = issue.target;
    return (
      <li key={`${issue.severity}-${index}`} data-testid="pwa-issue">
        <div className="rounded-[var(--radius-lg)] border border-[var(--life-color-border-subtle)] bg-[var(--life-color-bg-surface-default)] px-3 py-2.5 flex flex-col gap-1.5">
          <div className="flex items-start gap-2">
            <span
              className={`${PILL} shrink-0 ${isError ? "bg-[var(--life-color-bg-surface-critical-subtle)] text-[var(--life-color-text-critical)]" : "bg-[var(--life-color-bg-surface-warning-subtle)] text-[var(--life-color-text-default)]"}`}
            >
              {isError ? <AlertIcon size={12} /> : <WarnIcon size={12} />}
              {isError ? "Error" : "Warning"}
            </span>
            <span className="min-w-0 flex-1 break-words text-sm font-semibold text-[var(--life-color-text-default)]">{issue.title}</span>
          </div>
          {issue.location && (
            <p className="text-xs text-[var(--life-color-text-muted)] break-words" data-testid="pwa-issue-location">
              <span className="font-semibold text-[var(--life-color-text-default)]">Where: </span>
              {issue.location}
              {issue.more ? <span> (and {issue.more} more {issue.more === 1 ? "place" : "places"})</span> : null}
            </p>
          )}
          {issue.suggestion && (
            <p className="text-xs text-[var(--life-color-text-muted)]">
              <span className="font-semibold text-[var(--life-color-text-default)]">What to do: </span>
              {issue.suggestion}
            </p>
          )}
          {issue.detail && (
            <details className="text-xs text-[var(--life-color-text-muted)]">
              <summary className={`cursor-pointer w-fit rounded-[var(--radius-sm)] ${FOCUS_RING}`}>Technical details</summary>
              <p className="mt-1 break-all max-h-24 overflow-y-auto">{issue.detail}</p>
            </details>
          )}
          {isError && target && onGoToIssue && (
            <div>
              <button type="button" onClick={() => onGoToIssue(target)} className="life-btn life-btn--secondary life-btn--sm" data-testid="pwa-go-to-issue">
                Go to issue
              </button>
            </div>
          )}
        </div>
      </li>
    );
  }

  const downloadIcon = (
    <Icon size={16}>
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </Icon>
  );

  function renderLinkRow(which: "latest" | "version", label: string, url: string, primary: boolean) {
    const isCopied = copied === which;
    const copyLabel = isCopied ? "Copied" : primary ? "Copy learner link" : "Copy this version";
    return (
      <div className="flex flex-col">
        <label htmlFor={`pwa-link-${which}`} className="life-label">
          {label}
        </label>
        <div className="flex items-stretch">
          <input
            id={`pwa-link-${which}`}
            type="text"
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
            className="life-field min-w-0 flex-1 rounded-r-none font-mono text-xs text-ellipsis"
          />
          <button
            type="button"
            onClick={() => copy(which, url)}
            className={`life-btn ${primary ? "life-btn--primary" : "life-btn--secondary"} shrink-0 rounded-l-none ${primary ? "" : "border-l-0"}`}
          >
            {isCopied ? <CheckIcon size={16} /> : null}
            {copyLabel}
          </button>
        </div>
      </div>
    );
  }

  const copiedMessage = copied === "latest" ? "Copied: learner link" : copied === "version" ? "Copied: this version's link" : "";

  const cardHeading = "text-base font-bold leading-6 text-[var(--life-color-text-default)]";
  const cardHint = "text-sm text-[var(--life-color-text-muted)]";
  const fieldError = "flex items-start gap-1.5 text-xs font-medium text-[var(--life-color-text-critical)]";
  const fieldNote = "text-xs text-[var(--life-color-text-muted)]";
  const neutralBadge = "bg-[var(--life-primary-100)] text-[var(--life-primary-700)]";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-3 sm:p-6 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onMouseDown={running ? undefined : onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        className="w-full max-w-4xl max-h-full overflow-hidden rounded-[var(--radius-xl)] bg-[var(--life-color-bg-surface-default)] shadow-[var(--elevation-lg)] border border-[var(--life-color-border-subtle)] flex flex-col outline-none font-[family-name:var(--font-family-primary)]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pwa-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-4 sm:px-6 pt-5 pb-3 shrink-0">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--life-color-text-primary)]">Offline publishing</p>
            <h2 id="pwa-dialog-title" className="mt-0.5 text-xl font-bold leading-7 text-[var(--life-color-text-default)]">
              Publish for offline learning
            </h2>
          </div>
          {!running && (
            <button type="button" onClick={onClose} className="life-icon-btn life-icon-btn--sm shrink-0 -mr-1.5" aria-label="Close">
              <Icon size={16}>
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </Icon>
            </button>
          )}
        </div>

        <nav aria-label="Publishing steps" className="px-4 sm:px-6 pb-4 shrink-0 border-b border-[var(--life-color-border-subtle)]">
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-2">
            {steps.map((step, index) => {
              const current = step.n === currentStep;
              const complete = step.n < currentStep;
              const status = current ? "Current step: " : complete ? "Completed: " : "Upcoming: ";
              return (
                <li key={step.n} className="flex items-center gap-2 text-sm" aria-current={current ? "step" : undefined}>
                  <span
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                      current
                        ? "bg-[var(--life-color-bg-fill-primary)] text-[var(--life-color-text-on-primary)] shadow-[0_0_0_4px_var(--life-primary-100)]"
                        : complete
                          ? "bg-[var(--life-positive-500)] text-[var(--life-color-text-on-primary)]"
                          : `${neutralBadge}`
                    }`}
                    aria-hidden="true"
                  >
                    {complete ? <CheckIcon size={14} /> : step.n}
                  </span>
                  <span className={current ? "font-bold text-[var(--life-color-text-default)]" : "font-medium text-[var(--life-color-text-muted)]"}>
                    <span className="sr-only">{status}</span>
                    {step.label}
                  </span>
                  {index < steps.length - 1 && (
                    <span aria-hidden="true" className={`hidden sm:block h-0.5 w-8 lg:w-14 rounded-full ml-1 ${complete ? "bg-[var(--life-positive-500)]" : "bg-[var(--life-neutral-100)]"}`} />
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="px-4 sm:px-6 py-5 flex-1 min-h-0 overflow-y-auto flex flex-col gap-5">
          {/* Hero */}
          <div className="flex items-center justify-between gap-4 rounded-[var(--radius-xl)] border border-[var(--life-primary-100)] bg-[linear-gradient(135deg,var(--life-primary-050),var(--life-primary-020))] px-4 py-4 sm:px-5">
            <p className="text-sm leading-5 text-[var(--life-color-text-default)] max-w-prose">
              Check your course and create a learner link. Learners can save the course for offline use.
            </p>
            <span className="hidden md:block shrink-0">
              <OfflineIllustration />
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Step 1 — Offline readiness */}
            <section aria-labelledby="pwa-step1-title" className={`${CARD} p-4 sm:p-5 flex flex-col gap-4 min-w-0`}>
              <div>
                <h3 id="pwa-step1-title" className={cardHeading}>
                  Offline readiness
                </h3>
                <p className={cardHint}>Review what learners can access without an internet connection.</p>
              </div>

              <div aria-live="polite" className="flex flex-col gap-3">
                <div
                  className={`flex items-start gap-3 rounded-[var(--radius-lg)] border px-3 py-3 ${BANNER_CLASS[banner.tone]}`}
                  data-readiness={checking ? "checking" : checkFailed ? "check-failed" : hasErrors ? "errors" : hasWarnings ? "warnings" : "ready"}
                >
                  <span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${BANNER_ICON_CLASS[banner.tone]}`}>{bannerIcon}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[var(--life-color-text-default)]">{banner.title}</p>
                    <p className="text-xs text-[var(--life-neutral-700)] break-words">{banner.body}</p>
                  </div>
                </div>

                {phase !== "analyzing" && !checkFailed && !inputsLocked && (
                  <div className="flex flex-wrap gap-2" aria-label="Issue counts">
                    <span className={`${PILL} bg-[var(--life-color-bg-surface-critical-subtle)] text-[var(--life-color-text-critical)]`}>
                      {totals.errors} {totals.errors === 1 ? "error" : "errors"}
                    </span>
                    <span className={`${PILL} bg-[var(--life-color-bg-surface-warning-subtle)] text-[var(--life-color-text-default)]`}>
                      {totals.warnings} {totals.warnings === 1 ? "warning" : "warnings"}
                    </span>
                  </div>
                )}
              </div>

              {phase === "review" && issues.length > 0 && (
                <ul className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-0.5" aria-label="Readiness issues">
                  {issues.map(renderIssue)}
                </ul>
              )}

              {phase === "review" && totals.truncated && (
                <p className="text-xs text-[var(--life-color-text-muted)]" role="status" data-testid="pwa-issues-truncated">
                  Showing the first {issues.length} of {totals.errors + totals.warnings} findings. Fix the ones shown and run the check again to see the rest.
                </p>
              )}

              {phase === "review" && hasWarnings && !hasErrors && (
                <div className="flex flex-col gap-1.5 rounded-[var(--radius-lg)] bg-[var(--life-color-bg-surface-subtle)] border border-[var(--life-color-border-subtle)] p-3">
                  <div className="flex items-start gap-3">
                    {/* Visually-hidden native input (real checkbox semantics) + an explicit indicator, same pattern as
                        components/common/Checkbox.tsx, so the checked state is always drawn. */}
                    <input
                      id="pwa-ack-warnings"
                      type="checkbox"
                      className="sr-only peer"
                      checked={state.acknowledged}
                      aria-describedby={serverAckError ? "pwa-ack-error" : undefined}
                      onChange={(event) => onAcknowledge?.(event.target.checked)}
                    />
                    <label
                      htmlFor="pwa-ack-warnings"
                      aria-hidden="true"
                      className={`mt-0.5 w-5 h-5 shrink-0 rounded-[var(--radius-sm)] border-2 flex items-center justify-center cursor-pointer transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--life-primary-400)] ${
                        state.acknowledged
                          ? "bg-[var(--life-primary-500)] border-[var(--life-primary-500)]"
                          : "bg-white border-[var(--life-neutral-500)] hover:border-[var(--life-primary-500)] hover:bg-[var(--life-primary-050)]"
                      }`}
                    >
                      {state.acknowledged && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </label>
                    <label htmlFor="pwa-ack-warnings" className="text-sm font-semibold text-[var(--life-color-text-default)] cursor-pointer">
                      Continue with warnings
                      <span className="block text-xs font-normal text-[var(--life-color-text-muted)]">Learners will still be able to complete the course offline.</span>
                    </label>
                  </div>
                  {serverAckError && (
                    <p id="pwa-ack-error" role="alert" className={fieldError}>
                      <AlertIcon size={14} className="mt-px shrink-0" />
                      {serverAckError}
                    </p>
                  )}
                </div>
              )}

              {(checkFailed || (phase === "review" && (hasErrors || hasWarnings))) && onRecheck && (
                <div>
                  <button type="button" onClick={onRecheck} className="life-btn life-btn--secondary life-btn--sm">
                    Run check again
                  </button>
                </div>
              )}
            </section>

            {/* Step 2 — App details */}
            <section aria-labelledby="pwa-step2-title" className={`${CARD} p-4 sm:p-5 flex flex-col gap-4 min-w-0`}>
              <div>
                <h3 id="pwa-step2-title" className={cardHeading}>
                  App details
                </h3>
                <p className={cardHint}>Choose what learners see on their device. This won't rename the source course.</p>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="pwa-app-name" className="life-label mb-0">
                  App name <span aria-hidden="true" className="text-[var(--life-color-text-critical)]">*</span>
                </label>
                <input
                  id="pwa-app-name"
                  type="text"
                  value={appName}
                  maxLength={PWA_APP_NAME_MAX}
                  required
                  disabled={formLocked}
                  aria-invalid={nameMessage ? true : undefined}
                  aria-describedby={nameMessage ? "pwa-app-name-error" : "pwa-app-name-note"}
                  onChange={(event) => setAppName(event.target.value)}
                  onBlur={() => setNameTouched(true)}
                  className="life-field"
                />
                {nameMessage ? (
                  <span id="pwa-app-name-error" role="alert" className={fieldError}>
                    <AlertIcon size={14} className="mt-px shrink-0" />
                    {nameMessage}
                  </span>
                ) : (
                  <span id="pwa-app-name-note" className={fieldNote}>
                    Shown under the app icon, up to {PWA_APP_NAME_MAX} characters.
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="pwa-app-icon" className="life-label mb-0">
                  App icon
                </label>
                <input
                  key={iconInputKey}
                  id="pwa-app-icon"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={formLocked}
                  aria-invalid={iconMessage ? true : undefined}
                  aria-describedby={iconMessage ? "pwa-app-icon-error pwa-app-icon-help" : "pwa-app-icon-help"}
                  onChange={handleIconChange}
                  className="life-field h-auto py-1.5 text-xs cursor-pointer file:mr-3 file:cursor-pointer file:rounded-[var(--radius-md)] file:border-0 file:bg-[var(--life-primary-100)] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-[var(--life-primary-700)] enabled:hover:file:bg-[var(--life-primary-200)] disabled:cursor-not-allowed disabled:file:cursor-not-allowed disabled:file:bg-[var(--life-neutral-100)] disabled:file:text-[var(--life-neutral-500)]"
                />
                <span id="pwa-app-icon-help" className={fieldNote}>
                  Optional. Use a square image or keep the default icon.
                </span>
                {iconMessage && (
                  <span id="pwa-app-icon-error" role="alert" className={fieldError}>
                    <AlertIcon size={14} className="mt-px shrink-0" />
                    {iconMessage}
                  </span>
                )}
                {(iconDataUrl || iconError) && !formLocked && (
                  <div>
                    <button type="button" onClick={resetIcon} className={`rounded-[var(--radius-sm)] text-xs font-semibold text-[var(--life-color-text-primary)] hover:underline ${FOCUS_RING}`}>
                      Use default icon
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-4 rounded-[var(--radius-lg)] bg-[var(--life-color-bg-surface-subtle)] border border-[var(--life-color-border-subtle)] px-4 py-3" data-testid="pwa-icon-preview">
                {iconDataUrl ? (
                  <img src={iconDataUrl} alt="" className="w-14 h-14 rounded-2xl object-cover shrink-0 border border-[var(--life-color-border-subtle)] shadow-[var(--elevation-md)]" />
                ) : (
                  <span
                    className="w-14 h-14 rounded-2xl bg-[var(--life-color-bg-fill-primary)] text-[var(--life-color-text-on-primary)] flex items-center justify-center text-2xl font-bold shrink-0 shadow-[var(--elevation-md)]"
                    aria-hidden="true"
                  >
                    {defaultIconInitial(appName || courseTitle)}
                  </span>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--life-color-text-muted)]">{iconDataUrl ? "App icon preview" : "Default icon preview"}</p>
                  <p className="text-sm font-bold text-[var(--life-color-text-default)] truncate">{appName.trim() || courseTitle}</p>
                </div>
              </div>

              <div className="rounded-[var(--radius-lg)] border-l-4 border-[var(--life-color-border-primary)] bg-[var(--life-color-bg-surface-primary-subtle)] px-3 py-2.5">
                <p className="text-sm font-bold text-[var(--life-color-text-default)]">Before learners go offline</p>
                <p className="text-xs text-[var(--life-neutral-700)]">They'll need internet to save the course. Progress stays on their device and isn't sent to an LMS.</p>
              </div>

              {cdnUnavailable && (
                <div className="flex items-start gap-2 rounded-[var(--radius-lg)] border-l-4 border-[var(--life-color-border-primary)] bg-[var(--life-color-bg-surface-primary-subtle)] px-3 py-2.5" role="status" data-testid="pwa-cdn-unavailable">
                  <InfoIcon size={16} className="mt-0.5 shrink-0 text-[var(--life-primary-500)]" />
                  <p className="text-xs text-[var(--life-color-text-default)]">
                    Learner link is unavailable: {cdnReasonText}. You can still download the package.
                  </p>
                </div>
              )}

              {otherReviewError && (
                <p role="alert" className={fieldError}>
                  <AlertIcon size={14} className="mt-px shrink-0" />
                  {otherReviewError}
                </p>
              )}
            </section>
          </div>

          {/* Step 3 — Create learner link */}
          {inputsLocked && (
            <section aria-labelledby="pwa-step3-title" className="flex flex-col gap-4">
              <h3 id="pwa-step3-title" className={cardHeading}>
                {withLink ? "Create learner link" : "Create package"}
              </h3>

              {running && (
                <div className={`${CARD} p-4 sm:p-5`}>
                  <div className="flex items-start gap-3 rounded-[var(--radius-lg)] border-l-4 border-[var(--life-color-border-primary)] bg-[var(--life-color-bg-surface-primary-subtle)] px-3 py-3 mb-3" role="status">
                    <Spinner size={18} className="mt-0.5 shrink-0 text-[var(--life-primary-500)]" />
                    <div>
                      <p className="text-sm font-bold text-[var(--life-color-text-default)]">{runningLabel}</p>
                      {withLink ? (
                        <p className="text-xs text-[var(--life-neutral-700)]">Preparing and verifying the offline course. Sharing actions appear only when the link is ready.</p>
                      ) : (
                        <p className="text-xs text-[var(--life-neutral-700)]" data-testid="pwa-cdn-unavailable-running">
                          No learner link will be created: {cdnReasonText}. You can download the package when it's ready.
                        </p>
                      )}
                    </div>
                  </div>
                  <ul aria-label="Export progress" className="divide-y divide-[var(--life-color-border-subtle)]">
                    {state.steps.map((step) => (
                      <StepRow key={step.id} step={step} />
                    ))}
                  </ul>
                </div>
              )}

              {phase === "success" && cdnResult && (
                <div className="flex flex-col gap-4">
                  <div className="rounded-[var(--radius-xl)] border border-[var(--life-positive-100)] bg-[var(--life-color-bg-surface-positive-subtle)] p-4 sm:p-5 flex flex-col gap-4 shadow-[var(--elevation-sm)]" data-testid="pwa-learner-link-card">
                    <div className="flex items-start gap-3" role="status">
                      <span className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 bg-[var(--life-positive-500)] text-[var(--life-color-text-on-primary)]">
                        <CheckIcon size={22} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-base font-bold text-[var(--life-color-text-default)]">Learner link created</p>
                        <p className="text-sm text-[var(--life-neutral-700)] max-w-xl">
                          Your offline course is published. Copy the learner link to share it, or open the learner view to test offline setup.
                        </p>
                      </div>
                    </div>
                    {renderLinkRow("latest", "Learner link", cdnResult.url, true)}
                    {cdnResult.versionUrl && renderLinkRow("version", "This version", cdnResult.versionUrl, false)}
                    <div className="flex flex-wrap items-center gap-3">
                      <a href={cdnResult.url} target="_blank" rel="noopener noreferrer" className="life-btn life-btn--secondary">
                        View as learner
                      </a>
                      <span aria-live="polite" role="status" className="text-xs font-semibold text-[var(--life-color-text-positive)]">
                        {copiedMessage}
                      </span>
                    </div>
                  </div>

                  <div className={`${CARD} p-4 sm:p-5`} data-testid="pwa-learner-view">
                    <p className={cardHeading}>What learners get</p>
                    <p className={`${cardHint} mb-1`}>No extra steps when they open the link.</p>
                    <p className="text-sm text-[var(--life-color-text-default)]">
                      The course starts straight away. It is saved on the device in the background, so it can be opened again without a connection and installed from the browser.
                    </p>
                  </div>
                </div>
              )}

              {(phase === "success" || phase === "error" || phase === "publish-error") && (
                <div className="flex flex-col gap-4">
                  {!(phase === "success" && cdnResult) && (
                    <div className={`flex items-start gap-3 rounded-[var(--radius-xl)] border p-4 ${phase === "success" ? "border-[var(--life-positive-100)] bg-[var(--life-color-bg-surface-positive-subtle)]" : "border-[var(--life-critical-100)] bg-[var(--life-color-bg-surface-critical-subtle)]"}`} role="status">
                      <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${phase === "success" ? "bg-[var(--life-positive-500)] text-[var(--life-color-text-on-primary)]" : "bg-[var(--life-critical-100)] text-[var(--life-critical-600)]"}`}>
                        {phase === "success" ? <CheckIcon size={20} /> : <AlertIcon size={20} />}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[var(--life-color-text-default)]">
                          {phase === "success"
                            ? report?.status === "completed_with_warnings"
                              ? "Offline package created, with items that are not available offline"
                              : "Offline package created"
                            : phase === "publish-error"
                              ? "Offline package created, but the learner link could not be created"
                              : "Export failed"}
                        </p>
                        {phase === "error" && (
                          <p className="text-xs text-[var(--life-neutral-700)] max-w-md break-words">
                            {state.errorMessage || "Something went wrong while exporting the course. Please try again."}
                          </p>
                        )}
                        {phase === "publish-error" && (
                          <p className="text-xs text-[var(--life-neutral-700)] max-w-md break-words">
                            {state.publishError || "Publishing to the CDN failed."} The package is ready: you can download it or try publishing again.
                          </p>
                        )}
                        {phase === "success" && result && <p className="text-xs text-[var(--life-neutral-700)]">{formatBytes(result.zipBytes)} zip</p>}
                      </div>
                    </div>
                  )}

                  {report && (
                    <>
                      {report.app && (
                        <p className="text-xs text-[var(--life-color-text-muted)]" data-testid="pwa-app-identity">
                          App name in package: <span className="font-semibold text-[var(--life-color-text-default)]">{report.app.name}</span>
                        </p>
                      )}
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="pwa-summary">
                        <Stat label="Assets downloaded" value={report.summary.downloaded} />
                        <Stat label="References rewritten" value={report.summary.rewrites} />
                        <Stat label="Not available offline" value={report.summary.notAvailableOffline} />
                        <Stat label="Warnings" value={finalTotals.warnings} />
                        <Stat label="Errors" value={finalTotals.errors} />
                      </div>

                      <section aria-label="Not available offline">
                        <h4 className="text-sm font-bold text-[var(--life-color-text-default)] mb-2">Not available offline</h4>
                        {report.notAvailableOffline.length === 0 ? (
                          <p className="text-xs text-[var(--life-color-text-muted)]">Nothing in this course depends on an online-only resource.</p>
                        ) : (
                          <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--life-color-border-subtle)] max-h-64 overflow-y-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-[var(--life-color-bg-surface-subtle)] text-left text-[var(--life-color-text-muted)]">
                                <tr>
                                  <th className="px-3 py-2 font-semibold">Impact</th>
                                  <th className="px-3 py-2 font-semibold">Category</th>
                                  <th className="px-3 py-2 font-semibold">URL</th>
                                  <th className="px-3 py-2 font-semibold">Reason / suggestion</th>
                                </tr>
                              </thead>
                              <tbody>
                                {report.notAvailableOffline.map((item) => (
                                  <tr key={`${item.category}|${item.url}`} className="border-t border-[var(--life-color-border-subtle)] align-top">
                                    <td className="px-3 py-2">
                                      <span className={`${PILL} capitalize ${IMPACT_CLASS[item.impact] ?? IMPACT_CLASS.low}`}>{item.impact}</span>
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">{item.category}</td>
                                    <td className="px-3 py-2 break-all min-w-[10rem] max-w-[18rem]">{item.url}</td>
                                    <td className="px-3 py-2 min-w-[10rem]">
                                      <div>{item.reason}</div>
                                      {item.suggestion && <div className="text-[var(--life-color-text-muted)] mt-0.5">{item.suggestion}</div>}
                                      {item.foundIn.length > 0 && <div className="text-[var(--life-color-text-muted)] mt-0.5 break-all">{item.foundIn[0]}</div>}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </section>

                      {report.runtimeServices.length > 0 && (
                        <section aria-label="Runtime services">
                          <h4 className="text-sm font-bold text-[var(--life-color-text-default)] mb-2">Runtime services</h4>
                          <ul className="text-xs text-[var(--life-neutral-700)] space-y-1">
                            {report.runtimeServices.map((service) => (
                              <li key={service.name}>
                                <span className="font-semibold">{service.name}</span>
                                <span className="text-[var(--life-color-text-muted)]"> — {service.status ?? "not available offline"}</span>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}

                      {report.issues && report.issues.length > 0 ? (
                        <>
                          {finalIssues.some((i) => i.severity === "error") && (
                            <section aria-label="Errors">
                              <h4 className="text-sm font-bold text-[var(--life-color-text-critical)] mb-2">Errors ({finalTotals.errors})</h4>
                              <ul className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-0.5">{finalIssues.filter((i) => i.severity === "error").map(renderIssue)}</ul>
                            </section>
                          )}
                          {finalIssues.some((i) => i.severity === "warning" && i.origin !== "offline") && (
                            <section aria-label="Warnings">
                              <h4 className="text-sm font-bold text-[var(--life-color-text-default)] mb-2">Other warnings</h4>
                              <ul className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-0.5">{finalIssues.filter((i) => i.severity === "warning" && i.origin !== "offline").map(renderIssue)}</ul>
                            </section>
                          )}
                          {finalTotals.truncated && (
                            <p className="text-xs text-[var(--life-color-text-muted)]" role="status">
                              Showing the first {finalIssues.length} of {finalTotals.errors + finalTotals.warnings} findings.
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                        {report.validation.errors.length > 0 && (
                          <section aria-label="Errors" className="rounded-[var(--radius-lg)] border border-[var(--life-critical-100)] bg-[var(--life-color-bg-surface-critical-subtle)] px-3 py-3">
                            <h4 className="text-sm font-bold text-[var(--life-color-text-critical)] mb-1">Errors ({report.validation.errors.length})</h4>
                            <ul className="list-disc pl-4 text-xs text-[var(--life-color-text-default)] space-y-0.5 max-h-32 overflow-y-auto">
                              {report.validation.errors.map((message, i) => (
                                <li key={i} className="break-all">{message}</li>
                              ))}
                            </ul>
                          </section>
                        )}

                        {report.validation.warnings.length > 0 && (
                          <section aria-label="Warnings" className="rounded-[var(--radius-lg)] border border-[var(--life-warning-100)] bg-[var(--life-color-bg-surface-warning-subtle)] px-3 py-3">
                            <h4 className="text-sm font-bold text-[var(--life-color-text-default)] mb-1">Warnings ({report.validation.warnings.length})</h4>
                            <ul className="list-disc pl-4 text-xs text-[var(--life-neutral-700)] space-y-0.5 max-h-32 overflow-y-auto">
                              {report.validation.warnings.map((message, i) => (
                                <li key={i} className="break-all">{message}</li>
                              ))}
                            </ul>
                          </section>
                        )}
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 px-4 sm:px-6 py-4 border-t border-[var(--life-color-border-subtle)] bg-[var(--life-color-bg-surface-subtle)] shrink-0">
          {(phase === "analyzing" || phase === "review" || phase === "analysis-error") && (
            <>
              <button type="button" onClick={onClose} className={secondaryButton}>
                Cancel
              </button>
              <button
                type="button"
                onClick={canCreate ? confirm : undefined}
                disabled={!canCreate}
                aria-disabled={!canCreate}
                className={primaryButton}
              >
                {createLabel}
              </button>
            </>
          )}
          {running && (
            <button type="button" disabled className={primaryButton}>
              <Spinner />
              {runningLabel}
            </button>
          )}
          {phase === "success" && (
            <>
              <button type="button" onClick={onClose} className={secondaryButton}>
                Done
              </button>
              {downloadUrl && (
                <a href={downloadUrl} className={cdnResult ? secondaryButton : primaryButton}>
                  {downloadIcon}
                  Download ZIP
                </a>
              )}
            </>
          )}
          {phase === "publish-error" && (
            <>
              <button type="button" onClick={onClose} className={secondaryButton}>
                Close
              </button>
              {downloadUrl && (
                <a href={downloadUrl} className={secondaryButton}>
                  {downloadIcon}
                  Download ZIP
                </a>
              )}
              <button type="button" onClick={onRetryPublish} className={primaryButton}>
                Try again
              </button>
            </>
          )}
          {phase === "error" && (
            <>
              <button type="button" onClick={onClose} className={secondaryButton}>
                Close
              </button>
              <button
                type="button"
                onClick={nameError || iconError || iconBusy ? undefined : confirm}
                disabled={Boolean(nameError || iconError || iconBusy)}
                className={primaryButton}
              >
                Try again
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
