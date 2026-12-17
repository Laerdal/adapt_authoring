// "Export PWA" dialog — confirm → running (live step list, fed by the SSE stream) → result.
// Visual language mirrors PublishCourseDialog. The result view always shows the "Not available offline"
// table (even when empty) so authors can see exactly what will not work without a connection.

import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { resolvePwaDownloadUrl, type PwaImpact } from "../../api/pwaExport";
import type { PwaExportState, PwaStepState } from "../../hooks/usePwaExport";
import { FOCUSABLE_SELECTOR, nextFocusIndex, tabLeavesDialog } from "../../helpers/focusTrap";

const IMPACT_CLASS: Record<PwaImpact, string> = {
  high: "bg-[var(--life-critical-050)] text-[var(--life-critical-500)]",
  medium: "bg-[var(--life-neutral-050)] text-[var(--life-neutral-850)]",
  low: "bg-[var(--life-neutral-020)] text-[var(--life-neutral-600)]",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function StepRow({ step }: { step: PwaStepState }) {
  const progress = step.total ? ` (${step.done ?? 0}/${step.total})` : "";
  return (
    <li className="flex items-start gap-2.5 py-1.5" data-step={step.id} data-status={step.status}>
      <span className="mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center">
        {step.status === "done" && (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--life-positive-500)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
        {step.status === "active" && (
          <svg className="animate-spin text-[var(--life-primary-500)]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
        )}
        {step.status === "pending" && <span className="w-2 h-2 rounded-full bg-[var(--life-neutral-200)]" />}
      </span>
      <span className="flex flex-col min-w-0">
        <span className={`text-sm ${step.status === "pending" ? "text-[var(--life-neutral-400)]" : "font-medium text-[var(--life-neutral-850)]"}`}>
          {step.label}
          {step.status === "active" ? progress : ""}
        </span>
        {step.status === "active" && step.message && (
          <span className="text-xs text-[var(--life-neutral-600)] truncate">{step.message}</span>
        )}
      </span>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-[var(--life-neutral-100)] px-3 py-2">
      <div className="text-lg font-semibold text-[var(--life-neutral-850)]">{value}</div>
      <div className="text-xs text-[var(--life-neutral-600)]">{label}</div>
    </div>
  );
}

export default function ExportPwaDialog({
  state,
  courseTitle,
  onConfirm,
  onClose,
}: {
  state: PwaExportState;
  courseTitle: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const phase = state.phase;
  const running = phase === "running";
  const result = state.result;
  const report = result?.report;
  const downloadUrl = resolvePwaDownloadUrl(result?.downloadUrl);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isOpen = phase !== null;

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

  // Each phase swaps the buttons; if the focused one was removed, keep focus inside the dialog.
  useEffect(() => {
    const root = dialogRef.current;
    if (root && !root.contains(document.activeElement)) root.focus();
  }, [phase]);

  // aria-modal does not constrain focus by itself: wrap Tab / Shift+Tab inside the dialog.
  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
    );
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
  const wide = !!report;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
      onMouseDown={running ? undefined : onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        className={`w-full ${wide ? "max-w-3xl" : "max-w-md"} max-h-[90vh] overflow-hidden rounded-2xl bg-white shadow-2xl border border-[var(--life-neutral-100)] flex flex-col outline-none`}
        role="dialog"
        aria-modal="true"
        aria-label="Export PWA"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--life-neutral-050)] shrink-0">
          <h3 className="text-base font-semibold text-[var(--life-neutral-850)]">Export PWA</h3>
          {!running && (
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-[var(--life-neutral-600)] hover:bg-[var(--life-neutral-050)] transition-colors" aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>

        <div className="px-5 py-5 overflow-y-auto">
          {phase === "confirm" && (
            <div className="space-y-3 text-sm text-[var(--life-neutral-700)] leading-relaxed">
              <p>
                This builds <span className="font-semibold">{courseTitle}</span> as an installable offline web app (PWA). External images, fonts, documents and
                stylesheets are downloaded into the package.
              </p>
              <ul className="list-disc pl-5 space-y-1 text-xs text-[var(--life-neutral-600)]">
                <li>Video embeds (YouTube, Vimeo), external pages and external scripts cannot work offline.</li>
                <li>SCORM, xAPI, UES and analytics tracking is switched off in the package; progress is kept on the device.</li>
                <li>The package must be served over HTTPS (or localhost) to work offline.</li>
              </ul>
              <p className="text-xs text-[var(--life-neutral-400)]">This can take a few minutes for larger courses.</p>
            </div>
          )}

          {running && (
            <div>
              <p className="text-sm font-medium text-[var(--life-neutral-700)] mb-2">Exporting offline package…</p>
              <ul aria-label="Export progress">
                {state.steps.map((step) => (
                  <StepRow key={step.id} step={step} />
                ))}
              </ul>
            </div>
          )}

          {(phase === "success" || phase === "error") && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${phase === "success" ? "bg-[var(--life-positive-050)]" : "bg-[var(--life-critical-050)]"}`}>
                  {phase === "success" ? (
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--life-positive-500)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : (
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--life-critical-500)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  )}
                </span>
                <div>
                  <p className="text-sm font-semibold text-[var(--life-neutral-850)]">
                    {phase === "success"
                      ? report?.status === "completed_with_warnings"
                        ? "Offline package created, with items that are not available offline"
                        : "Offline package created"
                      : "Export failed"}
                  </p>
                  {phase === "error" && (
                    <p className="text-xs text-[var(--life-neutral-600)] max-w-md">
                      {state.errorMessage || "Something went wrong while exporting the course. Please try again."}
                    </p>
                  )}
                  {phase === "success" && result && <p className="text-xs text-[var(--life-neutral-600)]">{formatBytes(result.zipBytes)} zip</p>}
                </div>
              </div>

              {report && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="pwa-summary">
                    <Stat label="Assets downloaded" value={report.summary.downloaded} />
                    <Stat label="References rewritten" value={report.summary.rewrites} />
                    <Stat label="Not available offline" value={report.summary.notAvailableOffline} />
                    <Stat label="Warnings" value={report.validation.warnings.length} />
                    <Stat label="Errors" value={report.validation.errors.length} />
                  </div>

                  <section aria-label="Not available offline">
                    <h4 className="text-sm font-semibold text-[var(--life-neutral-850)] mb-1.5">Not available offline</h4>
                    {report.notAvailableOffline.length === 0 ? (
                      <p className="text-xs text-[var(--life-neutral-600)]">Nothing in this course depends on an online-only resource.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-lg border border-[var(--life-neutral-100)] max-h-64 overflow-y-auto">
                        <table className="w-full text-xs">
                          <thead className="bg-[var(--life-neutral-020)] text-left text-[var(--life-neutral-600)]">
                            <tr>
                              <th className="px-2 py-1.5 font-medium">Impact</th>
                              <th className="px-2 py-1.5 font-medium">Category</th>
                              <th className="px-2 py-1.5 font-medium">URL</th>
                              <th className="px-2 py-1.5 font-medium">Reason / suggestion</th>
                            </tr>
                          </thead>
                          <tbody>
                            {report.notAvailableOffline.map((item) => (
                              <tr key={`${item.category}|${item.url}`} className="border-t border-[var(--life-neutral-050)] align-top">
                                <td className="px-2 py-1.5">
                                  <span className={`px-1.5 py-0.5 rounded-full font-medium ${IMPACT_CLASS[item.impact] ?? IMPACT_CLASS.low}`}>{item.impact}</span>
                                </td>
                                <td className="px-2 py-1.5 whitespace-nowrap">{item.category}</td>
                                <td className="px-2 py-1.5 break-all">{item.url}</td>
                                <td className="px-2 py-1.5">
                                  <div>{item.reason}</div>
                                  {item.suggestion && <div className="text-[var(--life-neutral-600)] mt-0.5">{item.suggestion}</div>}
                                  {item.foundIn.length > 0 && <div className="text-[var(--life-neutral-400)] mt-0.5 break-all">{item.foundIn[0]}</div>}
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
                      <h4 className="text-sm font-semibold text-[var(--life-neutral-850)] mb-1.5">Runtime services</h4>
                      <ul className="text-xs text-[var(--life-neutral-700)] space-y-1">
                        {report.runtimeServices.map((service) => (
                          <li key={service.name}>
                            <span className="font-medium">{service.name}</span>
                            <span className="text-[var(--life-neutral-600)]"> — {service.status ?? "not available offline"}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {report.validation.errors.length > 0 && (
                    <section aria-label="Errors" className="rounded-lg bg-[var(--life-critical-050)] px-3 py-2">
                      <h4 className="text-sm font-semibold text-[var(--life-critical-500)] mb-1">Errors ({report.validation.errors.length})</h4>
                      <ul className="list-disc pl-4 text-xs text-[var(--life-neutral-850)] space-y-0.5 max-h-32 overflow-y-auto">
                        {report.validation.errors.map((message, i) => (
                          <li key={i} className="break-all">{message}</li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {report.validation.warnings.length > 0 && (
                    <section aria-label="Warnings" className="rounded-lg bg-[var(--life-neutral-020)] px-3 py-2">
                      <h4 className="text-sm font-semibold text-[var(--life-neutral-850)] mb-1">Warnings ({report.validation.warnings.length})</h4>
                      <ul className="list-disc pl-4 text-xs text-[var(--life-neutral-700)] space-y-0.5 max-h-32 overflow-y-auto">
                        {report.validation.warnings.map((message, i) => (
                          <li key={i} className="break-all">{message}</li>
                        ))}
                      </ul>
                    </section>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-4 border-t border-[var(--life-neutral-050)] bg-[var(--life-neutral-020)] shrink-0">
          {phase === "confirm" && (
            <>
              <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-[var(--life-neutral-700)] bg-white border border-[var(--life-neutral-200)] rounded-lg hover:bg-[var(--life-neutral-050)] transition-colors">
                Cancel
              </button>
              <button type="button" onClick={onConfirm} className="px-4 py-2 text-sm font-semibold text-white bg-[var(--life-primary-500)] hover:bg-[var(--life-primary-600)] rounded-lg transition-colors">
                Export PWA
              </button>
            </>
          )}
          {running && (
            <button type="button" disabled className="px-4 py-2 text-sm font-medium text-[var(--life-neutral-400)] bg-white border border-[var(--life-neutral-100)] rounded-lg cursor-not-allowed">
              Exporting…
            </button>
          )}
          {phase === "success" && (
            <>
              <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-[var(--life-neutral-700)] bg-white border border-[var(--life-neutral-200)] rounded-lg hover:bg-[var(--life-neutral-050)] transition-colors">
                Done
              </button>
              {downloadUrl && (
                <a
                  href={downloadUrl}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[var(--life-primary-500)] hover:bg-[var(--life-primary-600)] rounded-lg transition-colors"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  Download
                </a>
              )}
            </>
          )}
          {phase === "error" && (
            <>
              <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-[var(--life-neutral-700)] bg-white border border-[var(--life-neutral-200)] rounded-lg hover:bg-[var(--life-neutral-050)] transition-colors">
                Close
              </button>
              <button type="button" onClick={onConfirm} className="px-4 py-2 text-sm font-semibold text-white bg-[var(--life-primary-500)] hover:bg-[var(--life-primary-600)] rounded-lg transition-colors">
                Try Again
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
