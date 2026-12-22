// HTTP client wrapper for API requests.
// Adapted for the Adapt engine embed at /new: same-origin cookie session
// (no Bearer/localStorage), plain JSON bodies (the engine does not understand
// Headroom-compressed payloads). Auth/session handling lives in the auth context.

import { API_BASE_URL } from "@/utils/constants";
import { redirectToLogin } from "@/utils/authRedirect";
import { saveDraftsToSession } from "@/helpers/draftStore";
import { isSchemaEndpoint, relabelSchemaForStudio } from "@/helpers/studioSchemaLabels";

export interface RequestOptions extends RequestInit {
  headers?: Record<string, string>;
}

class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string = API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  private getHeaders(): Record<string, string> {
    return { "Content-Type": "application/json" };
  }

  async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    // PERF-GUARD:BEGIN client-write-invalidation | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
    const isWrite = !!options.method && options.method !== "GET";
    if (isWrite) {
      // Writes invalidate every in-flight read join, at start and at end (see get()).
      this.inflight.clear();
      return this.send<T>(endpoint, options).finally(() => this.inflight.clear());
    }
    return this.send<T>(endpoint, options);
  }

  // PERF-GUARD:END client-write-invalidation
  private async send<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const headers = { ...this.getHeaders(), ...options.headers };

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        credentials: "same-origin", // carry the engine session cookie
      });

      if (!response.ok) {
        // Session expired/dropped mid-use. The new UI has no login page of its
        // own (see AuthContext) - redirectToLogin() sends the user wherever
        // the classic UI itself would (external SSO if configured, otherwise
        // /classic's own login form). Tell them why they're being moved
        // instead of a silent bounce, which used to leave people wondering
        // what just happened. redirectToLogin()'s own guard collapses this
        // with any other concurrent caller (e.g. AuthContext's initial check)
        // into a single redirect, so this is safe to call unconditionally.
        if (response.status === 401) {
          // Keep unsaved drafts (e.g. Custom CSS) so the page can restore them after login.
          saveDraftsToSession();
          redirectToLogin("Your session has expired. Please log in again.");
        }
        const error = await response.json().catch(() => ({ message: response.statusText }));
        // Some services (e.g. plugins/services/ai-tutor) respond with a
        // `{ success: false, error }` envelope instead of `{ message }` — fall
        // back to that field too so callers see the server's real error text.
        const err = new Error(error.message || error.error || error.statusCode || `HTTP ${response.status}`);
        (err as Error & { status?: number }).status = response.status;
        // Machine-readable code some endpoints send (e.g. the PWA routes: PWA_ICON_INVALID).
        if (typeof error.code === "string") (err as Error & { code?: string }).code = error.code;
        // Keep the structured details the server sent (e.g. Knowledge Hub's own response) for callers that show them.
        (err as Error & { details?: unknown }).details = error.details;
        throw err;
      }

      const data = await response.json();
      // Plugin schemas are shared with the classic tool and use "article"/"block"; Studio shows
      // "section"/"content group". Display text only - see helpers/studioSchemaLabels.ts.
      if ((!options.method || options.method === "GET") && isSchemaEndpoint(endpoint)) {
        return relabelSchemaForStudio(data) as T;
      }
      return data;
    } catch (error) {
      console.error("API Error:", error);
      throw error;
    }
  }

  // PERF-GUARD:BEGIN client-get-coalescing | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
  // In-flight GET coalescing (NOT a cache): identical concurrent reads share one network request, and
  // nothing is retained once it settles, so no read can ever be older than the request that started it.
  // The editor/setup pages fire the same course/config GET 2-3x in parallel on open.
  // Freshness rules: (1) every caller gets its own deep copy (callers mutate what they read);
  // (2) any write clears the table when it starts AND when it ends, so a GET issued after a write
  // completed can never join a read that started before that write; (3) only plain, idempotent
  // reads of known data endpoints are joined (never mutating GETs such as /api/duplicatecourse).
  private inflight = new Map<string, Promise<unknown>>();
  private static readonly COALESCIBLE =
    /^\/api\/(content\/|componenttype(?=[/?]|$)|extensiontype(?=[/?]|$)|themetype(?=[/?]|$)|menutype(?=[/?]|$)|user(?=[/?]|$)|my\/|shared\/|asset\/query(?=[/?]|$)|autocomplete\/)/;

  /**
   * Drop every in-flight read join. Writes that do NOT go through this client (multipart uploads, imports) must
   * call this around the request - use writeFetch() below - or a read issued right after them could join a read
   * that started before the write finished.
   */
  invalidate(): void {
    this.inflight.clear();
  }

  async get<T>(endpoint: string, options?: RequestOptions): Promise<T> {
    // Callers that pass options (abort signals, custom headers) keep their own request.
    if (options || !ApiClient.COALESCIBLE.test(endpoint)) {
      return this.request<T>(endpoint, { ...options, method: "GET" });
    }
    let shared = this.inflight.get(endpoint) as Promise<T> | undefined;
    if (!shared) {
      const started: Promise<T> = this.request<T>(endpoint, { method: "GET" }).finally(() => {
        if (this.inflight.get(endpoint) === started) this.inflight.delete(endpoint);
      });
      this.inflight.set(endpoint, started);
      shared = started;
    }
    return JSON.parse(JSON.stringify(await shared)) as T;
  }

  // PERF-GUARD:END client-get-coalescing
  async post<T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async put<T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async patch<T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async delete<T>(endpoint: string, options?: RequestOptions): Promise<T> {
    return this.request<T>(endpoint, { ...options, method: "DELETE" });
  }
}

export const apiClient = new ApiClient();

// PERF-GUARD:BEGIN client-write-fetch | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
/**
 * fetch() for WRITES that cannot go through apiClient (multipart uploads, imports): identical to fetch(), but
 * clears the client's in-flight read joins when it starts and when it ends, exactly like apiClient's own writes.
 */
export async function writeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  apiClient.invalidate();
  try {
    return await fetch(input, init);
  } finally {
    apiClient.invalidate();
  }
}
// PERF-GUARD:END client-write-fetch
