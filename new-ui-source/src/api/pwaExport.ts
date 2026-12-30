// Client for the "Export PWA" feature (server: lib/pwa/*).
//   POST /api/pwa/export/:courseid                  starts a job -> { jobId }   (state-changing, so never a GET)
//   GET  /api/pwa/export/:courseid/:jobid/events    Server-Sent Events of that job: `progress`* then `result` (or `server-error`)
//   GET  /api/pwa/download/:courseid/:jobid         the finished zip
//   POST /api/pwa/analyze/:courseid                 dry run, JSON report
//   GET  /api/pwa/cdn-status/:courseid              is CDN publishing available? -> { available, environment | reason }
//   POST /api/pwa/cdn-publish/:courseid/:jobid      publish a finished export to the CDN -> { publishId }
//   GET  /api/pwa/cdn-publish/:courseid/:publishId/events   SSE: `progress`* then `result` (or `server-error`)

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

/** Where in the editor an issue lives; ids of the content items from the page down to the affected component. */
export interface PwaIssueTarget {
  pageId: string;
  articleId?: string;
  blockId?: string;
  componentId?: string;
}

/** Friendly, located finding built by the server (lib/pwa/issues.js). Absent on reports from older servers. */
export interface PwaReportIssue {
  severity: "error" | "warning";
  code: string;
  /** "validation": errors/warnings of the checks; "offline": content that is not available offline. */
  origin?: "validation" | "offline";
  title: string;
  /** Technical text of the underlying finding (shown folded away). */
  detail: string;
  suggestion: string;
  /** e.g. Page “Intro” › Block “Welcome” › Component “text”; null when the finding is not in course content. */
  location: string | null;
  /** How many other places have the same problem. */
  more: number;
  target: PwaIssueTarget | null;
  url: string;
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
  /** Friendly, located issues (errors first); when present the UI shows these instead of the raw lists above. */
  issues?: PwaReportIssue[];
  /** Complete counts of everything found (the issues list is capped), and whether the list was cut. */
  issueTotals?: { errors: number; warnings: number };
  issuesTruncated?: boolean;
  /** Identity baked into the package (present on exports made by a recent server). */
  app?: { name: string; nameSource: string; icon: { source: string; mode: string } };
}

/** Optional author inputs for the export POST. */
export interface PwaStartOptions {
  appName?: string;
  /** data:image/(png|jpeg|webp);base64,... */
  iconDataUrl?: string;
  acknowledgeWarnings?: boolean;
}

export type PwaCdnStatus = { available: true; environment?: string } | { available: false; reason?: string };

export interface PwaCdnProgressEvent {
  step: "prepare" | "upload" | "done" | string;
  message: string;
}

export interface PwaCdnResult {
  url: string;
  versionUrl?: string;
  courseFolder?: string;
  version?: string | number;
  deployedAt?: string;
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
  | { type: "error"; message: string; code?: string; details?: unknown };

export type PwaCdnStreamEvent =
  | { type: "progress"; data: PwaCdnProgressEvent }
  | { type: "result"; data: PwaCdnResult }
  | { type: "error"; message: string; code?: string; details?: unknown };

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
    return parseServerError(obj, "The export failed.");
  }
  return null;
}

function parseServerError(obj: Record<string, unknown>, fallback: string): { type: "error"; message: string; code?: string; details?: unknown } {
  const event: { type: "error"; message: string; code?: string; details?: unknown } = {
    type: "error",
    message: typeof obj.message === "string" && obj.message ? obj.message : fallback,
  };
  if (typeof obj.code === "string" && obj.code) event.code = obj.code;
  if (obj.details !== undefined) event.details = obj.details;
  return event;
}

/** Parse one named SSE message of a CDN publish stream. Returns null for unknown/garbled messages. */
export function parsePwaCdnStreamEvent(eventName: string, rawData: string): PwaCdnStreamEvent | null {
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
    return { type: "progress", data: { step: obj.step, message: typeof obj.message === "string" ? obj.message : "" } };
  }
  if (eventName === "result") {
    if (typeof obj.url !== "string" || !obj.url) return null;
    return { type: "result", data: obj as unknown as PwaCdnResult };
  }
  if (eventName === "server-error") return parseServerError(obj, "Publishing to the CDN failed.");
  return null;
}

