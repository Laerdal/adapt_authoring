// Shared state machine for the "Publish for offline learning" dialog, used by SetupPage, CoursePreviewPage and the page editor.
// The reducer is exported separately so it can be unit tested without a DOM.
//
// Flow: open -> analyzing -> review -> running (stage "export", then "publish" when the CDN is available) -> success.
// A CDN publish failure keeps the finished package (phase "publish-error") so it can be retried or downloaded.

import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  PWA_STEPS,
  analyzePwa,
  getPwaCdnStatus,
  startPwaCdnPublish,
  startPwaExport,
  type PwaCdnProgressEvent,
  type PwaCdnResult,
  type PwaCdnStatus,
  type PwaExportResult,
  type PwaProgressEvent,
  type PwaIssueTarget,
  type PwaReport,
  type PwaReportIssue,
} from "../api/pwaExport";

/** analyzing = readiness check running; review = check done (ready / warnings / blocking errors); analysis-error = the check itself failed (retryable). */
export type PwaExportPhase = "analyzing" | "review" | "analysis-error" | "running" | "success" | "error" | "publish-error";
export type PwaStepStatus = "pending" | "active" | "done";
export type PwaRunStage = "export" | "publish";

export interface PwaStepState {
  id: string;
  label: string;
  status: PwaStepStatus;
  message?: string;
  done?: number;
  total?: number;
}

export type PwaCdnAvailability = { state: "checking" } | { state: "available"; environment?: string } | { state: "unavailable"; reason?: string };

/** Server error codes that send the author back to the review step (inputs are kept). */
export const PWA_REVIEW_ERROR_CODES = ["PWA_BAD_APP_NAME", "PWA_ICON_INVALID", "PWA_WARNINGS_NOT_ACKNOWLEDGED"];

export interface PwaExportState {
  /** null = dialog closed */
  phase: PwaExportPhase | null;
  steps: PwaStepState[];
  result?: PwaExportResult;
  errorMessage?: string;
  /** Readiness report from the dry-run check; kept through running/success/error so the dialog keeps its inputs. */
  analysis?: PwaReport;
  /** "Continue with warnings" tick; reset whenever the check is re-run. */
  acknowledged: boolean;
  /** Whether a learner link (CDN publish) can be created for this course. */
  cdn: PwaCdnAvailability;
  /** Which half of the run is active while phase is "running". */
  stage?: PwaRunStage;
  cdnResult?: PwaCdnResult;
  /** Why the CDN publish failed (phase "publish-error"). */
  publishError?: string;
  /** A server rejection of the author's input (bad name / icon / unacknowledged warnings); shown in the review step. */
  reviewError?: { code?: string; message: string };
}

export interface PwaReadinessIssue {
  severity: "error" | "warning";
  title: string;
  location?: string;
  suggestion?: string;
  /** Technical text, shown folded away. */
  detail?: string;
  /** Other places with the same problem. */
  more?: number;
  /** Where the finding comes from: the checks (errors/warnings) or content not available offline. */
  origin?: "validation" | "offline";
  /** Where the editor can take the author (errors show "Go to issue" when set). */
  target?: PwaIssueTarget;
}

/** Turns an analysis report into the issue rows shown in step 1 (errors first). */
export function buildReadinessIssues(report: PwaReport | undefined): PwaReadinessIssue[] {
  if (!report) return [];
  if (report.issues && report.issues.length > 0) {
    return report.issues.map(
      (i): PwaReadinessIssue => ({
        severity: i.severity,
        origin: i.origin,
        title: i.title,
        location: i.location || undefined,
        suggestion: i.suggestion || undefined,
        detail: i.detail || undefined,
        more: i.more > 0 ? i.more : undefined,
        target: i.target ?? undefined,
      }),
    );
  }
  const errors = (report.validation?.errors ?? []).map((message): PwaReadinessIssue => ({ severity: "error", title: message }));
  const warnings = (report.validation?.warnings ?? []).map((message): PwaReadinessIssue => ({ severity: "warning", title: message }));
  // One row per address: the same URL can be reported for several places or categories.
  const seenUrls = new Set<string>();
  const uniqueOffline = (report.notAvailableOffline ?? []).filter((item) => {
    if (seenUrls.has(item.url)) return false;
    seenUrls.add(item.url);
    return true;
  });
  const offline = uniqueOffline.map(
    (item): PwaReadinessIssue => ({
      severity: "warning",
      title: item.reason || item.url,
      location: item.foundIn?.[0] ?? item.url,
      suggestion: item.suggestion || undefined,
    }),
  );
  return [...errors, ...warnings, ...offline];
}

