// Shared state machine for the "Export PWA" dialog, used by SetupPage, CoursePreviewPage and the page editor.
// The reducer is exported separately so it can be unit tested without a DOM.

import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  PWA_STEPS,
  startPwaExport,
  type PwaExportResult,
  type PwaProgressEvent,
} from "../api/pwaExport";

export type PwaExportPhase = "confirm" | "running" | "success" | "error";
export type PwaStepStatus = "pending" | "active" | "done";

export interface PwaStepState {
  id: string;
  label: string;
  status: PwaStepStatus;
  message?: string;
  done?: number;
  total?: number;
}

export interface PwaExportState {
  /** null = dialog closed */
  phase: PwaExportPhase | null;
  steps: PwaStepState[];
  result?: PwaExportResult;
  errorMessage?: string;
}

export type PwaExportAction =
  | { type: "open" }
  | { type: "start" }
  | { type: "progress"; event: PwaProgressEvent }
  | { type: "result"; result: PwaExportResult }
  | { type: "fail"; message: string }
  | { type: "close" };

const freshSteps = (): PwaStepState[] => PWA_STEPS.map((s) => ({ ...s, status: "pending" as PwaStepStatus }));

export const initialPwaExportState: PwaExportState = { phase: null, steps: freshSteps() };

export function pwaExportReducer(state: PwaExportState, action: PwaExportAction): PwaExportState {
  switch (action.type) {
    case "open":
      return { phase: "confirm", steps: freshSteps() };
    case "start":
      return { phase: "running", steps: freshSteps() };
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
      return {
        phase: failed ? "error" : "success",
        steps: state.steps.map((s) => (failed ? s : { ...s, status: "done" as PwaStepStatus })),
        result: action.result,
        errorMessage: failed ? "The offline package did not pass validation, so no zip was created." : undefined,
      };
    }
    case "fail":
      return { ...state, phase: "error", errorMessage: action.message };
    default:
      return state;
  }
}

export function usePwaExport(courseId: string | undefined) {
  const [state, dispatch] = useReducer(pwaExportReducer, initialPwaExportState);
  const cancelRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cancelRef.current?.(), []);

  const open = useCallback(() => dispatch({ type: "open" }), []);

  const close = useCallback(() => {
    cancelRef.current?.();
    cancelRef.current = null;
    dispatch({ type: "close" });
  }, []);

  const start = useCallback(() => {
    if (!courseId || courseId === "new-course") {
      dispatch({ type: "fail", message: "No course context available." });
      return;
    }
    cancelRef.current?.();
    dispatch({ type: "start" });
    cancelRef.current = startPwaExport(courseId, {
      onProgress: (event) => dispatch({ type: "progress", event }),
      onResult: (result) => dispatch({ type: "result", result }),
      onError: (message) => dispatch({ type: "fail", message }),
    });
  }, [courseId]);

  return { state, open, start, close };
}
