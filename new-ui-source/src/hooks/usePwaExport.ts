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
  type PwaReport,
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
}

/** Turns an analysis report into the issue rows shown in step 1 (errors first). */
export function buildReadinessIssues(report: PwaReport | undefined): PwaReadinessIssue[] {
  if (!report) return [];
  const errors = (report.validation?.errors ?? []).map((message): PwaReadinessIssue => ({ severity: "error", title: message }));
  const warnings = (report.validation?.warnings ?? []).map((message): PwaReadinessIssue => ({ severity: "warning", title: message }));
  const offline = (report.notAvailableOffline ?? []).map(
    (item): PwaReadinessIssue => ({
      severity: "warning",
      title: item.reason || item.url,
      location: item.foundIn?.[0] ?? item.url,
      suggestion: item.suggestion || undefined,
    }),
  );
  return [...errors, ...warnings, ...offline];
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
  | { type: "fail"; message: string; code?: string }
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
  // Bumped on every start / publish retry / close so a superseded stream cannot overwrite newer state.
  const runTokenRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(
    () => () => {
      analysisTokenRef.current += 1;
      runTokenRef.current += 1;
      cancelRef.current?.();
    },
    [],
  );

  const runAnalysis = useCallback(
    (kind: "open" | "recheck") => {
      const token = ++analysisTokenRef.current;
      dispatch({ type: kind });
      if (!courseId || courseId === "new-course") {
        dispatch({ type: "analysis-fail", message: "No course context available." });
        dispatch({ type: "cdn-status", cdn: { state: "unavailable", reason: "no course context" } });
        return;
      }
      if (kind === "open") {
        getPwaCdnStatus(courseId).then((status) => {
          if (token === analysisTokenRef.current) dispatch({ type: "cdn-status", cdn: toCdnAvailability(status) });
        });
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
          onError: (message, code) => {
            if (token === runTokenRef.current) dispatch({ type: "fail", message, code });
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