/**
 * Counts to show for a report: the server's complete totals when it sent them (its issue list is capped),
 * otherwise what the list holds. `truncated` says the displayed list is shorter than the totals.
 */
export function readinessTotals(report: PwaReport | undefined, issues: PwaReadinessIssue[]): { errors: number; warnings: number; truncated: boolean } {
  const listed = { errors: issues.filter((i) => i.severity === "error").length, warnings: issues.filter((i) => i.severity === "warning").length };
  const totals = report?.issues && report.issues.length > 0 ? report.issueTotals : undefined;
  const errors = Math.max(totals?.errors ?? 0, listed.errors);
  const warnings = Math.max(totals?.warnings ?? 0, listed.warnings);
  return { errors, warnings, truncated: errors + warnings > issues.length };
}

/** Message shown when the export itself found warnings that the readiness check did not show. */
export const PWA_EXPORT_WARNINGS_MESSAGE = "The export found additional warnings. Review and continue with warnings to export.";

/**
 * Report carried by a PWA_WARNINGS_NOT_ACKNOWLEDGED rejection (details.report, same shape as the analyze response).
 * Returns undefined when absent or malformed; missing lists are normalised to empty ones.
 */
export function parseReviewReport(details: unknown): PwaReport | undefined {
  const report = (details as { report?: unknown } | null | undefined)?.report;
  if (!report || typeof report !== "object") return undefined;
  const r = report as Partial<PwaReport>;
  const validation = (r.validation ?? {}) as Partial<PwaReport["validation"]>;
  return {
    ...(r as PwaReport),
    notAvailableOffline: Array.isArray(r.notAvailableOffline) ? r.notAvailableOffline : [],
    validation: {
      errors: Array.isArray(validation.errors) ? validation.errors : [],
      warnings: Array.isArray(validation.warnings) ? validation.warnings : [],
    },
  };
}

/** Analysis to show after an unacknowledged-warnings rejection: the returned report, or the old one plus a generic warning row. */
function analysisAfterWarningGate(previous: PwaReport, details: unknown): PwaReport {
  const returned = parseReviewReport(details);
  if (returned && (returned.validation.warnings.length > 0 || returned.notAvailableOffline.length > 0)) return returned;
  const d = (details ?? {}) as { warnings?: unknown; notAvailableOffline?: unknown };
  const counts = typeof d.warnings === "number" && typeof d.notAvailableOffline === "number" ? ` (${d.warnings} warning(s), ${d.notAvailableOffline} item(s) not available offline)` : "";
  const base = returned ?? previous;
  const message = `The export found additional warnings${counts}.`;
  const extraIssue: PwaReportIssue = { severity: "warning", code: "export-warnings", title: "The export found additional warnings", detail: message, suggestion: "Run the check again to see them.", location: null, more: 0, target: null, url: "" };
  return { ...base, validation: { ...base.validation, warnings: [...base.validation.warnings, message] }, ...(base.issues ? { issues: [...base.issues, extraIssue] } : {}) };
}

/** Whether (re)running the readiness check must also (re)request the CDN status: always on open, on recheck unless already resolved as available. */
export function shouldFetchCdnStatus(kind: "open" | "recheck", cdn: PwaCdnAvailability): boolean {
  return kind === "open" || cdn.state !== "available";
}

/** Maps the cdn-status response to the reducer's availability value. */
export function toCdnAvailability(status: PwaCdnStatus): PwaCdnAvailability {
  return status.available ? { state: "available", environment: status.environment } : { state: "unavailable", reason: status.reason };
}

export type PwaExportAction =
  | { type: "open" }
  | { type: "recheck" }
  | { type: "analysis-result"; report: PwaReport }
  | { type: "analysis-fail"; message: string }
  | { type: "cdn-status"; cdn: PwaCdnAvailability }
  | { type: "acknowledge"; value: boolean }
  | { type: "start" }
  | { type: "progress"; event: PwaProgressEvent }
  | { type: "result"; result: PwaExportResult }
  | { type: "fail"; message: string; code?: string; details?: unknown }
  | { type: "start-publish" }
  | { type: "publish-progress"; event: PwaCdnProgressEvent }
  | { type: "publish-result"; result: PwaCdnResult }
  | { type: "publish-fail"; message: string }
  | { type: "close" };

/** CDN publish steps, appended after the export steps when a learner link is being created. */
export const PWA_CDN_STEPS: { id: string; label: string }[] = [
  { id: "cdn-prepare", label: "Prepare CDN upload" },
  { id: "cdn-upload", label: "Publishing to CDN" },
];

const freshSteps = (withCdn = false): PwaStepState[] =>
  [...PWA_STEPS, ...(withCdn ? PWA_CDN_STEPS : [])].map((s) => ({ ...s, status: "pending" as PwaStepStatus }));

