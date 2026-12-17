// Client for the "Export PWA" feature (server: lib/pwa/*).
//   GET /api/pwa/export/:courseid           Server-Sent Events: `progress`* then `result` (or `server-error`)
//   GET /api/pwa/download/:courseid/:jobid  the finished zip
//   GET /api/pwa/analyze/:courseid          dry run, JSON report

import { API_BASE_URL } from "@/utils/constants";
import { apiClient } from "./client";

export type PwaImpact = "high" | "medium" | "low";
export type PwaReportStatus = "analyzed" | "completed" | "completed_with_warnings" | "failed";

export interface PwaProgressEvent {
  step: string;
  message: string;
  done?: number;
  total?: number;
  outcome?: string;
}

export interface PwaNotAvailableItem {
  url: string;
  category: string;
  reason: string;
  foundIn: string[];
  impact: PwaImpact;
  suggestion: string;
}

export interface PwaRuntimeService {
  name: string;
  category: string;
  impact: PwaImpact;
  reason?: string;
  suggestion?: string;
  urls: string[];
  foundIn: string[];
  /** e.g. "disabled for offline" */
  status?: string;
  detail?: string;
}

export interface PwaReportSummary {
  totalReferences: number;
  downloadable: number;
  downloaded: number;
  bytesDownloaded: number;
  notAvailableOffline: number;
  runtimeServices: number;
  filesRewritten: number;
  rewrites: number;
  errors: number;
  warnings: number;
}

export interface PwaReport {
  courseId: string;
  generatedAt: string;
  status: PwaReportStatus;
  summary: PwaReportSummary;
  downloaded: { url: string; localPath: string; bytes: number; contentType: string; foundIn: string[] }[];
  notAvailableOffline: PwaNotAvailableItem[];
  runtimeServices: PwaRuntimeService[];
  validation: { errors: string[]; warnings: string[] };
}

export interface PwaExportResult {
  jobId: string;
  status: PwaReportStatus;
  downloadUrl: string | null;
  zipBytes: number;
  report: PwaReport;
}

export type PwaStreamEvent =
  | { type: "progress"; data: PwaProgressEvent }
  | { type: "result"; data: PwaExportResult }
  | { type: "error"; message: string };

/** Ordered pipeline steps, as emitted by lib/pwa/jobRunner.js. */
export const PWA_STEPS: { id: string; label: string }[] = [
  { id: "publish", label: "Build course" },
  { id: "stage", label: "Prepare staging copy" },
  { id: "analyze", label: "Analyse remote references" },
  { id: "download", label: "Download external assets" },
  { id: "rewrite", label: "Rewrite references" },
  { id: "package", label: "Create manifest and service worker" },
  { id: "validate", label: "Validate package" },
  { id: "zip", label: "Create zip" },
];

/** Parse one named SSE message (`event:` name + raw `data:` string). Returns null for unknown/garbled messages. */
export function parsePwaStreamEvent(eventName: string, rawData: string): PwaStreamEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(rawData);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (eventName === "progress") {
    if (typeof obj.step !== "string") return null;
    return { type: "progress", data: obj as unknown as PwaProgressEvent };
  }
  if (eventName === "result") {
    if (!obj.report || typeof obj.report !== "object") return null;
    return { type: "result", data: obj as unknown as PwaExportResult };
  }
  if (eventName === "server-error") {
    return { type: "error", message: typeof obj.message === "string" && obj.message ? obj.message : "The export failed." };
  }
  return null;
}

export function pwaExportUrl(courseId: string): string {
  return `${API_BASE_URL}/api/pwa/export/${encodeURIComponent(courseId)}`;
}

/** The server returns a root-relative downloadUrl; make it absolute against the API base when one is configured. */
export function pwaDownloadUrl(courseId: string, jobId: string): string {
  return `${API_BASE_URL}/api/pwa/download/${encodeURIComponent(courseId)}/${encodeURIComponent(jobId)}`;
}

export interface PwaExportHandlers {
  onProgress: (event: PwaProgressEvent) => void;
  onResult: (result: PwaExportResult) => void;
  onError: (message: string) => void;
}

interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
  onerror: ((event: Event) => void) | null;
}
export type EventSourceFactory = (url: string) => EventSourceLike;

const defaultFactory: EventSourceFactory = (url) =>
  new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike;

/**
 * Starts an export and streams its progress. Returns a cancel function (closes the stream; the server job
 * itself keeps running to completion). The stream is closed as soon as a terminal event arrives, because
 * EventSource would otherwise auto-reconnect when the server ends the response and restart the job.
 */
export function startPwaExport(courseId: string, handlers: PwaExportHandlers, factory: EventSourceFactory = defaultFactory): () => void {
  const source = factory(pwaExportUrl(courseId));
  let finished = false;
  const finish = () => {
    finished = true;
    source.close();
  };
  const handle = (name: string) => (event: MessageEvent) => {
    if (finished) return;
    const parsed = parsePwaStreamEvent(name, String(event.data));
    if (!parsed) return;
    if (parsed.type === "progress") return handlers.onProgress(parsed.data);
    finish();
    if (parsed.type === "result") handlers.onResult(parsed.data);
    else handlers.onError(parsed.message);
  };
  source.addEventListener("progress", handle("progress"));
  source.addEventListener("result", handle("result"));
  source.addEventListener("server-error", handle("server-error"));
  source.onerror = () => {
    if (finished) return;
    finish();
    handlers.onError(
      "Could not start or continue the export. You may not have access to this course, another export may already be running, or the connection was lost.",
    );
  };
  return () => {
    if (!finished) finish();
  };
}

/** Dry-run analysis (no downloads); resolves with the report. */
export function analyzePwa(courseId: string): Promise<PwaReport> {
  return apiClient.get<PwaReport>(`/api/pwa/analyze/${encodeURIComponent(courseId)}`);
}

/** The server returns a root-relative downloadUrl; prefix the API base when one is configured. */
export function resolvePwaDownloadUrl(downloadUrl: string | null | undefined): string | null {
  if (!downloadUrl) return null;
  return /^https?:\/\//i.test(downloadUrl) ? downloadUrl : `${API_BASE_URL}${downloadUrl}`;
}