export function pwaExportUrl(courseId: string): string {
  return `${API_BASE_URL}/api/pwa/export/${encodeURIComponent(courseId)}`;
}

export function pwaExportEventsUrl(courseId: string, jobId: string): string {
  return `${pwaExportUrl(courseId)}/${encodeURIComponent(jobId)}/events`;
}

/** Marker header required by the server on job-starting POSTs (a custom header cannot be sent cross-site). */
const PWA_REQUEST_OPTIONS = { headers: { "X-Requested-With": "XMLHttpRequest" } };

export type StartPwaJob = (courseId: string, options?: PwaStartOptions) => Promise<{ jobId: string }>;

/** Only the fields that were actually provided are sent (the server treats every field as optional). */
export function buildPwaExportBody(options: PwaStartOptions | undefined): PwaStartOptions | undefined {
  if (!options) return undefined;
  const body: PwaStartOptions = {};
  if (options.appName) body.appName = options.appName;
  if (options.iconDataUrl) body.iconDataUrl = options.iconDataUrl;
  if (options.acknowledgeWarnings) body.acknowledgeWarnings = true;
  return Object.keys(body).length ? body : undefined;
}

const defaultStartJob: StartPwaJob = (courseId, options) =>
  apiClient.post<{ jobId: string }>(`/api/pwa/export/${encodeURIComponent(courseId)}`, buildPwaExportBody(options), PWA_REQUEST_OPTIONS);

/** The server returns a root-relative downloadUrl; make it absolute against the API base when one is configured. */
export function pwaDownloadUrl(courseId: string, jobId: string): string {
  return `${API_BASE_URL}/api/pwa/download/${encodeURIComponent(courseId)}/${encodeURIComponent(jobId)}`;
}