export const initialPwaExportState: PwaExportState = { phase: null, steps: freshSteps(), acknowledged: false, cdn: { state: "checking" } };

const isCdnStep = (id: string) => id.startsWith("cdn-");

export function pwaExportReducer(state: PwaExportState, action: PwaExportAction): PwaExportState {
  switch (action.type) {
    case "open":
      return { phase: "analyzing", steps: freshSteps(), acknowledged: false, cdn: { state: "checking" } };
    case "recheck":
      return { phase: "analyzing", steps: freshSteps(), acknowledged: false, cdn: state.cdn };
    case "analysis-result":
      if (state.phase !== "analyzing") return state;
      return { ...state, phase: "review", analysis: action.report, acknowledged: false, errorMessage: undefined, reviewError: undefined };
    case "analysis-fail":
      if (state.phase !== "analyzing") return state;
      return { ...state, phase: "analysis-error", analysis: undefined, errorMessage: action.message };
    case "cdn-status":
      if (state.phase === null) return state;
      return { ...state, cdn: action.cdn };
    case "acknowledge":
      if (state.phase !== "review") return state;
      return { ...state, acknowledged: action.value, reviewError: state.reviewError?.code === "PWA_WARNINGS_NOT_ACKNOWLEDGED" ? undefined : state.reviewError };
    case "start":
      return {
        ...state,
        phase: "running",
        stage: "export",
        steps: freshSteps(state.cdn.state === "available"),
        result: undefined,
        cdnResult: undefined,
        errorMessage: undefined,
        publishError: undefined,
        reviewError: undefined,
      };
    case "close":
      return { ...initialPwaExportState, steps: freshSteps() };
    case "progress": {
      if (state.phase !== "running") return state;
      const index = state.steps.findIndex((s) => s.id === action.event.step);
      if (index < 0) return state;
      const steps = state.steps.map((s, i): PwaStepState => {
        if (i < index) return { ...s, status: "done" };
        if (i === index) {
          return { ...s, status: "active", message: action.event.message, done: action.event.done, total: action.event.total };
        }
        return s;
      });
      return { ...state, steps };
    }
    case "result": {
      const failed = action.result.status === "failed";
      if (failed) {
        return {
          ...state,
          phase: "error",
          result: action.result,
          errorMessage: "The offline package did not pass validation, so no zip was created.",
        };
      }
      const publishNext = state.cdn.state === "available";
      return {
        ...state,
        phase: publishNext ? "running" : "success",
        stage: publishNext ? "publish" : state.stage,
        steps: state.steps.map((s) => (isCdnStep(s.id) ? s : { ...s, status: "done" as PwaStepStatus })),
        result: action.result,
        errorMessage: undefined,
      };
    }
    case "fail":
      if (action.code === "PWA_WARNINGS_NOT_ACKNOWLEDGED" && state.analysis) {
        return {
          ...state,
          phase: "review",
          stage: undefined,
          steps: freshSteps(),
          analysis: analysisAfterWarningGate(state.analysis, action.details),
          acknowledged: false,
          reviewError: { code: action.code, message: PWA_EXPORT_WARNINGS_MESSAGE },
          errorMessage: undefined,
        };
      }
      if (action.code && PWA_REVIEW_ERROR_CODES.includes(action.code) && state.analysis) {
        return { ...state, phase: "review", stage: undefined, steps: freshSteps(), reviewError: { code: action.code, message: action.message }, errorMessage: undefined };
      }
      return { ...state, phase: "error", errorMessage: action.message };
    case "start-publish":
      if (!state.result) return state;
      return {
        ...state,
        phase: "running",
        stage: "publish",
        publishError: undefined,
        steps: state.steps.map((s) => (isCdnStep(s.id) ? { id: s.id, label: s.label, status: "pending" as PwaStepStatus } : s)),
      };
    case "publish-progress": {
      const mapped = { ...action.event, step: `cdn-${action.event.step}` };
      return pwaExportReducer(state, { type: "progress", event: mapped });
    }
    case "publish-result":
      if (state.phase !== "running" || state.stage !== "publish") return state;
      return {
        ...state,
        phase: "success",
        steps: state.steps.map((s) => ({ ...s, status: "done" as PwaStepStatus })),
        cdnResult: action.result,
        publishError: undefined,
      };
    case "publish-fail":
      if (state.phase !== "running" || state.stage !== "publish") return state;
      return { ...state, phase: "publish-error", publishError: action.message };
    default:
      return state;
  }
}

export interface PwaStartInput {
  appName?: string;
  iconDataUrl?: string;
}

export function usePwaExport(courseId: string | undefined) {
  const [state, dispatch] = useReducer(pwaExportReducer, initialPwaExportState);
  const cancelRef = useRef<(() => void) | null>(null);
  // Bumped on every (re)check and on close so a superseded analysis cannot overwrite newer state.
  const analysisTokenRef = useRef(0);
  // Independent token for the CDN status request, so a recheck cannot discard a pending status response.
  const cdnTokenRef = useRef(0);
  // Bumped on every start / publish retry / close so a superseded stream cannot overwrite newer state.
  const runTokenRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(
    () => () => {
      analysisTokenRef.current += 1;
      cdnTokenRef.current += 1;
      runTokenRef.current += 1;
      cancelRef.current?.();
    },
    [],
  );

  const runAnalysis = useCallback(
    (kind: "open" | "recheck") => {
      const token = ++analysisTokenRef.current;
      const refetchCdn = shouldFetchCdnStatus(kind, stateRef.current.cdn);
      dispatch({ type: kind });
      if (!courseId || courseId === "new-course") {
        dispatch({ type: "analysis-fail", message: "No course context available." });
        dispatch({ type: "cdn-status", cdn: { state: "unavailable", reason: "no course context" } });
        return;
      }
      if (refetchCdn) {
        const cdnToken = ++cdnTokenRef.current;
        getPwaCdnStatus(courseId).then(
          (status) => {
            if (cdnToken === cdnTokenRef.current) dispatch({ type: "cdn-status", cdn: toCdnAvailability(status) });
          },
          () => {
            // never leave Create disabled on "checking": fall back to a download-only package
            if (cdnToken === cdnTokenRef.current) dispatch({ type: "cdn-status", cdn: { state: "unavailable", reason: "The learner link status could not be checked." } });
          },
        );
      }
      analyzePwa(courseId).then(
        (report) => {
          if (token === analysisTokenRef.current) dispatch({ type: "analysis-result", report });
        },
        (error: unknown) => {
          if (token !== analysisTokenRef.current) return;
          dispatch({
            type: "analysis-fail",
            message: error instanceof Error && error.message ? error.message : "The readiness check could not be completed.",
          });
        },
      );
    },
    [courseId],
  );

  const open = useCallback(() => runAnalysis("open"), [runAnalysis]);
  const recheck = useCallback(() => runAnalysis("recheck"), [runAnalysis]);
  const acknowledge = useCallback((value: boolean) => dispatch({ type: "acknowledge", value }), []);

  const close = useCallback(() => {
    analysisTokenRef.current += 1;
    cdnTokenRef.current += 1;
    runTokenRef.current += 1;
    cancelRef.current?.();
    cancelRef.current = null;
    dispatch({ type: "close" });
  }, []);

  const publish = useCallback(
    (jobId: string, token: number) => {
      if (!courseId) return;
      cancelRef.current = startPwaCdnPublish(courseId, jobId, {
        onProgress: (event) => {
          if (token === runTokenRef.current) dispatch({ type: "publish-progress", event });
        },
        onResult: (result) => {
          if (token === runTokenRef.current) dispatch({ type: "publish-result", result });
        },
        onError: (message) => {
          if (token === runTokenRef.current) dispatch({ type: "publish-fail", message });
        },
      });
    },
    [courseId],
  );

  const start = useCallback(
    (input?: PwaStartInput) => {
      if (!courseId || courseId === "new-course") {
        dispatch({ type: "fail", message: "No course context available." });
        return;
      }
      cancelRef.current?.();
      const token = ++runTokenRef.current;
      const publishAfter = stateRef.current.cdn.state === "available";
      dispatch({ type: "start" });
      cancelRef.current = startPwaExport(
        courseId,
        {
          onProgress: (event) => {
            if (token === runTokenRef.current) dispatch({ type: "progress", event });
          },
          onResult: (result) => {
            if (token !== runTokenRef.current) return;
            dispatch({ type: "result", result });
            if (publishAfter && result.status !== "failed") publish(result.jobId, token);
          },
          onError: (message, code, details) => {
            if (token === runTokenRef.current) dispatch({ type: "fail", message, code, details });
          },
        },
        undefined,
        undefined,
        { appName: input?.appName, iconDataUrl: input?.iconDataUrl, acknowledgeWarnings: stateRef.current.acknowledged },
      );
    },
    [courseId, publish],
  );

  /** Re-run only the CDN publish of the already finished package. */
  const retryPublish = useCallback(() => {
    const jobId = stateRef.current.result?.jobId;
    if (!jobId) return;
    cancelRef.current?.();
    const token = ++runTokenRef.current;
    dispatch({ type: "start-publish" });
    publish(jobId, token);
  }, [publish]);

  return { state, open, recheck, acknowledge, start, retryPublish, close };
}