export interface PwaExportHandlers {
  onProgress: (event: PwaProgressEvent) => void;
  onResult: (result: PwaExportResult) => void;
  /** `code` is the machine-readable error code the server sent, if any (e.g. PWA_ICON_INVALID). */
  onError: (message: string, code?: string, details?: unknown) => void;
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
 * Starts an export (POST) and then streams that job's progress (GET .../events). Returns a cancel function
 * (closes the stream; the server job itself keeps running to completion). The stream is closed as soon as a
 * terminal event arrives. Reconnecting EventSource connections are harmless: the events route only observes
 * an existing job and never starts one.
 */
export function startPwaExport(
  courseId: string,
  handlers: PwaExportHandlers,
  factory: EventSourceFactory = defaultFactory,
  startJob: StartPwaJob = defaultStartJob,
  options?: PwaStartOptions,
): () => void {
  let finished = false;
  let source: EventSourceLike | null = null;
  const finish = () => {
    finished = true;
    source?.close();
  };
  const handle = (name: string) => (event: MessageEvent) => {
    if (finished) return;
    const parsed = parsePwaStreamEvent(name, String(event.data));
    if (!parsed) return;
    if (parsed.type === "progress") return handlers.onProgress(parsed.data);
    finish();
    if (parsed.type === "result") handlers.onResult(parsed.data);
    else if (parsed.details === undefined) handlers.onError(parsed.message, parsed.code);
    else handlers.onError(parsed.message, parsed.code, parsed.details);
  };
  startJob(courseId, options).then(
    ({ jobId }) => {
      if (finished) return; // cancelled while the POST was in flight (the job still runs on the server)
      source = factory(pwaExportEventsUrl(courseId, jobId));
      source.addEventListener("progress", handle("progress"));
      source.addEventListener("result", handle("result"));
      source.addEventListener("server-error", handle("server-error"));
      source.onerror = () => {
        if (finished) return;
        finish();
        handlers.onError("The connection to the export was lost. The export may still be running on the server; try again in a moment.");
      };
    },
    (error: unknown) => {
      if (finished) return;
      finished = true;
      handlers.onError(error instanceof Error && error.message ? error.message : "Could not start the export.", errorCode(error));
    },
  );
  return () => {
    if (!finished) finish();
  };
}

/** Dry-run analysis (no downloads); resolves with the report. */
export function analyzePwa(courseId: string): Promise<PwaReport> {
  return apiClient.post<PwaReport>(`/api/pwa/analyze/${encodeURIComponent(courseId)}`, undefined, PWA_REQUEST_OPTIONS);
}

/** The server returns a root-relative downloadUrl; prefix the API base when one is configured. */
export function resolvePwaDownloadUrl(downloadUrl: string | null | undefined): string | null {
  if (!downloadUrl) return null;
  return /^https?:\/\//i.test(downloadUrl) ? downloadUrl : `${API_BASE_URL}${downloadUrl}`;
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : undefined;
}

export function pwaCdnStatusUrl(courseId: string): string {
  return `/api/pwa/cdn-status/${encodeURIComponent(courseId)}`;
}

export function pwaCdnPublishUrl(courseId: string, jobId: string): string {
  return `/api/pwa/cdn-publish/${encodeURIComponent(courseId)}/${encodeURIComponent(jobId)}`;
}

export function pwaCdnPublishEventsUrl(courseId: string, publishId: string): string {
  return `${API_BASE_URL}/api/pwa/cdn-publish/${encodeURIComponent(courseId)}/${encodeURIComponent(publishId)}/events`;
}

/** Is CDN publishing configured for this course's environment? Resolves { available: false } on any failure. */
export async function getPwaCdnStatus(courseId: string): Promise<PwaCdnStatus> {
  try {
    const status = await apiClient.get<PwaCdnStatus>(pwaCdnStatusUrl(courseId));
    if (status && typeof status === "object" && status.available === true) return status;
    return { available: false, reason: (status as { reason?: string } | undefined)?.reason };
  } catch (error) {
    return { available: false, reason: error instanceof Error && error.message ? error.message : "the status could not be checked" };
  }
}

export type StartPwaPublish = (courseId: string, jobId: string) => Promise<{ publishId: string }>;

const defaultStartPublish: StartPwaPublish = (courseId, jobId) =>
  apiClient.post<{ publishId: string }>(pwaCdnPublishUrl(courseId, jobId), undefined, PWA_REQUEST_OPTIONS);

export interface PwaCdnPublishHandlers {
  onProgress: (event: PwaCdnProgressEvent) => void;
  onResult: (result: PwaCdnResult) => void;
  onError: (message: string, code?: string) => void;
}

/** Publishes a finished export to the CDN (POST) and streams its progress. Returns a cancel function. */
export function startPwaCdnPublish(
  courseId: string,
  jobId: string,
  handlers: PwaCdnPublishHandlers,
  factory: EventSourceFactory = defaultFactory,
  startPublish: StartPwaPublish = defaultStartPublish,
): () => void {
  let finished = false;
  let source: EventSourceLike | null = null;
  const finish = () => {
    finished = true;
    source?.close();
  };
  const handle = (name: string) => (event: MessageEvent) => {
    if (finished) return;
    const parsed = parsePwaCdnStreamEvent(name, String(event.data));
    if (!parsed) return;
    if (parsed.type === "progress") return handlers.onProgress(parsed.data);
    finish();
    if (parsed.type === "result") handlers.onResult(parsed.data);
    else handlers.onError(parsed.message, parsed.code);
  };
  startPublish(courseId, jobId).then(
    ({ publishId }) => {
      if (finished) return;
      source = factory(pwaCdnPublishEventsUrl(courseId, publishId));
      source.addEventListener("progress", handle("progress"));
      source.addEventListener("result", handle("result"));
      source.addEventListener("server-error", handle("server-error"));
      source.onerror = () => {
        if (finished) return;
        finish();
        handlers.onError("The connection to the CDN publish was lost. It may still be running on the server; try again in a moment.");
      };
    },
    (error: unknown) => {
      if (finished) return;
      finished = true;
      handlers.onError(error instanceof Error && error.message ? error.message : "Could not start publishing to the CDN.", errorCode(error));
    },
  );
  return () => {
    if (!finished) finish();
  };
}
