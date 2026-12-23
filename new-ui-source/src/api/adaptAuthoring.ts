// Adapter between the /new UI and the Adapt authoring engine's REST API.
// Maps engine endpoints/shapes to what the UI components expect. Same-origin
// cookie session is handled by ./client. This is the single integration seam:
// keep engine-specific endpoint knowledge here, not in the pages.

import { apiClient, writeFetch } from "./client";
import { stripHtmlToText } from "@/utils/format";
import type { ImportResult } from "../types/storyboardImport";
import {
  buildGraphicField,
  buildImageAsMedia,
  buildMediaField,
  classifyLaerdalMedia,
  filenameFromLink,
  imageFromGraphic,
  imageFromMediaPoster,
  LAERDAL_MEDIA_COMPONENT,
  mediaFromComponent,
  mediaAssetRefs,
  mergeProperties,
  normalizeLaerdalMedia,
  resolveAssetUrl,
  type ImageData,
  type MediaData,
} from "@/components/storyboard/mediaMapping";
// Placeholder-title filtering is a Storyboard concern — the helpers live in
// the Storyboard folder and are used here only by the storyboard read/write
// projectors (getCourseStoryboardBlocks / saveStoryboardToCourse).
import {
  isDefaultSchemaTitle,
  storyboardLabel,
} from "@/components/storyboard/placeholderTitles";
import { reverseKind, isAssessmentComponentKind } from "./componentMapping";
import { parseAssessmentData, buildAssessmentFields, type AssessmentKind, type AssessmentData } from "@/types/storyboard";
export {
  TRACKING_ANALYTICS_EXTENSION_NAME_BY_KEY,
  defaultTrackingAnalyticsSettings,
  getTrackingAnalyticsSettings,
  saveTrackingAnalyticsSettings,
} from "../helpers/trackingAnalyticsHelper";
export type { TrackingAnalyticsSettings } from "../helpers/trackingAnalyticsHelper";
import {
  NEW_CONTENT_GROUP_TITLE,
  NEW_SECTION_TITLE,
  NEW_TOPIC_TITLE,
} from "../constants/structureDefaults";

// ── Current user ────────────────────────────────────────────────────────────
// GET /api/user/me → the session user, enriched with rolesAsName by the engine.
export interface CurrentUser {
  _id: string;
  email: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  rolesAsName?: string[];
  _tenantId?: string;
}

export function getCurrentUser(): Promise<CurrentUser> {
  return apiClient.get<CurrentUser>("/api/user/me");
}

export function logout(): Promise<unknown> {
  return apiClient.post("/api/logout");
}

// ── User lookup ──────────────────────────────────────────────────────────────

export interface UserSummary {
  _id: string;
  email: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Search users by partial email address within the current instance.
 * Uses GET /api/user?search[email]=... and returns up to `limit` users.
 */
export async function searchUsersByEmailQuery(query: string, limit = 8): Promise<UserSummary[]> {
  const trimmedQuery = query.trim();
  try {
    const users = trimmedQuery
      ? await apiClient.get<UserSummary[]>(
          `/api/user?search[email]=${encodeURIComponent(trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))}`
        )
      : await apiClient.get<UserSummary[]>("/api/user");
    if (!Array.isArray(users)) return [];

    const normalizedQuery = trimmedQuery.toLowerCase();
    const deduped = users.filter((user, index, array) => {
      const email = user.email?.toLowerCase();
      if (!email) return false;
      return array.findIndex((u) => u.email?.toLowerCase() === email) === index;
    });

    return deduped
      .sort((a, b) => {
        const aEmail = a.email.toLowerCase();
        const bEmail = b.email.toLowerCase();
        const aStartsWith = aEmail.startsWith(normalizedQuery);
        const bStartsWith = bEmail.startsWith(normalizedQuery);
        if (aStartsWith !== bStartsWith) return aStartsWith ? -1 : 1;
        return aEmail.localeCompare(bEmail);
      })
      .slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Find a user by exact email address.
 * Uses GET /api/user?search[email]=... which does a case-insensitive regex search;
 * we then filter client-side for an exact match.
 * Returns null if no user found or on error.
 */
export async function findUserByEmail(email: string): Promise<UserSummary | null> {
  try {
    // Escape regex metacharacters before the backend uses this value in new RegExp().
    // encodeURIComponent alone does not escape chars like ( ) . * + ? [ { \ ^ $ |
    // which would cause the server's RegExp constructor to throw or enable ReDoS.
    const escapedEmail = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await apiClient.get<UserSummary[]>(
      `/api/user?search[email]=${encodeURIComponent(escapedEmail)}`
    );
    if (!Array.isArray(users)) return null;
    return users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetch a single user by their ObjectId.
 * Uses GET /api/user/:id
 */
export async function getUserById(userId: string): Promise<UserSummary | null> {
  try {
    const user = await apiClient.get<UserSummary>(`/api/user/${userId}`);
    return user ?? null;
  } catch {
    return null;
  }
}

/**
 * Every active user in the instance — the same roster shown in User
 * Management (GET /api/user, unfiltered). Excludes any user explicitly
 * flagged inactive (`active === false`, set via the disable-user action);
 * the field isn't declared on the schema and isn't returned by every
 * deployment, so users without it are treated as active.
 */
export async function getActiveUsers(): Promise<UserSummary[]> {
  const users = await apiClient.get<Array<UserSummary & { active?: boolean }>>("/api/user");
  if (!Array.isArray(users)) return [];
  return users
    .filter((u) => u.active !== false && !!u.email)
    .map(({ _id, email, firstName, lastName }) => ({ _id, email, firstName, lastName }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

// Instance display name for the header. Reads `domainName` from the client config
// (GET /config/config.json). Falls back to "Local Instance" when unset (local/dev).
export async function getInstanceName(): Promise<string> {
  try {
    const cfg = await apiClient.get<{ domainName?: string }>("/config/config.json");
    return (cfg?.domainName ?? "").trim() || "Local Instance";
  } catch {
    return "Local Instance";
  }
}

export async function getMaxFileUploadSize(): Promise<string> {
  try {
    const cfg = await apiClient.get<{ maxFileUploadSize?: string }>("/config/config.json");
    return (cfg?.maxFileUploadSize ?? "").trim() || "600MB";
  } catch {
    return "600MB";
  }
}

// ── Assets ───────────────────────────────────────────────────────────────────
export interface Asset {
  _id: string;
  title?: string;
  filename?: string;
  mimeType?: string;
  thumbnailPath?: string;
  path?: string;
}

export type AssetKind = "image" | "audio" | "video" | "other" | "h5p";

// Query assets of a given kind from the engine asset manager.
// GET /api/asset/query?search[mimeType]=<kind>
// H5P is a `.h5p` (zip) file — the DAM stores those under the generic
// `application/…` mimetypes rather than a well-known prefix. So for `h5p` we
// query WITHOUT the mimeType filter and narrow to .h5p files client-side.
// `other` is a generic/document asset bucket, so it should not pass a MIME
// filter to the server — the list is filtered client-side by `AssetFormat`.
export async function queryAssets(kind: AssetKind, search?: string): Promise<Asset[]> {
  const params = new URLSearchParams();
  if (kind !== "h5p" && kind !== "other") params.append("search[mimeType]", kind);
  if (search) params.append("search[title]", search);
  try {
    const result = await apiClient.get<Asset[]>(`/api/asset/query?${params}`);
    const list = Array.isArray(result) ? result : [];
    if (kind === "h5p") {
      return list.filter((a) => /\.h5p$/i.test(a.filename || a.title || ""));
    }
    return list;
  } catch {
    return [];
  }
}

// Query image assets (back-compat wrapper used by the cover-image picker).
export async function queryImages(search?: string): Promise<Asset[]> {
  return queryAssets("image", search);
}

// Upload a file as a new asset. Returns the new asset's _id.
export async function uploadAsset(
  file: File,
  title?: string,
  options?: {
    description?: string;
    tags?: string[];
    aiTutorCourseId?: string;
  }
): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("title", title ?? file.name);
  if (options?.description !== undefined) form.append("description", options.description);
  if (options?.aiTutorCourseId) form.append("aiTutorCourseId", options.aiTutorCourseId);
  if (options?.tags?.length) {
    const tagIds = await resolveOrCreateTagIds(options.tags);
    if (tagIds.length) form.append("tags", tagIds.join(","));
  }
  const res = await writeFetch("/api/asset", {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`Asset upload failed: ${res.statusText}`);
  const json = await res.json() as { _id: string };
  return json._id;
}

// ── Tags ─────────────────────────────────────────────────────────────────────
// Resolve tag titles to engine tag ObjectIds, creating any that don't exist yet.
// POST /api/content/tag with { title } is idempotent — returns existing if found.
export async function resolveOrCreateTagIds(tagTitles: string[]): Promise<string[]> {
  if (!tagTitles.length) return [];
  const results = await Promise.all(
    tagTitles.map(async (title) => {
      const tag = await apiClient.post<{ _id?: string; id?: string }>("/api/content/tag", { title });
      const id = tag._id ?? tag.id;
      if (!id) throw new Error(`Tag resolve/create did not return an id for "${title}"`);
      return id;
    })
  );
  return results;
}

// ── Dashboard courses ─────────────────────────────────────────────────────────
// Shape consumed by HomePage. `id` is a stable client key; `backendId` is the
// engine _id used for mutations.
export interface DashboardCourse {
  id: number;
  backendId: string;
  title: string;
  body: string;
  description: string;
  savedDate: string;
  savedDateTs: number;
  imageUrl: string | null;
  heroAssetId: string | null;
  theme: "LIFE Theme" | "Vanilla Theme" | "Custom Theme";
  tags: string[];
  authorName?: string | null;
}

interface EngineCourse {
  _id: string;
  title?: string;
  displayTitle?: string;
  body?: string;
  description?: string;
  heroImage?: string | null;
  updatedAt?: string;
  tags?: Array<string | { title?: string }>;
  createdBy?: string | {
    _id?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
    name?: string;
    displayName?: string;
    fullName?: string;
  };
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

function courseAuthorName(createdBy: EngineCourse["createdBy"]): string | null {
  if (!createdBy) return null;

  if (typeof createdBy === "string") {
    const value = createdBy.trim();
    if (!value || OBJECT_ID.test(value)) return null;
    if (value.includes("@")) return value.split("@")[0].replace(/[._-]+/g, " ").trim() || null;
    return value;
  }

  const nameCandidates = [
    createdBy.name,
    createdBy.displayName,
    createdBy.fullName,
    [createdBy.firstName, createdBy.lastName].filter(Boolean).join(" ").trim(),
    createdBy.email?.split("@")[0]?.replace(/[._-]+/g, " ").trim(),
  ];

  const matchedName = nameCandidates.find((value): value is string => !!value && value.trim().length > 0);
  return matchedName?.trim() || null;
}

export function getCourseSummaryDescription(doc: Pick<EngineCourse, "body" | "description">): string {
  const bodyText = typeof doc.body === "string" ? stripHtmlToText(doc.body) : "";
  if (bodyText) return bodyText;
  const metadataText = typeof doc.description === "string" ? stripHtmlToText(doc.description) : "";
  return metadataText;
}

function toDashboardCourse(doc: EngineCourse, index: number): DashboardCourse {
  const ts = doc.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
  const heroAssetId = doc.heroImage && OBJECT_ID.test(doc.heroImage) ? doc.heroImage : null;
  return {
    id: index + 1,
    backendId: doc._id,
    title: doc.displayTitle?.trim() || doc.title?.trim() || "Untitled Course",
    body: typeof doc.body === "string" ? doc.body : "",
    description: getCourseSummaryDescription(doc),
    savedDate: ts
      ? new Date(ts).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
      : "",
    savedDateTs: ts,
    // Serve the hero image via the engine's asset-serve endpoint.
    imageUrl: heroAssetId ? `/api/asset/serve/${heroAssetId}` : null,
    heroAssetId,
    theme: "LIFE Theme",
    // Tags come back as refs or populated objects; keep only human-readable names.
    tags: Array.isArray(doc.tags)
      ? doc.tags
          .map((t) => (typeof t === "string" ? t : t?.title ?? ""))
          .filter((s): s is string => !!s && !OBJECT_ID.test(s))
      : [],
    authorName: courseAuthorName(doc.createdBy),
  };
}

export type CourseSort = "recent" | "alpha-asc" | "alpha-desc";

export interface CourseQuery {
  search?: string;      // free text, matched against the course title
  tags?: string[];      // tag _ids (see fetchDashboardTags) — matched with $all
  sort?: CourseSort;
}

// A stable, unique sort is REQUIRED for skip/limit to page deterministically —
// without a tiebreaker DocDB returns an undefined order that shifts between
// requests, so pages overlap/gap (duplicate & missing courses). _id is unique +
// indexed, so it settles ties; ObjectId is ~creation-ordered (newest-first = -1).
const SORT_OPERATORS: Record<CourseSort, Array<[string, string]>> = {
  recent:       [["updatedAt", "-1"], ["_id", "-1"]],
  // The dashboard displays displayTitle; sorting by the internal title makes
  // copied courses appear in the wrong alphabetical position.
  "alpha-asc":  [["displayTitle", "1"],  ["_id", "1"]],
  "alpha-desc": [["displayTitle", "-1"], ["_id", "1"]],
};

// Escape regex metacharacters so the server's `new RegExp(term, 'i')` treats the
// search as a literal substring (matches user intent + avoids 500s / ReDoS).
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// shared=false → my courses; shared=true → courses shared with me.
// Search / tags / sort are applied server-side via the same query shape the old
// UI uses; skip/limit page the *filtered* set so a user with 1000s of courses
// never pulls them all. limit=0 keeps the unpaginated behaviour for other callers.
export async function fetchDashboardCourses(
  shared = false,
  skip = 0,
  limit = 0,
  query: CourseQuery = {},
): Promise<DashboardCourse[]> {
  const endpoint = shared ? "/api/shared/course" : "/api/my/course";
  const params = new URLSearchParams();

  if (limit > 0) {
    params.set("operators[skip]", String(skip));
    params.set("operators[limit]", String(limit));
    for (const [field, dir] of SORT_OPERATORS[query.sort ?? "recent"]) {
      params.set(`operators[sort][${field}]`, dir);
    }
  }
  const term = query.search?.trim();
  if (term) {
    params.set("search[displayTitle]", escapeRegExp(term)); // displayTitle search
  }
  for (const tagId of query.tags ?? []) {
    params.append("search[tags][$all][]", tagId);
  }

  const qs = params.toString();
  const docs = await apiClient.get<EngineCourse[]>(qs ? `${endpoint}?${qs}` : endpoint);
  // Page by absolute offset so the client id/React key stays unique across pages.
  return Array.isArray(docs) ? docs.map((doc, i) => toDashboardCourse(doc, skip + i)) : [];
}

// The tag universe for the filter dropdown, sourced from the same autocomplete
// endpoint the old UI uses (not derived from the loaded course page, which is
// only a slice). Returns { title, id } — id is needed to filter courses by tag.
export async function fetchDashboardTags(term = ""): Promise<Array<{ title: string; id: string }>> {
  const qs = term.trim() ? `?term=${encodeURIComponent(term.trim())}` : "";
  const rows = await apiClient.get<Array<{ title?: string; _id?: string }>>(`/api/autocomplete/tag${qs}`);
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: Array<{ title: string; id: string }> = [];
  for (const row of rows) {
    const title = (row.title ?? "").trim();
    if (!title || !row._id || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ title, id: row._id });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

// Update course details — resolves tag titles to IDs before sending to the engine.
// Sends both `title` and `displayTitle` to keep the dashboard and course menu in sync.
export function isSafeLanguageCode(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) return false;
  if (/[\\/]/.test(trimmed)) return false;
  if (trimmed.includes("..") || trimmed.startsWith(".") || trimmed.endsWith(".")) return false;
  return /^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{2,8})*$/.test(trimmed);
}

export async function updateCourse(
  backendId: string,
  patch: {
    title?: string;
    displayTitle?: string;
    subtitle?: string;
    description?: string;
    body?: string;
    instruction?: string;
    heroAssetId?: string | null;
    tags?: string[];
    isShared?: boolean;
    shareWithUserIds?: string[];
    language?: string;
    direction?: "ltr" | "rtl";
  }
): Promise<unknown> {
  const updateData: Record<string, unknown> = {};
  if (patch.title !== undefined) updateData.title = patch.title;
  if (patch.displayTitle !== undefined) updateData.displayTitle = patch.displayTitle;
  if (patch.subtitle !== undefined) {
    updateData.subtitle = patch.subtitle;
    updateData._subtitle = patch.subtitle;
  }
  // Keep title and displayTitle in sync when only one is provided
  if (patch.title !== undefined && patch.displayTitle === undefined && patch.subtitle === undefined) {
    updateData.displayTitle = patch.title;
  }
  if (patch.description !== undefined) updateData.description = patch.description;
  if (patch.body !== undefined) updateData.body = patch.body;
  if (patch.instruction !== undefined) updateData.instruction = patch.instruction;
  if (patch.heroAssetId !== undefined) updateData.heroImage = patch.heroAssetId;
  if (patch.tags !== undefined) {
    updateData.tags = await resolveOrCreateTagIds(patch.tags);
  }
  if (patch.isShared !== undefined) updateData._isShared = patch.isShared;
  if (patch.shareWithUserIds !== undefined) updateData._shareWithUsers = patch.shareWithUserIds;
  const normalizedLanguage : string | undefined = patch.language?.trim();
  if (normalizedLanguage !== undefined) {
    if (!isSafeLanguageCode(normalizedLanguage)) {
      throw new Error("Invalid language code. Use a safe ISO-style value such as en, ar, or zh-CN.");
    }
  }

  const coursePromise = apiClient.put(`/api/content/course/${backendId}`, updateData);

  // _defaultLanguage and _defaultDirection live on the config document — fetch it by courseId to get its _id.
  if (patch.language !== undefined || patch.direction !== undefined) {
    const config = await apiClient.get<EngineConfigDetails>(`/api/content/config/${backendId}`);
    if (config._id) {
      const nextLanguage = (normalizedLanguage ?? (config._defaultLanguage ?? "").trim()).trim();
      const nextDirection = patch.direction ?? (
        nextLanguage ? (
          nextLanguage.toLowerCase().split(/[-_]/)[0] === "ar" ||
          nextLanguage.toLowerCase().split(/[-_]/)[0] === "he" ||
          nextLanguage.toLowerCase().split(/[-_]/)[0] === "ur"
            ? "rtl"
            : "ltr"
        ) : "ltr"
      );

      await apiClient.put(`/api/content/config/${config._id}`, {
        _courseId: backendId,
        _defaultLanguage: nextLanguage,
        _defaultDirection: nextDirection,
      });
    }
  }

  return coursePromise;
}

/** Grant selected users course access without removing existing collaborators. */
export async function addCourseCollaborators(courseId: string, userIds: string[]): Promise<void> {
  const requested = [...new Set(userIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (!requested.length) return;

  const course = await apiClient.get<Pick<EngineCourseDetails, "_isShared" | "_shareWithUsers">>(
    `/api/content/course/${courseId}`
  );
  if (course._isShared) return;

  const current = Array.isArray(course._shareWithUsers) ? course._shareWithUsers : [];
  const combined = [...new Set([...current, ...requested])];
  if (combined.length === current.length && combined.every((id) => current.includes(id))) return;

  await updateCourse(courseId, { shareWithUserIds: combined });
}

export function duplicateCourse(backendId: string): Promise<unknown> {
  return apiClient.get(`/api/duplicatecourse/${backendId}`);
}

export function deleteCourse(backendId: string): Promise<unknown> {
  return apiClient.delete(`/api/content/course/${backendId}`);
}

export interface CreateCourseInput {
  title: string;
  description?: string;
  body?: string;
  instanceId?: string;
  theme?: string;
  menuStyle?: string;
}

export interface CreatedCourse {
  id: string;
  title: string;
  description: string;
  createdAt: string | Date;
  updatedAt: string | Date;
  status: "Draft" | "Published" | "Archived";
  instanceId?: string;
  theme?: string;
  menuStyle?: string;
}

interface EnginePluginType {
  _id: string;
  name?: string;
  displayName?: string;
  theme?: string;
  properties?: Record<string, unknown>;
}

interface EngineExtensionType {
  _id: string;
  name?: string;
  displayName?: string;
  version?: string;
  targetAttribute?: string;
  properties?: Record<string, unknown>;
}

interface EngineCourseDetails {
  _id: string;
  title?: string;
  displayTitle?: string;
  subtitle?: string;
  _subtitle?: string;
  description?: string;
  body?: string;
  instruction?: string;
  heroImage?: string | null;
  tags?: Array<string | { _id: string; title?: string }>;
  _isShared?: boolean;
  _shareWithUsers?: string[];
  themeVariables?: Record<string, unknown>;
  themeSettings?: Record<string, Record<string, unknown>>;
  _themePreset?: string;
  menuSettings?: CourseMenuSettings;
}

interface EngineConfigDetails {
  _id?: string;
  _courseId?: string;
  _theme?: string;
  _menu?: string;
  _themePreset?: string;
  _defaultLanguage?: string;
  _defaultDirection?: "ltr" | "rtl";
  // Map of installed extensions, keyed by the plugin's bower `extension` field
  // (e.g. "course-menu"); each entry carries the full bower `name`.
  _enabledExtensions?: Record<string, { _id: string; name: string; version?: string; targetAttribute?: string }>;
  // Config-location extension settings (enable toggles etc.).
  _extensions?: Record<string, unknown>;
}

export interface CourseBootstrapData {
  courseId: string;
  title: string;
  displayTitle: string;
  subtitle: string;
  body: string;
  description: string;
  instruction: string;
  heroAssetId: string | null;
  tags: string[];
  isShared: boolean;
  shareWithUserIds: string[];
  themeName: string;
  menuName: string;
  themeVariables: Record<string, unknown>;
  themeSettings: Record<string, unknown>;
  themePresetId: string;
  language: string;
}

function normalize(v?: string): string {
  return (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function scorePluginMatch(plugin: EnginePluginType, label: string, kind: "theme" | "menu"): number {
  const target = normalize(label);
  const name = normalize(plugin.name);
  const display = normalize(plugin.displayName);
  if (!target) return 0;

  if (target === name || target === display) return 100;
  if (name.includes(target) || display.includes(target)) return 90;

  const keywordsByLabel: Record<string, string[]> = kind === "theme"
    ? {
        lifetheme: ["life"],
        vanillatheme: ["vanilla"],
        customtheme: ["custom"]
      }
    : {
        lifemenu: ["life"],
        overviewmenu: ["overview"],
        boxmenu: ["box"]
      };

  const keywords = keywordsByLabel[target] || [];
  if (!keywords.length) return 0;

  const hitCount = keywords.filter((k) => name.includes(k) || display.includes(k)).length;
  if (!hitCount) return 0;

  // A generic keyword (e.g. "life") matches BOTH a base plugin and its
  // versioned variant (adapt-laerdal-life AND adapt-laerdal-life-v2) — without
  // this, "LIFE Theme" could resolve to whichever variant happens to come
  // first in the API's response order. Deprioritise a candidate carrying an
  // unrequested "vN" suffix so the base plugin wins unless the label itself
  // asked for that variant (e.g. a future "LIFE Theme v2" label).
  const variantSuffix = /v\d+$/;
  const candidateIsVariant = variantSuffix.test(name) || variantSuffix.test(display);
  const targetIsVariant = variantSuffix.test(target);
  const variantPenalty = candidateIsVariant && !targetIsVariant ? 5 : 0;

  return 70 + hitCount - variantPenalty;
}

function resolvePluginId(options: EnginePluginType[], label: string, kind: "theme" | "menu"): string | null {
  let best: { id: string; score: number } | null = null;
  for (const option of options) {
    const score = scorePluginMatch(option, label, kind);
    if (!option._id || score <= 0) continue;
    if (!best || score > best.score) {
      best = { id: option._id, score };
    }
  }
  return best?.id ?? null;
}

function resolveBestPluginOption(options: EnginePluginType[], label: string, kind: "theme" | "menu"): EnginePluginType | null {
  let best: { score: number; option: EnginePluginType } | null = null;

  for (const option of options) {
    const score = scorePluginMatch(option, label, kind);
    if (score <= 0) continue;

    if (!best || score > best.score) {
      best = { score, option };
    }
  }

  return best?.option ?? null;
}

let themeTypesPromise: Promise<EnginePluginType[]> | null = null;

async function getThemeTypes(): Promise<EnginePluginType[]> {
  if (!themeTypesPromise) {
    themeTypesPromise = apiClient.get<EnginePluginType[]>("/api/themetype")
      .then((rows) => Array.isArray(rows) ? rows : [])
      .catch((error) => {
        themeTypesPromise = null;
        throw error;
      });
  }

  return themeTypesPromise;
}

function getThemeTypeVariablesSchema(plugin: EnginePluginType | null | undefined): Record<string, unknown> | null {
  const properties = plugin?.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return null;
  }

  const variables = (properties as Record<string, unknown>).variables;
  if (!variables || typeof variables !== 'object' || Array.isArray(variables)) {
    return null;
  }

  return variables as Record<string, unknown>;
}

export async function getThemeTypeVariablesSchemaByName(pluginName: string): Promise<Record<string, unknown> | null> {
  const rows = await getThemeTypes();
  const match = rows.find((row) => row.name === pluginName);
  return getThemeTypeVariablesSchema(match);
}

export async function getThemeTypeVariablesSchemaByLabel(label: string): Promise<Record<string, unknown> | null> {
  const rows = await getThemeTypes();
  const match = resolveBestPluginOption(rows, label, "theme");
  if (!match) return null;

  return getThemeTypeVariablesSchema(match);
}

async function getMenuTypes(): Promise<EnginePluginType[]> {
  const rows = await apiClient.get<EnginePluginType[]>("/api/menutype");
  return Array.isArray(rows) ? rows : [];
}

function toOptionLabel(row: EnginePluginType): string {
  return (row.displayName || row.name || "").trim();
}

export async function getAuthoringThemeOptions(): Promise<string[]> {
  const rows = await getThemeTypes();
  return rows.map(toOptionLabel).filter(Boolean);
}

export async function getAuthoringMenuOptions(): Promise<string[]> {
  const rows = await getMenuTypes();
  return rows.map(toOptionLabel).filter(Boolean);
}

export interface ThemePreset {
  _id: string;
  displayName: string;
  parentTheme: string;
  properties: Record<string, unknown>;
}

// Applies a theme plugin to the course by resolving human-readable theme label.
export async function saveThemeForCourse(courseId: string, themeLabel: string): Promise<void> {
  const themes = await getThemeTypes();
  const themeId = resolvePluginId(themes, themeLabel, "theme");
  if (themeId) {
    await applyThemeToCourse(courseId, themeId);
  }
}

// Returns the legacy parentTheme key used by preset APIs.
export async function getThemePresetParentTheme(themeLabel: string): Promise<string | null> {
  const themes = await getThemeTypes();
  const bestTheme = resolveBestPluginOption(themes, themeLabel, "theme");
  if (!bestTheme) return null;
  return bestTheme.theme || null;
}

export async function saveThemeVariables(
  courseId: string,
  themeVariables: Record<string, unknown>,
  onScreen?: Record<string, unknown>
): Promise<void> {
  const variables = { ...themeVariables };
  delete variables._onScreen;
  const patch: Record<string, unknown> = { themeVariables: variables };
  if (onScreen) {
    const [course, config, schemas] = await Promise.all([
      apiClient.get<EngineCourseDetails>(`/api/content/course/${courseId}`),
      apiClient.get<EngineConfigDetails>(`/api/content/config/${courseId}`),
      getThemeSettingsSchemaByLevel(),
    ]);
    const key = findAppliedPluginSchemaKey(schemas.course, config._theme ?? "");
    if (!key || !schemas.course[key].properties?._onScreen) {
      throw new Error("The selected theme does not support global On Screen Classes.");
    }
    patch.themeSettings = {
      ...course.themeSettings,
      [key]: { ...course.themeSettings?.[key], _onScreen: onScreen },
    };
  }
  await apiClient.put(`/api/content/course/${courseId}`, patch);
}

export async function getThemePresets(parentTheme?: string): Promise<ThemePreset[]> {
  try {
    const rows = await apiClient.get<ThemePreset[]>("/api/content/themepreset");
    const all = Array.isArray(rows) ? rows : [];
    if (!parentTheme) return all;
    return all.filter((preset) => preset.parentTheme === parentTheme);
  } catch {
    return [];
  }
}

export async function saveThemePreset(
  displayName: string,
  parentTheme: string,
  properties: Record<string, unknown>
): Promise<ThemePreset> {
  return apiClient.post<ThemePreset>("/api/content/themepreset", { displayName, parentTheme, properties });
}

export async function applyThemePreset(presetId: string, courseId: string): Promise<void> {
  await apiClient.post(`/api/themepreset/${presetId}/makeitso/${courseId}`);
}

export async function renameThemePreset(presetId: string, displayName: string): Promise<void> {
  await apiClient.put(`/api/content/themepreset/${presetId}`, { displayName });
}

export async function deleteThemePreset(presetId: string): Promise<void> {
  await apiClient.delete(`/api/content/themepreset/${presetId}`);
}

async function applyThemeToCourse(courseId: string, themeId: string): Promise<void> {
  await apiClient.post(`/api/theme/${themeId}/makeitso/${courseId}`);
}

async function applyMenuToCourse(courseId: string, menuId: string): Promise<void> {
  await apiClient.post(`/api/menu/${menuId}/makeitso/${courseId}`);
}

export async function applyMenuSelectionToCourse(courseId: string, menuLabel: string): Promise<void> {
  const label = (menuLabel || "").trim();
  if (!label) return;
  const menus = await getMenuTypes();
  const menuId = resolvePluginId(menus, label, "menu");
  if (!menuId) return;
  await applyMenuToCourse(courseId, menuId);
}

async function applyCourseSelections(courseId: string, themeLabel?: string, menuLabel?: string): Promise<void> {
  const shouldApplyTheme = !!themeLabel?.trim();
  const shouldApplyMenu = !!menuLabel?.trim();
  if (!shouldApplyTheme && !shouldApplyMenu) return;

  const [themes, menus] = await Promise.all([
    shouldApplyTheme ? getThemeTypes() : Promise.resolve([]),
    shouldApplyMenu ? getMenuTypes() : Promise.resolve([]),
  ]);

  if (themeLabel) {
    const themeId = resolvePluginId(themes, themeLabel, "theme");
    if (themeId) {
      await applyThemeToCourse(courseId, themeId);
    }
  }

  if (menuLabel) {
    const menuId = resolvePluginId(menus, menuLabel, "menu");
    if (menuId) {
      await applyMenuToCourse(courseId, menuId);
    }
  }
}

export async function createCourse(
  input: CreateCourseInput,
  opts?: { skipDefaultSeed?: boolean }
): Promise<CreatedCourse> {
  const created = await apiClient.post<CreatedCourse>("/api/courses", input);

  // The generic course-creation route leaves `_buttons` as the engine
  // schema's own broken "" default (see ensureCourseButtonDefaults) — fix it
  // up front so this course never hits the question-component crash at all.
  await ensureCourseButtonDefaults(created.id);

  // skipDefaultSeed: the "Create with AI" wizard (HomePage) needs a course
  // with a root topic and nothing else, so Samaritan's course-outline
  // reasoning (which checks for zero existing articles/blocks/components)
  // populates this course directly instead of creating a second, orphaned
  // one - seedDefaultStructure's placeholder article/block/component would
  // defeat that check and get left behind as clutter alongside the real
  // AI-generated content.
  if (!opts?.skipDefaultSeed) {
    try {
      await seedDefaultStructure(created.id);
    } catch (err) {
      console.warn("Failed to seed default course structure", err);
    }
  }

  try {
    await applyCourseSelections(created.id, input.theme, input.menuStyle);
  } catch (err) {
    console.warn("Failed to apply theme/menu selections", err);
  }
  return created;
}

export function getCourseBodyValue(course: Pick<EngineCourseDetails, "body"> | null | undefined): string {
  if (!course) return "";
  const bodyValue = typeof course.body === "string" ? course.body : "";
  return bodyValue.trim();
}

export async function getCourseBootstrapData(courseId: string): Promise<CourseBootstrapData> {
  const [course, config, schemas] = await Promise.all([
      apiClient.get<EngineCourseDetails>(`/api/content/course/${courseId}`),
      apiClient.get<EngineConfigDetails>(`/api/content/config/${courseId}`),
      getThemeSettingsSchemaByLevel(),
  ]);

  const rawHero = course.heroImage ?? null;
  const heroAssetId = rawHero && OBJECT_ID.test(rawHero) ? rawHero : null;
  const tags = Array.isArray(course.tags)
    ? course.tags
        .map((t) => (typeof t === "string" ? t : t?.title ?? ""))
        .filter((s): s is string => !!s && !OBJECT_ID.test(s))
    : [];
  const body = getCourseBodyValue(course);
  const description = (course.description ?? "").trim();
  const themeSettingsKey = findAppliedPluginSchemaKey(schemas.course, config._theme ?? "");

  return {
    courseId,
    title: course.title || "Untitled Course",
    displayTitle: course.displayTitle ?? "",
    subtitle: course.subtitle ?? course._subtitle ?? "",
    body,
    description,
    instruction: course.instruction ?? "",
    heroAssetId,
    tags,
    isShared: course._isShared ?? false,
    shareWithUserIds: Array.isArray(course._shareWithUsers)
      ? course._shareWithUsers.filter((id): id is string => typeof id === "string")
      : [],
    themeName: config._theme || "",
    menuName: config._menu || "",
    themeVariables: (course.themeVariables as Record<string, unknown>) || {},
    themeSettings: themeSettingsKey ? course.themeSettings?.[themeSettingsKey] ?? {} : {},
    themePresetId: config._themePreset || "",
    language: config._defaultLanguage || "",
  };
}

/**
 * Ensure a render shell exists for the course on the Studio surface. Builds the shell
 * once on a cache miss (matching the course's current theme/menu/plugin fingerprint)
 * and returns instantly when it is already cached. This is what makes a never-previewed
 * course renderable without a full grunt rebuild on every open.
 *
 * `force` bypasses the fingerprint cache/marker entirely (`?force=true`, backed by
 * routes/studio/index.js's existing `force` query support) and rebuilds via grunt —
 * used only for an explicit user-triggered retry after a failed/stale shell, never
 * on the normal load path, so the fingerprint-cache performance win is unaffected.
 */
export async function ensureCoursePreview(
  tenantId: string,
  courseId: string,
  force = false,
): Promise<{ success: boolean; message?: string }> {
  return apiClient.post<{ success: boolean; message?: string }>(
    `/studio/ensure/${tenantId}/${courseId}${force ? "?force=true" : ""}`,
  );
}

/**
 * FRESH canvas-shaped JSON for specific nodes of the course (routes/studio/index.js `/nodes`).
 * Read straight from the DB (never a cache), so after a write it returns exactly what that write
 * stored. Used by the model-first canvas to patch the framework's models in place instead of
 * reloading the iframe (docs/studio-model-first-canvas-design.md). Not coalesced by apiClient
 * (it is outside the /api allowlist), so every call is a real, fresh read.
 */
export async function fetchCanvasNodes(
  tenantId: string,
  courseId: string,
  ids: string[],
): Promise<Array<Record<string, unknown>>> {
  const result = await apiClient.get<{ success: boolean; nodes?: Array<Record<string, unknown>> }>(
    `/studio/${tenantId}/${courseId}/nodes?ids=${ids.map(encodeURIComponent).join(",")}`,
  );
  if (!result?.success || !Array.isArray(result.nodes)) throw new Error("Canvas nodes request failed");
  return result.nodes;
}

// ── Navigation Settings ───────────────────────────────────────────────────────
// The Adapt Studio "Navigation" panel edits a mix of CORE course fields and three
// togglable extensions, spread across two engine documents:
//   • course._start / course._lockType / course._navigation            (core)
//   • course._extensions._topbarLogos._items                            (adapt-topbar-logos)
//   • course._extensions._navigationFooter.*                            (adapt-navigation-footer)
//   • config._extensions._courseMenu.*                                  (adapt-course-menu)
//   • config._extensions._{topbarLogos,navigationFooter}._isEnabled     (enable toggles)
// Config is retrieved by courseId (the config plugin swaps :id→_courseId on read)
// but UPDATED by its own _id (only `retrieve` is overridden server-side), so we
// PUT config to `/api/content/config/<config._id>`.
// Extensions are auto-installed on demand via POST /api/extension/enable/:courseId.
//
// "Installed" detection: config._enabledExtensions is keyed by the plugin's bower
// `extension` field ("course-menu", not "_courseMenu"), and each entry stores the
// full bower `name`. We match on `name` so we don't depend on the exact key format.

const EXTENSION_NAME_BY_KEY: Record<string, string> = {
  _courseMenu: "adapt-course-menu",
  _topbarLogos: "adapt-topbar-logos",
  _navigationFooter: "adapt-navigation-footer",
};

function isExtensionInstalled(config: EngineConfigDetails, extensionName: string): boolean {
  const map = config._enabledExtensions ?? {};
  return Object.values(map).some((e) => e && e.name === extensionName);
}

export interface NavStartId {
  _id: string;
  _skipIfComplete: boolean;
  _className: string;
}

export interface NavFooterButton {
  _isEnabled: boolean;
  btnText: string;
  _classes: string;
}

export type NavFooterButtonKey = "_home" | "_up" | "_previous" | "_next" | "_close" | "_custom";

export interface NavigationSettings {
  start: {
    _isEnabled: boolean;
    _startIds: NavStartId[];
    _force: boolean;
    _isMenuDisabled: boolean;
  };
  lockType: "" | "custom" | "lockLast" | "sequential" | "unlockFirst";
  courseMenu: {
    enabled: boolean;
    includeSubmenuInNavigation: boolean;
  };
  headerLogo: {
    enabled: boolean;
    src: string;
    tooltip: string;
    // Editor-only metadata; the course stores src, never the DAM preview URL.
    assetId?: string;
  };
  navigation: {
    isDefaultNavigationDisabled: boolean;
    navigationAlignment: "top" | "bottom";
    isBottomOnTouchDevices: boolean;
    showLabel: boolean;
    showLabelAtWidth: "any" | "small" | "medium" | "large";
    labelPosition: "auto" | "top" | "bottom" | "left" | "right";
  };
  navFooter: {
    enabled: boolean;
    footerText: string;
    btnNotifyPopupText: string;
    isLogicalBackNavigation: boolean;
    includeSubmenuInNavigation: boolean;
    buttons: Record<NavFooterButtonKey, NavFooterButton>;
  };
}


// Schema defaults for the six footer buttons (adapt-navigation-footer/properties.schema).
function defaultFooterButtons(): Record<NavFooterButtonKey, NavFooterButton> {
  return {
    _home: { _isEnabled: true, btnText: "", _classes: "" },
    _up: { _isEnabled: true, btnText: "Up", _classes: "btn-secondary" },
    _previous: { _isEnabled: true, btnText: "Previous", _classes: "btn-secondary" },
    _next: { _isEnabled: true, btnText: "Next", _classes: "" },
    _close: { _isEnabled: false, btnText: "Close", _classes: "" },
    _custom: { _isEnabled: false, btnText: "Custom", _classes: "" },
  };
}

export function defaultNavigationSettings(): NavigationSettings {
  return {
    start: { _isEnabled: false, _startIds: [], _force: false, _isMenuDisabled: false },
    lockType: "",
    courseMenu: { enabled: false, includeSubmenuInNavigation: false },
    headerLogo: { enabled: false, src: "", tooltip: "" },
    navigation: {
      isDefaultNavigationDisabled: false,
      navigationAlignment: "top",
      isBottomOnTouchDevices: false,
      showLabel: false,
      showLabelAtWidth: "medium",
      labelPosition: "auto",
    },
    navFooter: {
      enabled: false,
      footerText: "",
      btnNotifyPopupText: "Need to complete current page",
      isLogicalBackNavigation: false,
      includeSubmenuInNavigation: false,
      buttons: defaultFooterButtons(),
    },
  };
}

export function createDefaultStartPageSelection(pages: CoursePageOption[]): NavStartId[] {
  if (!pages.length) return [];
  return [{ _id: pages[0].id, _skipIfComplete: false, _className: "" }];
}

// Pages (page-type contentobjects) for the Start-page picker.
export interface CoursePageOption {
  id: string;
  title: string;
}

export async function getCoursePages(courseId: string): Promise<CoursePageOption[]> {
  const rows = await apiClient.get<EngineContentNode[]>(`/api/content/contentobject?_courseId=${courseId}`);
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r._type === "page")
    .sort(bySortOrder)
    .map((r) => ({ id: r._id, title: r.displayTitle || r.title || "Untitled Topic" }));
}

type AnyRecord = Record<string, unknown>;
function obj(v: unknown): AnyRecord {
  return v && typeof v === "object" ? (v as AnyRecord) : {};
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}
function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

export async function getNavigationSettings(courseId: string): Promise<NavigationSettings> {
  const [course, config] = await Promise.all([
    apiClient.get<AnyRecord>(`/api/content/course/${courseId}`),
    apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`),
  ]);

  const d = defaultNavigationSettings();
  const courseExt = obj(course._extensions);
  const cfgExt = obj(config._extensions);

  // Start settings (core)
  const start = obj(course._start);
  const startIds = Array.isArray(start._startIds) ? (start._startIds as AnyRecord[]) : [];
  d.start = {
    _isEnabled: bool(start._isEnabled, false),
    _startIds: startIds.map((it) => ({
      _id: str(it._id),
      _skipIfComplete: bool(it._skipIfComplete, false),
      _className: str(it._className),
    })),
    _force: bool(start._force, false),
    _isMenuDisabled: bool(start._isMenuDisabled, false),
  };

  // Menu lock (core)
  d.lockType = str(course._lockType) as NavigationSettings["lockType"];

  // Core navigation bar
  const nav = obj(course._navigation);
  d.navigation = {
    isDefaultNavigationDisabled: bool(nav._isDefaultNavigationDisabled, false),
    navigationAlignment: (str(nav._navigationAlignment, "top") as "top" | "bottom"),
    isBottomOnTouchDevices: bool(nav._isBottomOnTouchDevices, false),
    showLabel: bool(nav._showLabel, false),
    showLabelAtWidth: (str(nav._showLabelAtWidth, "medium") as NavigationSettings["navigation"]["showLabelAtWidth"]),
    labelPosition: (str(nav._labelPosition, "auto") as NavigationSettings["navigation"]["labelPosition"]),
  };

  // Course menu extension (config location)
  const courseMenu = obj(cfgExt._courseMenu);
  d.courseMenu = {
    enabled: isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._courseMenu) && bool(courseMenu._isEnabled, true),
    includeSubmenuInNavigation: bool(courseMenu._includeSubmenuInNavigation, false),
  };

  // Header logo extension (enable in config, item in course)
  const topbarCfg = obj(cfgExt._topbarLogos);
  const topbar = obj(courseExt._topbarLogos);
  const firstLogo = Array.isArray(topbar._items) && topbar._items[0] ? obj(topbar._items[0]) : {};
  d.headerLogo = {
    enabled: isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._topbarLogos) && bool(topbarCfg._isEnabled, true),
    src: str(firstLogo.src),
    tooltip: str(firstLogo.tooltip),
  };
  const logoFilename = filenameFromLink(d.headerLogo.src);
  if (logoFilename) {
    try {
      const mappings = await getCourseAssetMappings(courseId);
      d.headerLogo.assetId = mappings[logoFilename];
    } catch {
      // Preview metadata is optional. Keep the loaded settings and portable
      // logo reference even when this lookup fails; never fall back to defaults.
    }
  }

  // Navigation footer extension (enable in config, settings in course)
  const nfCfg = obj(cfgExt._navigationFooter);
  const nf = obj(courseExt._navigationFooter);
  const toggle = obj(nf._toggleNavigation);
  const footerText = obj(nf._footerText);
  const buttons = obj(nf._buttons);
  const mergedButtons = defaultFooterButtons();
  (Object.keys(mergedButtons) as NavFooterButtonKey[]).forEach((k) => {
    const b = obj(buttons[k]);
    mergedButtons[k] = {
      _isEnabled: bool(b._isEnabled, mergedButtons[k]._isEnabled),
      btnText: str(b.btnText, mergedButtons[k].btnText),
      _classes: str(b._classes, mergedButtons[k]._classes),
    };
  });
  d.navFooter = {
    enabled: isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._navigationFooter) && bool(nfCfg._isEnabled, true),
    footerText: str(footerText.text),
    btnNotifyPopupText: str(footerText._btnNotifyPopupText, "Need to complete current page"),
    isLogicalBackNavigation: bool(toggle._isLogicalBackNavigation, false),
    includeSubmenuInNavigation: bool(toggle._includeSubmenuInNavigation, false),
    buttons: mergedButtons,
  };

  return d;
}

async function resolveExtensionTypeIds(names: string[]): Promise<string[]> {
  const rows = await apiClient.get<{ _id: string; name?: string }[]>("/api/extensiontype");
  const byName = new Map((Array.isArray(rows) ? rows : []).map((r) => [r.name, r._id] as const));
  return names.map((n) => byName.get(n)).filter((x): x is string => !!x);
}

export async function saveNavigationSettings(courseId: string, s: NavigationSettings): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  let config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  let logoSrc = s.headerLogo.src.trim();
  let logoAssetId = s.headerLogo.assetId;
  // Repair logos saved by the old picker, including its optional extension suffix.
  // External URLs deliberately pass through unchanged. Disabling must not
  // depend on the previously selected asset still existing.
  const legacyLogo = logoSrc.match(/^\/?api\/asset\/serve\/([a-f\d]{24})(?:\.[a-z\d]+)?(?:[?#].*)?$/i);
  if (s.headerLogo.enabled && legacyLogo) {
    const asset = await apiClient.get<Asset>(`/api/asset/${legacyLogo[1]}`);
    if (!asset.filename) throw new Error("Header logo asset has no filename");
    logoSrc = `course/assets/${asset.filename}`;
    logoAssetId = legacyLogo[1];
  }
  const logoFilename = filenameFromLink(logoSrc);
  if (s.headerLogo.enabled && logoFilename && logoAssetId) {
    // writeCourseAssets copies only assets registered in the courseasset join.
    // Link before updating the course so a failed registration cannot save a
    // logo which looks correct in the editor but is missing from the package.
    await linkContentAsset(courseId, "course", courseId, courseId, logoFilename, logoAssetId);
  }

  // 1. Reconcile plugin installation with the UI toggles:
  //      ON  + not installed → enable  (create + initialize the plugin settings)
  //      OFF + installed     → disable (remove the plugin from the backend)
  const toEnable: string[] = [];
  const toDisable: string[] = [];
  const reconcile = (on: boolean, name: string) => {
    const installed = isExtensionInstalled(config, name);
    if (on && !installed) toEnable.push(name);
    else if (!on && installed) toDisable.push(name);
  };
  reconcile(s.courseMenu.enabled, EXTENSION_NAME_BY_KEY._courseMenu);
  reconcile(s.headerLogo.enabled, EXTENSION_NAME_BY_KEY._topbarLogos);
  reconcile(s.navFooter.enabled, EXTENSION_NAME_BY_KEY._navigationFooter);

  if (toEnable.length || toDisable.length) {
    if (toEnable.length) {
      const ids = await resolveExtensionTypeIds(toEnable);
      if (ids.length) await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
    }
    if (toDisable.length) {
      const ids = await resolveExtensionTypeIds(toDisable);
      if (ids.length) await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
    }
    // Re-read: enable seeds schema-default _extensions; disable removes the plugin's
    // _extensions blocks and its _enabledExtensions entry.
    course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  }
  const hasCourseMenu = isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._courseMenu);
  const hasTopbarLogos = isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._topbarLogos);
  const hasNavFooter = isExtensionInstalled(config, EXTENSION_NAME_BY_KEY._navigationFooter);

  // 2. Config document: merge onto existing _extensions so other plugins survive.
  const cfgExt: AnyRecord = { ...obj(config._extensions) };
  if (hasCourseMenu) {
    cfgExt._courseMenu = {
      ...obj(cfgExt._courseMenu),
      _isEnabled: s.courseMenu.enabled,
      _includeSubmenuInNavigation: s.courseMenu.includeSubmenuInNavigation,
    };
  }
  if (hasTopbarLogos) {
    cfgExt._topbarLogos = { ...obj(cfgExt._topbarLogos), _isEnabled: s.headerLogo.enabled };
  }
  if (hasNavFooter) {
    cfgExt._navigationFooter = { ...obj(cfgExt._navigationFooter), _isEnabled: s.navFooter.enabled };
  }
  if (config._id) {
    // Include _courseId: the config update's permission check (hasCoursePermission)
    // resolves the owning course from the delta; without it the check falls back to
    // the config _id as a course id, fails the lookup, and returns "not permitted".
    await apiClient.put(`/api/content/config/${config._id}`, { _courseId: courseId, _extensions: cfgExt });
  }

  // 3. Course document: core fields + course-location extension settings.
  const courseExt: AnyRecord = { ...obj(course._extensions) };
  if (hasTopbarLogos) {
    courseExt._topbarLogos = {
      ...obj(courseExt._topbarLogos),
      _items: logoSrc ? [{ src: logoSrc, tooltip: s.headerLogo.tooltip }] : [],
    };
  }
  if (hasNavFooter) {
    courseExt._navigationFooter = {
      ...obj(courseExt._navigationFooter),
      _toggleNavigation: {
        _isLogicalBackNavigation: s.navFooter.isLogicalBackNavigation,
        _includeSubmenuInNavigation: s.navFooter.includeSubmenuInNavigation,
      },
      _footerText: {
        text: s.navFooter.footerText,
        _btnNotifyPopupText: s.navFooter.btnNotifyPopupText,
      },
      _buttons: s.navFooter.buttons,
    };
  }

  await apiClient.put(`/api/content/course/${courseId}`, {
    _start: {
      _isEnabled: s.start._isEnabled,
      // Drop any entry without a page reference — a start id must point to a page.
      _startIds: s.start._startIds.filter((it) => !!it._id),
      _force: s.start._force,
      _isMenuDisabled: s.start._isMenuDisabled,
    },
    _lockType: s.lockType,
    _navigation: {
      _isDefaultNavigationDisabled: s.navigation.isDefaultNavigationDisabled,
      _navigationAlignment: s.navigation.navigationAlignment,
      _isBottomOnTouchDevices: s.navigation.isBottomOnTouchDevices,
      _showLabel: s.navigation.showLabel,
      _showLabelAtWidth: s.navigation.showLabelAtWidth,
      _labelPosition: s.navigation.labelPosition,
    },
    _extensions: courseExt,
  });
}

// ── Technical Settings ─────────────────────────────────────────────────────────
// Interfaces for course configuration and technical settings.
export interface CourseTechnicalSettings {
  _id?: string;
  _courseId?: string;
  _completionCriteria?: {
    _requireContentCompleted?: boolean;
    _requireAssessmentCompleted?: boolean;
    _submitOnEveryAssessmentAttempt?: boolean;
    _shouldSubmitScore?: boolean;
  };
  screenSize?: {
    small?: number;
    medium?: number;
    large?: number;
    xlarge?: number;
  };
  _generateSourcemap?: boolean;
  _scrollingContainer?: {
    _isEnabled?: boolean;
    _limitToSelector?: string;
  };
  _logging?: {
    _isEnabled?: boolean;
    _level?: string;
    _console?: boolean;
    _warnFirstOnly?: boolean;
  };
  build?: {
    strictMode?: boolean;
    targets?: string;
  };
}

export interface CourseCustomStyle {
  customStyle?: string;
}

export interface CourseMenuSettingsEntry {
  _graphic?: {
    _src?: string;
    alt?: string;
  };
  _skipSubmenuView?: boolean;
  lockedNotification?: string;
  _backgroundImage?: {
    _xlarge?: string;
    _large?: string;
    _medium?: string;
    _small?: string;
  };
  _backgroundStyles?: {
    _backgroundRepeat?: string | null;
    _backgroundSize?: string | null;
    _backgroundPosition?: string | null;
  };
  _menuHeader?: {
    _displayAboveHeader?: boolean;
    _textAlignment?: {
      _title?: string;
      _subtitle?: string;
      _body?: string;
      _instruction?: string;
    };
    _backgroundImage?: {
      _xlarge?: string;
      _large?: string;
      _medium?: string;
      _small?: string;
    };
    _backgroundStyles?: {
      _backgroundRepeat?: string | null;
      _backgroundSize?: string | null;
      _backgroundPosition?: string | null;
    };
    _minimumHeights?: {
      _xlarge?: number | null;
      _large?: number | null;
      _medium?: number | null;
      _small?: number | null;
    };
  };
}

export interface CourseMenuSettings {
  _boxMenu?: CourseMenuSettingsEntry;
  _lifeMenu?: CourseMenuSettingsEntry;
  _overviewMenu?: CourseMenuSettingsEntry;
  [key: string]: CourseMenuSettingsEntry | undefined;
}

// Fetch technical settings for a course by courseId
export async function getCourseTechnicalSettings(courseId: string): Promise<CourseTechnicalSettings> {
  try {
    const result = await apiClient.get<CourseTechnicalSettings>(
      `/api/content/config/${courseId}`
    );
    return result ?? ({} as CourseTechnicalSettings);
  } catch (err) {
    console.warn("Failed to fetch technical settings", err);
    return {} as CourseTechnicalSettings;
  }
}

// Update technical settings — PATCH only changed fields, matching old authoring tool approach
export async function updateCourseTechnicalSettings(
  configId: string,
  settings: Partial<CourseTechnicalSettings>
): Promise<unknown> {
  return apiClient.patch(`/api/content/config/${configId}`, settings);
}

// Update custom CSS/LESS style in course
export async function updateCourseCustomStyle(courseId: string, customStyle: string): Promise<unknown> {
  return apiClient.put(`/api/content/course/${courseId}`, { customStyle });
}

// Fetch custom CSS/LESS from course
export async function getCourseCstyle(courseId: string): Promise<string> {
  try {
    const result = await apiClient.get<CourseCustomStyle>(`/api/content/course/${courseId}`);
    return result?.customStyle || "";
  } catch (err) {
    console.warn("Failed to fetch custom style", err);
    return "";
  }
}

export async function getCourseMenuSettings(courseId: string): Promise<CourseMenuSettings> {
  try {
    const result = await apiClient.get<EngineCourseDetails>(`/api/content/course/${courseId}`);
    return result?.menuSettings ?? {};
  } catch (err) {
    console.warn("Failed to fetch course menu settings", err);
    return {};
  }
}

export async function updateCourseMenuSettings(courseId: string, menuSettings: CourseMenuSettings): Promise<unknown> {
  return apiClient.put(`/api/content/course/${courseId}`, { menuSettings });
}

export interface CourseCompletionNotifier {
  _isEnabled?: boolean;
  _message?: {
    line1?: string;
    line2?: string;
  };
  ariaLabel?: string;
  _ariaLabel?: string;
  [key: string]: unknown;
}

const COMPLETION_NOTIFIER_EXTENSION_NAME = "adapt-completion-notifier";

export async function getCourseCompletionNotifier(courseId: string): Promise<CourseCompletionNotifier> {
  const course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const rootNotifier = obj(course._completionNotifier);
  const extensionNotifier = obj(obj(course._extensions)._completionNotifier);
  const notifier = Object.keys(extensionNotifier).length ? extensionNotifier : rootNotifier;
  return notifier as CourseCompletionNotifier;
}

export async function saveCourseCompletionNotifier(
  courseId: string,
  completionNotifier: CourseCompletionNotifier,
): Promise<unknown> {
  const course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const courseExtensions = {
    ...obj(course._extensions),
    _completionNotifier: completionNotifier,
  };

  // Old UI extension editor binds to config model values; keep notifier message
  // mirrored on config._completionNotifier for cross-UI parity.
  const configNotifier = {
    ...obj(config._completionNotifier),
    ...completionNotifier,
    _message: {
      ...obj(obj(config._completionNotifier)._message),
      ...obj(completionNotifier._message),
    },
  };

  const configExtensions = obj(config._extensions);
  const configExtensionNotifier = {
    ...obj(configExtensions._completionNotifier),
    ...completionNotifier,
    _isEnabled: bool(obj(configExtensions._completionNotifier)._isEnabled, bool(completionNotifier._isEnabled, false)),
    _message: {
      ...obj(obj(configExtensions._completionNotifier)._message),
      ...obj(completionNotifier._message),
    },
  };

  await apiClient.put(`/api/content/course/${courseId}`, {
    _extensions: courseExtensions,
    _completionNotifier: completionNotifier,
  });

  return apiClient.patch(`/api/content/config/${config._id}`, {
    _id: config._id,
    _courseId: courseId,
    _completionNotifier: configNotifier,
    _extensions: {
      ...configExtensions,
      _completionNotifier: configExtensionNotifier,
    },
  });
}

export async function setCompletionNotifierEnabledInConfig(
  configId: string,
  courseId: string,
  isEnabled: boolean,
): Promise<unknown> {
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const installed = isExtensionInstalledByName(config, COMPLETION_NOTIFIER_EXTENSION_NAME);

  if (isEnabled && !installed) {
    const ids = await resolveExtensionTypeIdsByNames([COMPLETION_NOTIFIER_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
    }
  } else if (!isEnabled && installed) {
    const ids = await resolveExtensionTypeIdsByNames([COMPLETION_NOTIFIER_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
    }
  }

  return apiClient.patch(`/api/content/config/${configId}`, {
    _id: configId,
    _courseId: courseId,
    _extensions: {
      ...obj(config._extensions),
      _completionNotifier: {
        ...obj(obj(config._extensions)._completionNotifier),
        _isEnabled: isEnabled,
      },
    },
  });
}

const PAGE_LEVEL_PROGRESS_EXTENSION_NAME = "adapt-contrib-pageLevelProgress";
const LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME = "adapt-laerdal-pageLevelProgress";
const PROGRESSION_INDICATOR_EXTENSION_NAME = "adapt-progression-indicator";
const PROGRESSION_INDICATOR_EXTENSION_TARGET = "_progressionIndicator";

export type CourseProgressBarStyle = "continuous" | "compact" | "";
export type CourseProgressIndicatorKey =
  | "page-completion"
  | "course-completion"
  | "nav-bar"
  | "all-content-objects"
  | "course-level-nav-btn";
export type CourseProgressType = "pages" | "questions";
export type CourseProgressFormat = "bar" | "stepper" | "percentage";

export interface CoursePageLevelProgressSettings {
  progressBarStyle: CourseProgressBarStyle;
  progressIndicators: CourseProgressIndicatorKey[];
  progressIndicatorEnabled: boolean;
  progressIndicatorText: string;
  progressIndicatorAriaLabel: string;
  progressType: CourseProgressType;
  progressFormat: CourseProgressFormat;
}

interface CoursePageLevelProgressConfig {
  _isEnabled: boolean;
  _showPageCompletion: boolean;
  _isCompletionIndicatorEnabled: boolean;
  _isShownInNavigationBar: boolean;
  _showAtCourseLevel: boolean;
  _useCourseProgressInNavigationButton: boolean;
}

interface CourseProgressionIndicatorConfig {
  _progressionLabel: string;
  _progressionAriaLabel: string;
  _progressionType: CourseProgressType;
  _progressionFormat: CourseProgressFormat;
}

const DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG: CoursePageLevelProgressConfig = {
  _isEnabled: true,
  _showPageCompletion: true,
  _isCompletionIndicatorEnabled: false,
  _isShownInNavigationBar: true,
  _showAtCourseLevel: false,
  _useCourseProgressInNavigationButton: false,
};

const DEFAULT_PROGRESSION_INDICATOR_CONFIG: CourseProgressionIndicatorConfig = {
  _progressionLabel: "",
  _progressionAriaLabel: "",
  _progressionType: "pages",
  _progressionFormat: "bar",
};

function toPageLevelProgressConfig(raw: AnyRecord): CoursePageLevelProgressConfig {
  return {
    _isEnabled: bool(raw._isEnabled, DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._isEnabled),
    _showPageCompletion: bool(raw._showPageCompletion, DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._showPageCompletion),
    _isCompletionIndicatorEnabled: bool(raw._isCompletionIndicatorEnabled, DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._isCompletionIndicatorEnabled),
    _isShownInNavigationBar: bool(raw._isShownInNavigationBar, DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._isShownInNavigationBar),
    _showAtCourseLevel: bool(raw._showAtCourseLevel, DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._showAtCourseLevel),
    _useCourseProgressInNavigationButton: bool(
      raw._useCourseProgressInNavigationButton,
      DEFAULT_PAGE_LEVEL_PROGRESS_CONFIG._useCourseProgressInNavigationButton,
    ),
  };
}

function toProgressionIndicatorConfig(raw: AnyRecord): CourseProgressionIndicatorConfig {
  const progressionType = str(raw._progressionType, DEFAULT_PROGRESSION_INDICATOR_CONFIG._progressionType);
  const progressionFormat = str(raw._progressionFormat, DEFAULT_PROGRESSION_INDICATOR_CONFIG._progressionFormat);

  return {
    _progressionLabel: str(raw._progressionLabel, DEFAULT_PROGRESSION_INDICATOR_CONFIG._progressionLabel),
    _progressionAriaLabel: str(raw._progressionAriaLabel, DEFAULT_PROGRESSION_INDICATOR_CONFIG._progressionAriaLabel),
    _progressionType: progressionType === "questions" ? "questions" : "pages",
    _progressionFormat: progressionFormat === "stepper" || progressionFormat === "percentage" ? progressionFormat : "bar",
  };
}

function indicatorsFromPageLevelProgressConfig(
  cfg: CoursePageLevelProgressConfig,
): CourseProgressIndicatorKey[] {
  const selected: CourseProgressIndicatorKey[] = [];
  if (cfg._showPageCompletion) selected.push("page-completion");
  if (cfg._isCompletionIndicatorEnabled) selected.push("course-completion");
  if (cfg._isShownInNavigationBar) selected.push("nav-bar");
  if (cfg._showAtCourseLevel) selected.push("all-content-objects");
  if (cfg._useCourseProgressInNavigationButton) selected.push("course-level-nav-btn");
  return selected;
}

function pageLevelProgressConfigFromIndicators(
  indicators: CourseProgressIndicatorKey[],
): CoursePageLevelProgressConfig {
  const selected = new Set(indicators);
  return {
    _isEnabled: true,
    _showPageCompletion: selected.has("page-completion"),
    _isCompletionIndicatorEnabled: selected.has("course-completion"),
    _isShownInNavigationBar: selected.has("nav-bar"),
    _showAtCourseLevel: selected.has("all-content-objects"),
    _useCourseProgressInNavigationButton: selected.has("course-level-nav-btn"),
  };
}

export async function getCoursePageLevelProgressSettings(
  courseId: string,
): Promise<CoursePageLevelProgressSettings> {
  const [course, config] = await Promise.all([
    apiClient.get<AnyRecord>(`/api/content/course/${courseId}`),
    apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`),
  ]);

  const courseExtensions = obj(course._extensions);
  const contribRaw = {
    ...obj(courseExtensions._pageLevelProgress),
    ...obj(course._pageLevelProgress),
  };
  const laerdalRaw = {
    ...obj(courseExtensions._laerdalPageLevelProgress),
    ...obj(course._laerdalPageLevelProgress),
  };
  const progressionRaw = {
    ...obj(courseExtensions[PROGRESSION_INDICATOR_EXTENSION_TARGET]),
    ...obj(course[PROGRESSION_INDICATOR_EXTENSION_TARGET]),
  };

  const globals = obj(course._globals);
  const globalExtensions = obj(globals._extensions);
  const contribGlobals = obj(globalExtensions._pageLevelProgress);
  const laerdalGlobals = obj(globalExtensions._laerdalPageLevelProgress);

  const contribCfg = toPageLevelProgressConfig(contribRaw);
  const laerdalCfg = toPageLevelProgressConfig(laerdalRaw);
  const progressionCfg = toProgressionIndicatorConfig(progressionRaw);

  const contribInstalled = isExtensionInstalledByName(config, PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const laerdalInstalled = isExtensionInstalledByName(config, LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const progressionInstalled = isExtensionInstalledByName(config, PROGRESSION_INDICATOR_EXTENSION_NAME);
  const configRootProgression = obj((config as AnyRecord)._progressionIndicator);
  const configExtProgression = obj(obj((config as AnyRecord)._extensions)._progressionIndicator);
  const progressionEnabled = bool(
    configExtProgression._isEnabled,
    bool(configRootProgression._isEnabled, progressionInstalled),
  );

  const contribActive = contribInstalled && contribCfg._isEnabled;
  const laerdalActive = laerdalInstalled && laerdalCfg._isEnabled;

  const progressBarStyle: CourseProgressBarStyle = laerdalActive
    ? "continuous"
    : contribActive
      ? "compact"
      : laerdalInstalled
        ? "continuous"
        : contribInstalled
          ? "compact"
          : "";

  const activeConfig = progressBarStyle === "continuous" ? laerdalCfg : progressBarStyle === "compact" ? contribCfg : null;
  const activeGlobals = progressBarStyle === "continuous" ? laerdalGlobals : progressBarStyle === "compact" ? contribGlobals : {};

  const progressIndicatorText = progressionCfg._progressionLabel || str(
    activeGlobals.pageLevelProgress,
    str(activeGlobals._laerdalPageLevelProgress),
  );
  const progressIndicatorAriaLabel = progressionCfg._progressionAriaLabel || str(activeGlobals.pageLevelProgressIndicatorBar);

  return {
    progressBarStyle,
    progressIndicators: activeConfig ? indicatorsFromPageLevelProgressConfig(activeConfig) : [],
    progressIndicatorEnabled: progressionInstalled && progressionEnabled,
    progressIndicatorText,
    progressIndicatorAriaLabel,
    progressType: progressionCfg._progressionType,
    progressFormat: progressionCfg._progressionFormat,
  };
}

export async function saveCoursePageLevelProgressSettings(
  courseId: string,
  settings: CoursePageLevelProgressSettings,
): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  let config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  const shouldEnableLaerdal = settings.progressBarStyle === "continuous";
  const shouldEnableContrib = settings.progressBarStyle === "compact";
  const shouldEnableProgression = settings.progressIndicatorEnabled;

  const installedContrib = isExtensionInstalledByName(config, PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const installedLaerdal = isExtensionInstalledByName(config, LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const installedProgression = isExtensionInstalledByName(config, PROGRESSION_INDICATOR_EXTENSION_NAME);

  const toEnable: string[] = [];
  const toDisable: string[] = [];
  if (shouldEnableContrib && !installedContrib) toEnable.push(PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  if (shouldEnableLaerdal && !installedLaerdal) toEnable.push(LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  if (shouldEnableProgression && !installedProgression) toEnable.push(PROGRESSION_INDICATOR_EXTENSION_NAME);
  if (!shouldEnableContrib && installedContrib) toDisable.push(PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  if (!shouldEnableLaerdal && installedLaerdal) toDisable.push(LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  if (!shouldEnableProgression && installedProgression) toDisable.push(PROGRESSION_INDICATOR_EXTENSION_NAME);

  if (toEnable.length) {
    const ids = await resolveExtensionTypeIdsByNames(toEnable);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
    }
  }
  if (toDisable.length) {
    const ids = await resolveExtensionTypeIdsByNames(toDisable);
    if (ids.length) {
      await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
    }
  }

  if (toEnable.length || toDisable.length) {
    course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  }

  const contribInstalledNow = isExtensionInstalledByName(config, PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const laerdalInstalledNow = isExtensionInstalledByName(config, LAERDAL_PAGE_LEVEL_PROGRESS_EXTENSION_NAME);
  const progressionInstalledNow = isExtensionInstalledByName(config, PROGRESSION_INDICATOR_EXTENSION_NAME);

  const sharedConfig = pageLevelProgressConfigFromIndicators(settings.progressIndicators);
  const courseExtensions = obj(course._extensions);
  const courseGlobals = obj(course._globals);
  const globalExtensions = obj(courseGlobals._extensions);

  const existingContrib = {
    ...obj(courseExtensions._pageLevelProgress),
    ...obj(course._pageLevelProgress),
  };
  const existingLaerdal = {
    ...obj(courseExtensions._laerdalPageLevelProgress),
    ...obj(course._laerdalPageLevelProgress),
  };
  const existingProgression = {
    ...obj(courseExtensions[PROGRESSION_INDICATOR_EXTENSION_TARGET]),
    ...obj(course[PROGRESSION_INDICATOR_EXTENSION_TARGET]),
  };

  const nextContrib = {
    ...existingContrib,
    ...sharedConfig,
    _isEnabled: contribInstalledNow && shouldEnableContrib,
  };
  const nextLaerdal = {
    ...existingLaerdal,
    ...sharedConfig,
    _isEnabled: laerdalInstalledNow && shouldEnableLaerdal,
  };
  const nextProgression = {
    ...existingProgression,
    _isEnabled: progressionInstalledNow && shouldEnableProgression,
    _progressionLabel: settings.progressIndicatorText,
    _progressionAriaLabel: settings.progressIndicatorAriaLabel,
    _progressionType: settings.progressType,
    _progressionFormat: settings.progressFormat,
  };

  const nextContribGlobals = {
    ...obj(globalExtensions._pageLevelProgress),
    pageLevelProgress: settings.progressIndicatorText,
    pageLevelProgressIndicatorBar: settings.progressIndicatorAriaLabel,
  };
  const nextLaerdalGlobals = {
    ...obj(globalExtensions._laerdalPageLevelProgress),
    pageLevelProgress: settings.progressIndicatorText,
    _laerdalPageLevelProgress: settings.progressIndicatorText,
    pageLevelProgressIndicatorBar: settings.progressIndicatorAriaLabel,
  };

  await apiClient.put(`/api/content/course/${courseId}`, {
    _pageLevelProgress: nextContrib,
    _laerdalPageLevelProgress: nextLaerdal,
    [PROGRESSION_INDICATOR_EXTENSION_TARGET]: nextProgression,
    _extensions: {
      ...courseExtensions,
      _pageLevelProgress: nextContrib,
      _laerdalPageLevelProgress: nextLaerdal,
      [PROGRESSION_INDICATOR_EXTENSION_TARGET]: nextProgression,
    },
    _globals: {
      ...courseGlobals,
      _extensions: {
        ...globalExtensions,
        _pageLevelProgress: nextContribGlobals,
        _laerdalPageLevelProgress: nextLaerdalGlobals,
      },
    },
  });

  const configRootProgression = obj((config as AnyRecord)._progressionIndicator);
  const configExtensions = obj((config as AnyRecord)._extensions);
  const configExtProgression = obj(configExtensions._progressionIndicator);
  const configProgression = {
    ...configRootProgression,
    _isEnabled: progressionInstalledNow && shouldEnableProgression,
  };
  const configProgressionExt = {
    ...configExtProgression,
    _isEnabled: progressionInstalledNow && shouldEnableProgression,
  };

  const configId = str((config as AnyRecord)._id, courseId);

  await apiClient.patch(`/api/content/config/${configId}`, {
    _id: configId,
    _courseId: courseId,
    _progressionIndicator: configProgression,
    _extensions: {
      ...configExtensions,
      _progressionIndicator: configProgressionExt,
    },
  });
}

const BOOKMARKING_EXTENSION_NAME = "adapt-contrib-bookmarking";

export interface CourseBookmarkingSettings {
  _isEnabled?: boolean;
  _level?: "page" | "block" | "component";
  _location?: "previous" | "furthest";
  _showPrompt?: boolean;
  _autoRestore?: boolean;
  title?: string;
  body?: string;
  _buttons?: {
    yes?: string;
    no?: string;
  };
  [key: string]: unknown;
}

function normalizePluginName(value: string): string {
  return value.trim().toLowerCase();
}

function isExtensionInstalledByName(config: EngineConfigDetails, extensionName: string): boolean {
  const target = normalizePluginName(extensionName);
  const map = config._enabledExtensions ?? {};
  return Object.values(map).some((entry) => {
    const name = typeof entry?.name === "string" ? normalizePluginName(entry.name) : "";
    return !!name && name === target;
  });
}

async function resolveExtensionTypeIdsByNames(extensionNames: string[]): Promise<string[]> {
  if (!extensionNames.length) return [];

  const rows = await apiClient.get<{ _id: string; name?: string }[]>("/api/extensiontype");
  const byName = new Map<string, string>();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row?._id || typeof row?.name !== "string") return;
    byName.set(normalizePluginName(row.name), row._id);
  });

  return extensionNames
    .map((name) => byName.get(normalizePluginName(name)))
    .filter((id): id is string => !!id);
}

export async function getCourseBookmarkingSettings(courseId: string): Promise<CourseBookmarkingSettings> {
  const course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const rootBookmarking = obj(course._bookmarking);
  const extensionBookmarking = obj(obj(course._extensions)._bookmarking);
  const source = {
    ...rootBookmarking,
    ...extensionBookmarking,
  };
  const buttons = {
    ...obj(rootBookmarking._buttons),
    ...obj(extensionBookmarking._buttons),
  };

  return {
    ...source,
    _isEnabled: bool(source._isEnabled, false),
    _level: str(source._level, "component") as CourseBookmarkingSettings["_level"],
    _location: str(source._location, "furthest") as CourseBookmarkingSettings["_location"],
    _showPrompt: bool(source._showPrompt, true),
    _autoRestore: bool(source._autoRestore, true),
    title: str(source.title, "Bookmarking"),
    body: str(source.body, "Would you like to continue where you left off?"),
    _buttons: {
      ...buttons,
      yes: str(buttons.yes, "Yes"),
      no: str(buttons.no, "No"),
    },
  };
}

export async function saveCourseBookmarkingSettings(
  courseId: string,
  settings: CourseBookmarkingSettings,
): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  const shouldEnable = bool(settings._isEnabled, false);
  const isInstalled = isExtensionInstalledByName(config, BOOKMARKING_EXTENSION_NAME);

  if (shouldEnable && !isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([BOOKMARKING_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    }
  } else if (!shouldEnable && isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([BOOKMARKING_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    }
  }

  const rootBookmarking = obj(course._bookmarking);
  const extensionBookmarking = obj(obj(course._extensions)._bookmarking);
  const existingBookmarking = {
    ...rootBookmarking,
    ...extensionBookmarking,
  };
  const buttons = {
    ...obj(rootBookmarking._buttons),
    ...obj(extensionBookmarking._buttons),
  };

  const nextBookmarking: CourseBookmarkingSettings = {
    ...existingBookmarking,
    ...settings,
    _isEnabled: shouldEnable,
    _level: str(settings._level, str(existingBookmarking._level, "component")) as CourseBookmarkingSettings["_level"],
    _location: str(settings._location, str(existingBookmarking._location, "furthest")) as CourseBookmarkingSettings["_location"],
    _showPrompt: bool(settings._showPrompt, bool(existingBookmarking._showPrompt, true)),
    _autoRestore: bool(settings._autoRestore, bool(existingBookmarking._autoRestore, true)),
    title: str(settings.title, str(existingBookmarking.title, "Bookmarking")),
    body: str(settings.body, str(existingBookmarking.body, "Would you like to continue where you left off?")),
    _buttons: {
      ...buttons,
      ...obj(settings._buttons),
      yes: str(obj(settings._buttons).yes, str(buttons.yes, "Yes")),
      no: str(obj(settings._buttons).no, str(buttons.no, "No")),
    },
  };

  const courseExtensions = {
    ...obj(course._extensions),
    _bookmarking: nextBookmarking,
  };

  await apiClient.put(`/api/content/course/${courseId}`, {
    _extensions: courseExtensions,
    _bookmarking: nextBookmarking,
  });
}

// ── Assessment Completion ───────────────────────────────────────────────────
// The `adapt-contrib-assessment` extension only has course-level settings
// (properties.schema `pluginLocations.course._assessment` — no config-level
// location at all): `_isPercentageBased`, `_scoreToPass`, `_correctToPass`.
// Same install/enable pattern as Bookmarking above: the toggle represents
// whether the extension is installed (config._enabledExtensions), since the
// schema itself has no `_isEnabled` field of its own.
const ASSESSMENT_EXTENSION_NAME = "adapt-contrib-assessment";

export interface CourseAssessmentSettings {
  _isEnabled?: boolean;
  _isPercentageBased?: boolean;
  _scoreToPass?: number;
  _correctToPass?: number;
  [key: string]: unknown;
}

export async function getCourseAssessmentSettings(courseId: string): Promise<CourseAssessmentSettings> {
  const [course, config] = await Promise.all([
    apiClient.get<AnyRecord>(`/api/content/course/${courseId}`),
    apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`),
  ]);
  const source = obj(obj(course._extensions)._assessment);

  return {
    ...source,
    _isEnabled: isExtensionInstalledByName(config, ASSESSMENT_EXTENSION_NAME),
    _isPercentageBased: bool(source._isPercentageBased, true),
    _scoreToPass: typeof source._scoreToPass === "number" ? source._scoreToPass : 60,
    _correctToPass: typeof source._correctToPass === "number" ? source._correctToPass : 60,
  };
}

export async function saveCourseAssessmentSettings(
  courseId: string,
  settings: CourseAssessmentSettings,
): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  const isInstalled = isExtensionInstalledByName(config, ASSESSMENT_EXTENSION_NAME);
  const shouldEnable = settings._isEnabled === undefined ? isInstalled : bool(settings._isEnabled, false);
  if (shouldEnable && !isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([ASSESSMENT_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    }
  } else if (!shouldEnable && isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([ASSESSMENT_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    }
  }

  const existingAssessment = obj(obj(course._extensions)._assessment);
  const nextAssessment: CourseAssessmentSettings = {
    ...existingAssessment,
    _isPercentageBased: bool(settings._isPercentageBased, bool(existingAssessment._isPercentageBased, true)),
    _scoreToPass: typeof settings._scoreToPass === "number" ? settings._scoreToPass : typeof existingAssessment._scoreToPass === "number" ? existingAssessment._scoreToPass : 60,
    _correctToPass: typeof settings._correctToPass === "number" ? settings._correctToPass : typeof existingAssessment._correctToPass === "number" ? existingAssessment._correctToPass : 60,
  };

  await apiClient.put(`/api/content/course/${courseId}`, {
    _extensions: {
      ...obj(course._extensions),
      _assessment: nextAssessment,
    },
  });
}

// ── Adaptive Content ────────────────────────────────────────────────────────
// The `adapt-adaptiveContent` extension stores course-level settings at
// `_extensions._adaptiveContent` and includes its own `_isEnabled` flag. Keep
// the stored settings object when disabled so existing values are not lost.
const ADAPTIVE_CONTENT_EXTENSION_NAME = "adapt-adaptiveContent";

export interface CourseAdaptiveContentSettings {
  _isEnabled?: boolean;
  _shouldSubmitScore?: boolean;
  _diagnosticAssessmentId?: string;
  _finalAssessmentId?: string;
  [key: string]: unknown;
}

export async function getCourseAdaptiveContentSettings(courseId: string): Promise<CourseAdaptiveContentSettings> {
  const course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const source = obj(obj(course._extensions)._adaptiveContent);

  return {
    ...source,
    _isEnabled: bool(source._isEnabled, false),
    _shouldSubmitScore: bool(source._shouldSubmitScore, true),
    _diagnosticAssessmentId: str(source._diagnosticAssessmentId, ""),
    _finalAssessmentId: str(source._finalAssessmentId, ""),
  };
}

export async function saveCourseAdaptiveContentSettings(
  courseId: string,
  settings: CourseAdaptiveContentSettings,
): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  const shouldEnable = bool(settings._isEnabled, false);
  const isInstalled = isExtensionInstalledByName(config, ADAPTIVE_CONTENT_EXTENSION_NAME);
  if (shouldEnable && !isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([ADAPTIVE_CONTENT_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
    }
  }

  const existingAdaptiveContent = obj(obj(course._extensions)._adaptiveContent);
  const nextAdaptiveContent: CourseAdaptiveContentSettings = {
    ...existingAdaptiveContent,
    ...settings,
    _isEnabled: shouldEnable,
    _shouldSubmitScore: bool(settings._shouldSubmitScore, bool(existingAdaptiveContent._shouldSubmitScore, true)),
    _diagnosticAssessmentId: str(settings._diagnosticAssessmentId, str(existingAdaptiveContent._diagnosticAssessmentId, "")),
    _finalAssessmentId: str(settings._finalAssessmentId, str(existingAdaptiveContent._finalAssessmentId, "")),
  };

  await apiClient.put(`/api/content/course/${courseId}`, {
    _extensions: {
      ...obj(course._extensions),
      _adaptiveContent: nextAdaptiveContent,
    },
  });
}

// ── Estimated Time ───────────────────────────────────────────────────────────
// The `adapt-estimated-time` extension stores its settings in two places:
//   • course document `_extensions._estimatedTime` (or root `_estimatedTime`):
//       iconClass, textBefore, textAfter, moduleCompleted
//   • config document `_extensions._estimatedTime`:
//       _isEnabled, _debugEnabled, _attachTo
const ESTIMATED_TIME_EXTENSION_NAME = "adapt-estimated-time";

export interface CourseEstimatedTimeSettings {
  /** Whether the extension is enabled */
  _isEnabled: boolean;
  /** Debug mode */
  _debugEnabled: boolean;
  /** Where to place the view on the page */
  _attachTo: "" | "navigation-footer";
  /** CSS class for the clock icon */
  iconClass: string;
  /** Text displayed before the duration number */
  textBefore: string;
  /** Text displayed after the duration number (e.g. "minutes") */
  textAfter: string;
  /** Text shown when the module is completed */
  moduleCompleted: string;
}

export async function getCourseEstimatedTimeSettings(
  courseId: string,
): Promise<CourseEstimatedTimeSettings> {
  const [course, config] = await Promise.all([
    apiClient.get<AnyRecord>(`/api/content/course/${courseId}`),
    apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`),
  ]);

  // Course-level fields (icon + text strings)
  const courseExt = obj(obj(course._extensions)._estimatedTime);
  const courseRoot = obj(course._estimatedTime);
  const courseData = Object.keys(courseExt).length ? courseExt : courseRoot;

  // Config-level fields (enable toggles + attachTo)
  const configExt = obj(obj(config._extensions)._estimatedTime);

  const isInstalled = isExtensionInstalledByName(config, ESTIMATED_TIME_EXTENSION_NAME);

  return {
    _isEnabled: bool(configExt._isEnabled, isInstalled),
    _debugEnabled: bool(configExt._debugEnabled, false),
    _attachTo: (str(configExt._attachTo, "") as "" | "navigation-footer"),
    iconClass: str(courseData.iconClass, "icon-time"),
    textBefore: str(courseData.textBefore, "Remaining time to complete module:"),
    textAfter: str(courseData.textAfter, "minutes"),
    moduleCompleted: str(courseData.moduleCompleted, "Module completed."),
  };
}

export async function saveCourseEstimatedTimeSettings(
  courseId: string,
  settings: CourseEstimatedTimeSettings,
): Promise<void> {
  let course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  let config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);

  const shouldEnable = settings._isEnabled;
  const isInstalled = isExtensionInstalledByName(config, ESTIMATED_TIME_EXTENSION_NAME);

  // Enable or disable the extension as needed
  if (shouldEnable && !isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([ESTIMATED_TIME_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
      course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
      config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
    }
  } else if (!shouldEnable && isInstalled) {
    const ids = await resolveExtensionTypeIdsByNames([ESTIMATED_TIME_EXTENSION_NAME]);
    if (ids.length) {
      await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
    }
  }

  // Save course-level data (text strings)
  const existingCourseExt = obj(obj(course._extensions)._estimatedTime);
  const nextCourseData = {
    ...existingCourseExt,
    iconClass: settings.iconClass,
    textBefore: settings.textBefore,
    textAfter: settings.textAfter,
    moduleCompleted: settings.moduleCompleted,
  };
  const courseExtensions = {
    ...obj(course._extensions),
    _estimatedTime: nextCourseData,
  };
  await apiClient.put(`/api/content/course/${courseId}`, {
    _extensions: courseExtensions,
    _estimatedTime: nextCourseData,
  });

  // Save config-level data (enable toggles + attachTo)
  const configId = config._id;
  if (configId) {
    const existingConfigExt = obj(obj(config._extensions)._estimatedTime);
    const nextConfigData = {
      ...existingConfigExt,
      _isEnabled: shouldEnable,
      _debugEnabled: settings._debugEnabled,
      _attachTo: settings._attachTo,
    };
    await apiClient.patch(`/api/content/config/${configId}`, {
      _id: configId,
      _courseId: courseId,
      _extensions: {
        ...obj(config._extensions),
        _estimatedTime: nextConfigData,
      },
    });
  }
}

// ── Accessibility (_globals) ─────────────────────────────────────────────────
// Every accessibility text override lives in the course document's `_globals`
// object: core ARIA labels + instructions under `_accessibility`, plus per-plugin
// strings the framework injects under `_globals._extensions._<name>` and
// `_globals._components._<name>` when a plugin is installed. We read the whole
// object and write it back wholesale (a plain object, keyed exactly as stored) so
// no existing key is lost and no other subsystem (config, extensions) is touched.
export type GlobalsObject = { [key: string]: unknown };

export async function getCourseGlobals(courseId: string): Promise<GlobalsObject> {
  // Deliberately does NOT swallow errors: the Accessibility panel writes `_globals`
  // back wholesale, so if a transient fetch failure returned {} here, the next save
  // would overwrite the stored globals with defaults/empty (data loss). Let the
  // caller catch the failure and block saving until globals load successfully.
  const course = await apiClient.get<AnyRecord>(`/api/content/course/${courseId}`);
  const g = course?._globals;
  return g && typeof g === "object" ? (g as GlobalsObject) : {};
}

export async function saveCourseGlobals(courseId: string, globals: GlobalsObject): Promise<unknown> {
  return apiClient.put(`/api/content/course/${courseId}`, { _globals: globals });
}

// ── Accessibility config (config document `_accessibility`) ──────────────────
// Distinct from the `_globals` text: the config doc holds the accessibility
// feature toggle (`_isEnabled`) and the ARIA heading levels (`_ariaLevels`).
// Loaded/saved via /api/content/config, mirroring getCourseTechnicalSettings. The
// caller passes the FULL `_accessibility` object back so unrelated flags (e.g.
// _shouldSupportLegacyBrowsers) are preserved regardless of merge semantics.
export interface AccessibilityConfigResult {
  configId: string | null;
  accessibility: Record<string, unknown>;
}

export async function getAccessibilityConfig(courseId: string): Promise<AccessibilityConfigResult> {
  try {
    const cfg = await apiClient.get<AnyRecord>(`/api/content/config/${courseId}`);
    const acc = cfg?._accessibility;
    return {
      configId: typeof cfg?._id === "string" ? (cfg._id as string) : null,
      accessibility: acc && typeof acc === "object" ? (acc as Record<string, unknown>) : {},
    };
  } catch (err) {
    console.warn("Failed to fetch accessibility config", err);
    return { configId: null, accessibility: {} };
  }
}

export async function saveAccessibilityConfig(
  configId: string,
  courseId: string,
  accessibility: Record<string, unknown>
): Promise<unknown> {
  // Include _courseId so the config permission check can resolve the owning course
  // (same requirement as updateCourseTechnicalSettings / the navigation config PUT).
  return apiClient.patch(`/api/content/config/${configId}`, {
    _id: configId,
    _courseId: courseId,
    _accessibility: accessibility,
  });
}

interface CourseAssetRecord {
  _id: string;
  _fieldName?: string;
  _assetId?: string;
}

export async function getCourseAssetMappings(courseId: string): Promise<Record<string, string>> {
  const records = await apiClient.get<CourseAssetRecord[]>(
    `/api/content/courseasset?_contentTypeId=${encodeURIComponent(courseId)}&_contentType=course`
  );

  if (!Array.isArray(records)) return {};

  const mappings: Record<string, string> = {};
  for (const record of records) {
    if (!record?._fieldName || !record?._assetId) continue;
    mappings[record._fieldName] = record._assetId;
  }
  return mappings;
}

export async function createCourseAssetMapping(courseId: string, fieldName: string, assetId: string): Promise<void> {
  await apiClient.post("/api/content/courseasset", {
    _courseId: courseId,
    _contentType: "course",
    _contentTypeId: courseId,
    _fieldName: fieldName,
    _assetId: assetId,
    _contentTypeParentId: courseId,
  });
}

// All courseasset links for a course, keyed by filename (`_fieldName`) → asset
// `_id`. Used to resolve a stored `course/assets/<filename>` reference back to a
// servable `/api/asset/serve/<id>` URL when projecting course media into the
// storyboard.
export async function getCourseAssetIdMap(courseId: string): Promise<Record<string, string>> {
  try {
    const records = await apiClient.get<CourseAssetRecord[]>(
      `/api/content/courseasset?_courseId=${encodeURIComponent(courseId)}`
    );
    if (!Array.isArray(records)) return {};
    const map: Record<string, string> = {};
    for (const r of records) {
      if (r?._fieldName && r?._assetId) map[r._fieldName] = r._assetId;
    }
    return map;
  } catch {
    return {};
  }
}

// Link a DAM asset to a specific content node's field (component-scoped
// courseasset), mirroring the legacy scaffoldAssetView contract so publish
// asset-copy resolves. `filename` is the `course/assets/<filename>` basename.
export async function linkContentAsset(
  courseId: string,
  contentType: string,
  contentId: string,
  parentId: string,
  filename: string,
  assetId: string
): Promise<void> {
  if (!filename || !assetId) return;
  try {
    // Avoid duplicate link records for the same node+field.
    const existing = await apiClient.get<CourseAssetRecord[]>(
      `/api/content/courseasset?_courseId=${encodeURIComponent(courseId)}&_contentTypeId=${encodeURIComponent(contentId)}&_fieldName=${encodeURIComponent(filename)}`
    );
    if (Array.isArray(existing) && existing.length) return;
  } catch {
    /* fall through and attempt to create */
  }
  await apiClient.post("/api/content/courseasset", {
    _courseId: courseId,
    _contentType: contentType,
    _contentTypeId: contentId,
    _fieldName: filename,
    _assetId: assetId,
    _contentTypeParentId: parentId,
  });
}

export async function removeCourseAssetMappings(courseId: string, fieldName: string): Promise<void> {
  const records = await apiClient.get<CourseAssetRecord[]>(
    `/api/content/courseasset?_contentTypeId=${encodeURIComponent(courseId)}&_contentType=course&_fieldName=${encodeURIComponent(fieldName)}`
  );

  if (!Array.isArray(records) || records.length === 0) return;

  await Promise.all(
    records
      .filter((r): r is CourseAssetRecord & { _id: string } => !!r?._id)
      .map((r) => apiClient.delete(`/api/content/courseasset/${r._id}`))
  );
}

// Tracking/analytics helpers and API calls live in src/helpers/trackingAnalyticsHelper.ts.

// ── Course structure (modules / topics / sections / content groups / components)
// The Course Structure screen maps the real Adapt content hierarchy onto a
// 5-level model (see src/types/structure.ts):
//   Module        → menu contentobject (_type:'menu')
//   Topic         → page contentobject (_type:'page'; child of course or a module)
//   Section       → article
//   Content Group → block
//   Component     → component (_component / _componentType)
// Everything persists through the generic /api/content/:type CRUD routes.
import {
  LEVEL_TO_CONTENT_TYPE,
  type StructureLevel,
  type CourseStructure,
  type SModule,
  type STopic,
  type SSection,
  type SContentGroup,
  type SComponent,
} from "../types/structure";

interface EngineContentNode {
  _id: string;
  _courseId?: string;
  _parentId?: string;
  _type?: string;
  title?: string;
  displayTitle?: string;
  _componentTypeDisplayName?: string;
  subtitle?: string;
  _subtitle?: string;
  body?: string;
  pageBody?: string;
  description?: string;
  instruction?: string;
  _sortOrder?: number;
  _component?: string;
  _componentType?: string;
  _layout?: string;
  url?: string;
  _graphic?: Record<string, unknown>;
  _media?: Record<string, unknown>;
  linkText?: string;
  duration?: string;
  _lockType?: string;
  _lockedBy?: string[];
  _classes?: string;
  _htmlClasses?: string;
  _colorLabel?: string;
  requirecompletionof?: string | number;
  requireCompletionOf?: string | number;
  _requireCompletionOf?: string | number;
  _isOptional?: boolean;
  _isAvailable?: boolean;
  _isHidden?: boolean;
  _isVisible?: boolean;
  _isResetOnRevisit?: string | boolean;
  _onScreen?: Record<string, unknown>;
  _ariaLevel?: string;
  _isA11yCompletionDescriptionEnabled?: boolean;
  _extensions?: Record<string, unknown>;
  themeSettings?: Record<string, unknown>;
  menuSettings?: Record<string, unknown>;
  properties?: Record<string, unknown>;
}

// Adapt's content model.schema falls back to placeholder titles ("New Article
// Title" etc.) whenever a node is created without an explicit title. Filtering
// those out is a Storyboard concern — see the placeholderTitles import at the
// top of this file.

// A component type installed on the instance (GET /api/componenttype).
export interface ComponentTypeOption {
  component: string; // engine `_component` key, e.g. 'text'
  displayName: string;
  description: string;
  icon: string | null;
  _id: string; // componenttype ObjectId (→ component._componentType)
  version?: string; // omitted when the backend doesn't provide one
  properties: Record<string, unknown>;
}

const bySortOrder = (a: EngineContentNode, b: EngineContentNode): number =>
  (a._sortOrder ?? 0) - (b._sortOrder ?? 0);

export async function getContentByCourse(
  type: string,
  courseId: string
): Promise<EngineContentNode[]> {
  const rows = await apiClient.get<EngineContentNode[]>(
    `/api/content/${type}?_courseId=${courseId}`
  );
  return Array.isArray(rows) ? rows : [];
}

// Fetch the whole course tree and assemble it into the 5-level structure model.
export async function getCourseStructure(
  courseId: string,
  courseTitle = "Course"
): Promise<CourseStructure> {
  const [contentObjects, articles, blocks, components] = await Promise.all([
    getContentByCourse("contentobject", courseId),
    getContentByCourse("article", courseId),
    getContentByCourse("block", courseId),
    getContentByCourse("component", courseId),
  ]);

  const label = (n: EngineContentNode): string => {
    if (n._component === LAERDAL_MEDIA_COMPONENT) {
      return n._componentTypeDisplayName || "Laerdal Media";
    }
    return n.title || n.displayTitle || "Untitled";
  };
  const scalarString = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return "";
  };
  const scalarNumber = (value: unknown, fallback: number): number => {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
  };
  const objectValue = (value: unknown): Record<string, unknown> => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Return an empty object when string values are not valid JSON.
      }
    }
    return {};
  };
  const childrenOf = (rows: EngineContentNode[], parentId: string) =>
    rows.filter((r) => r._parentId === parentId).sort(bySortOrder);
  const componentsOf = (parentId: string) => {
    const blockComponents = childrenOf(components, parentId);
    if (blockComponents.length !== 2) return blockComponents;

    const left = blockComponents.find((component) => component._layout === "left");
    const right = blockComponents.find((component) => component._layout === "right");
    return left && right ? [left, right] : blockComponents;
  };

  const menus = contentObjects.filter((c) => c._type === "menu");
  const pages = contentObjects.filter((c) => c._type === "page");
  const childMenus = (parentId: string) =>
    menus.filter((m) => m._parentId === parentId).sort(bySortOrder);
  const childPages = (parentId: string) =>
    pages.filter((p) => p._parentId === parentId).sort(bySortOrder);

  const buildTopic = (page: EngineContentNode): STopic => {
    const pageGraphic = objectValue(page._graphic);
    const onScreen = objectValue(page._onScreen);

    return {
      id: page._id,
      title: label(page),
      displayTitle: page.displayTitle || "",
      sortOrder: page._sortOrder ?? 0,
      subtitle: page.subtitle || page._subtitle || "",
      body: page.body || "",
      pageBody: page.pageBody || "",
      instruction: page.instruction || "",
      description: page.description || "",
      colorLabel: page._colorLabel || "",
      graphic: {
        src: typeof pageGraphic?.src === "string" ? pageGraphic.src : "",
        alt: typeof pageGraphic?.alt === "string" ? pageGraphic.alt : "",
      },
      linkText: page.linkText || "View",
      duration: page.duration || "",
      lockType: page._lockType || "",
      lockedBy: Array.isArray(page._lockedBy)
        ? page._lockedBy.filter((item): item is string => typeof item === "string")
        : [],
      classes: page._classes || "",
      htmlClasses: scalarString(page._htmlClasses),
      requireCompletionOf: scalarString(
        page.requirecompletionof ?? page.requireCompletionOf ?? page._requireCompletionOf ?? "-1"
      ),
      isOptional: !!page._isOptional,
      isAvailable: page._isAvailable !== false,
      isHidden: !!page._isHidden,
      isVisible: page._isVisible !== false,
      onScreen: {
        _isEnabled: !!onScreen._isEnabled,
        _classes: scalarString(onScreen._classes),
        _percentInviewVertical: scalarNumber(onScreen._percentInviewVertical, 50),
      },
      ariaLevel: scalarString(page._ariaLevel),
      isA11yCompletionDescriptionEnabled: page._isA11yCompletionDescriptionEnabled !== false,
      extensions: objectValue(page._extensions),
      themeSettings: objectValue(page.themeSettings),
      menuSettings: objectValue(page.menuSettings),
      sections: childrenOf(articles, page._id).map(
        (article): SSection => ({
          id: article._id,
          title: label(article),
          displayTitle: article.displayTitle || "",
          description: article.body || article.description || "",
          instruction: article.instruction || "",
          themeSettings: objectValue(article.themeSettings),
          classes: article._classes || "",
          colorLabel: article._colorLabel || "",
          requireCompletionOf: scalarString(
            article.requirecompletionof ?? article.requireCompletionOf ?? article._requireCompletionOf ?? "-1"
          ),
          isOptional: !!article._isOptional,
          isAvailable: article._isAvailable !== false,
          isHidden: !!article._isHidden,
          isVisible: article._isVisible !== false,
          onScreen: (() => {
            const os = objectValue(article._onScreen);
            return {
              _isEnabled: !!os._isEnabled,
              _classes: scalarString(os._classes),
              _percentInviewVertical: scalarNumber(os._percentInviewVertical, 50),
            };
          })(),
          ariaLevel: scalarString(article._ariaLevel),
          isA11yCompletionDescriptionEnabled: article._isA11yCompletionDescriptionEnabled !== false,
          extensions: objectValue(article._extensions),
          contentGroups: childrenOf(blocks, article._id).map(
            (block): SContentGroup => ({
              id: block._id,
              title: label(block),
              displayTitle: block.displayTitle || "",
              description: block.body || block.description || "",
              instruction: block.instruction || "",
              themeSettings: objectValue(block.themeSettings),
              classes: block._classes || "",
              colorLabel: block._colorLabel || "",
              requireCompletionOf: scalarString(
                block.requirecompletionof ?? block.requireCompletionOf ?? block._requireCompletionOf ?? "-1"
              ),
              isOptional: !!block._isOptional,
              isAvailable: block._isAvailable !== false,
              isHidden: !!block._isHidden,
              isVisible: block._isVisible !== false,
              onScreen: (() => {
                const os = objectValue(block._onScreen);
                return {
                  _isEnabled: !!os._isEnabled,
                  _classes: scalarString(os._classes),
                  _percentInviewVertical: scalarNumber(os._percentInviewVertical, 50),
                };
              })(),
              ariaLevel: scalarString(block._ariaLevel),
              isA11yCompletionDescriptionEnabled: block._isA11yCompletionDescriptionEnabled !== false,
              extensions: objectValue(block._extensions),
              components: componentsOf(block._id).map(
                (comp): SComponent => {
                  const componentProperties = objectValue(comp.properties);
                  const componentOnScreen = objectValue(comp._onScreen);
                  return {
                    id: comp._id,
                    title: label(comp),
                    componentKey: comp._component || "",
                    layout: comp._layout === "left" || comp._layout === "right" || comp._layout === "full"
                      ? comp._layout
                      : undefined,
                    themeSettings: objectValue(comp.themeSettings),
                    subtitle:
                      typeof componentProperties.subtitle === "string"
                        ? (componentProperties.subtitle as string)
                        : "",
                    description: comp.body || comp.description || "",
                    instruction:
                      comp.instruction ||
                      (typeof componentProperties.instruction === "string"
                        ? (componentProperties.instruction as string)
                        : ""),
                    properties: componentProperties,
                    url: comp.url || "",
                    classes: comp._classes || "",
                    colorLabel: comp._colorLabel || "",
                    isOptional: !!comp._isOptional,
                    isAvailable: comp._isAvailable !== false,
                    isHidden: !!comp._isHidden,
                    isVisible: comp._isVisible !== false,
                    isResetOnRevisit:
                       comp._isResetOnRevisit === true ? "hard"
                       : comp._isResetOnRevisit === false ? "false"
                       : scalarString(comp._isResetOnRevisit) === "soft" ? "soft"
                       : scalarString(comp._isResetOnRevisit) === "hard" ? "hard"
                       : "false",
                    ariaLevel: scalarString(comp._ariaLevel),
                    isA11yCompletionDescriptionEnabled: comp._isA11yCompletionDescriptionEnabled !== false,
                    showDisplayTitleInPreview:
                      typeof comp.displayTitle === "string" ? comp.displayTitle.trim().length > 0 : false,
                    onScreen: {
                      _isEnabled: !!componentOnScreen._isEnabled,
                      _classes: scalarString(componentOnScreen._classes),
                      _percentInviewVertical: scalarNumber(componentOnScreen._percentInviewVertical, 50),
                    },
                    extensions: objectValue(comp._extensions),
                  };
                }
              ),
            })
          ),
        })
      ),
    };
  };

  // Menus nest recursively; each carries its child menus (sub-modules) + pages.
  const buildModule = (menu: EngineContentNode): SModule => ({
    id: menu._id,
    title: label(menu),
    sortOrder: menu._sortOrder ?? 0,
    modules: childMenus(menu._id).map(buildModule),
    topics: childPages(menu._id).map(buildTopic),
  });

  return {
    courseTitle,
    modules: childMenus(courseId).map(buildModule),
    topics: childPages(courseId).map(buildTopic),
  };
}

// ── Storyboard ⇄ course content bridge (ADAPT-3760, AC4/AC11) ───────────────
// Read: project the live course hierarchy into a BlockNote document so the
// storyboard reflects the real course. Each block's `id` is set to the source
// content `_id` (a component's body paragraph uses `<id>::body`) so edits can
// be written back to the exact node. Write: update titles/bodies of existing
// nodes matched by those ids. Structural create/delete/move is deferred to the
// Phase 4 generation engine and reported (never silently dropped).

// Exported so storyboardContentUpdate.ts (ADAPT-3760 "update content only"
// import mode) can build synthetic body-update blocks matching this exact
// convention, rather than duplicating the literal.
export const BODY_SUFFIX = "::body";

function stripHtml(html: string): string {
  return (html || "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeHtml(s: string): string {
  return (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// A BlockNote block's inline content → plain text.
function inlineToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((n) => (n && typeof (n as { text?: unknown }).text === "string" ? (n as { text: string }).text : ""))
    .join("");
}

// Same as inlineToText but keeps bold/italic/underline/strike run styling as
// real HTML tags — mirrors storyboardGeneration.ts's equivalent so a
// component's body formatting survives both the initial generate AND this
// "update content only" re-sync, not just the former.
function inlineToHtml(content: unknown): string {
  if (typeof content === "string") return escapeHtml(content);
  if (!Array.isArray(content)) return "";
  return content
    .map((n) => {
      if (!n || typeof (n as { text?: unknown }).text !== "string") return "";
      const styles = (n as { styles?: Record<string, boolean> }).styles || {};
      const wrap = (s: string) => {
        let html = escapeHtml(s);
        if (styles.bold) html = `<b>${html}</b>`;
        if (styles.italic) html = `<i>${html}</i>`;
        if (styles.underline) html = `<u>${html}</u>`;
        if (styles.strike) html = `<s>${html}</s>`;
        if (styles.subscript) html = `<sub>${html}</sub>`;
        if (styles.superscript) html = `<sup>${html}</sup>`;
        return html;
      };
      // A single run can itself contain '\n' (Shift+Enter typed directly in
      // the editor, not just docx import) — encode as <br/> rather than
      // closing/reopening a <p>, since this mirrors storyboardGeneration.ts's
      // equivalent (used there inside <li>/<td> wrappers, where a <p> split
      // would produce invalid markup) and a literal '\n' would otherwise just
      // collapse into plain whitespace in the browser (the break vanishes).
      return (n as { text: string }).text.split("\n").map(wrap).join("<br/>");
    })
    .join("");
}

const INLINE_MARK_TAGS: Record<string, "bold" | "italic" | "underline" | "strike" | "subscript" | "superscript"> = {
  STRONG: "bold",
  B: "bold",
  EM: "italic",
  I: "italic",
  U: "underline",
  S: "strike",
  STRIKE: "strike",
  SUB: "subscript",
  SUP: "superscript",
};
const HTML_PARAGRAPH_BOUNDARY_TAGS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6"]);

type Run = { text: string; styles: Record<string, boolean> };
type HtmlBlockKind = "paragraph" | "bulletListItem" | "numberedListItem" | "table";
interface HtmlBlockRuns {
  kind: HtmlBlockKind;
  runs: Run[];
  /** Only set when kind === "table": rows -> cells -> styled runs. */
  tableRows?: Run[][][];
}

// Extracts a table cell's inline content (text + bold/italic/etc marks) —
// a smaller, standalone version of htmlBodyToBlocks' own walk, since a cell
// is just "some inline HTML", never itself a paragraph/list/table boundary.
function extractCellRuns(el: Element): Run[] {
  const runs: Run[] = [];
  const walk = (node: ChildNode, styles: Record<string, boolean>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || "";
      if (text) runs.push({ text, styles });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName;
    if (tag === "BR") {
      runs.push({ text: "\n", styles });
      return;
    }
    const mark = INLINE_MARK_TAGS[tag];
    const nextStyles = mark ? { ...styles, [mark]: true } : styles;
    for (const child of Array.from((node as Element).childNodes)) walk(child, nextStyles);
  };
  for (const child of Array.from(el.childNodes)) walk(child, {});
  return runs;
}

// The reverse of inlineToHtml: a component's stored body HTML (e.g.
// `<p>A <b>bold</b> word</p><ul><li>one</li><li>two</li></ul>`, or a legacy
// plain-text body with no tags at all) → one block PER paragraph/list item,
// each run carrying real styles and each block tagged with its real BlockNote
// type — instead of the flattened, tag-stripped, always-"paragraph" string
// `stripHtml` used to produce (which erased bold/italic/underline/strike,
// collapsed every paragraph boundary to a bare '\n' inside one block, and
// turned <ul>/<ol> lists into plain text) on reload.
function htmlBodyToBlocks(html: string): HtmlBlockRuns[] {
  const container = document.createElement("div");
  container.innerHTML = html;
  const blocks: HtmlBlockRuns[] = [{ kind: "paragraph", runs: [] }];
  const current = () => blocks[blocks.length - 1];
  const startNew = (kind: HtmlBlockKind) => blocks.push({ kind, runs: [] });
  const walk = (node: ChildNode, styles: Record<string, boolean>, listKind: "ul" | "ol" | null) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || "";
      if (text) current().runs.push({ text, styles });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === "BR") {
      startNew(current().kind); // same kind — a break inside a list item stays a list item
      return;
    }
    if (tag === "UL" || tag === "OL") {
      for (const child of Array.from(el.childNodes)) walk(child, styles, tag === "UL" ? "ul" : "ol");
      startNew("paragraph"); // whatever follows the list is plain content again
      return;
    }
    if (tag === "LI") {
      startNew(listKind === "ol" ? "numberedListItem" : "bulletListItem");
      for (const child of Array.from(el.childNodes)) walk(child, styles, listKind);
      return;
    }
    if (tag === "TABLE") {
      // A real <table> (generated per storyboardGeneration.ts's table
      // handling) reconstructs as a native BlockNote table block, not plain
      // paragraphs — same "don't lose the structure on reload" reasoning as
      // lists.
      const tableRows = Array.from(el.querySelectorAll("tr")).map((tr) =>
        Array.from(tr.querySelectorAll(":scope > td, :scope > th")).map((cell) => extractCellRuns(cell))
      );
      if (tableRows.some((row) => row.some((cell) => cell.some((r) => r.text.trim())))) {
        blocks.push({ kind: "table", runs: [], tableRows });
      }
      startNew("paragraph"); // whatever follows the table is plain content again
      return;
    }
    const mark = INLINE_MARK_TAGS[tag];
    const nextStyles = mark ? { ...styles, [mark]: true } : styles;
    for (const child of Array.from(el.childNodes)) walk(child, nextStyles, listKind);
    if (HTML_PARAGRAPH_BOUNDARY_TAGS.has(tag)) startNew("paragraph");
  };
  for (const child of Array.from(container.childNodes)) walk(child, {}, null);
  return blocks.filter((b) => b.kind === "table" ? !!b.tableRows?.length : b.runs.some((r) => r.text.trim()));
}

interface StoryboardBlock {
  id?: string;
  type?: string;
  props?: { level?: number; kind?: string; title?: string; adaptComponent?: string; data?: string };
  content?: unknown;
}

export interface CourseWriteBackResult {
  updatedTitles: number;
  updatedBodies: number;
  /** Blocks in the doc with no matching course node (new structure — Phase 4). */
  unmapped: number;
}

// READ: course hierarchy → ordered BlockNote blocks (H1 Topic / H2 Section /
// H3 Content Group / H4 Component + body paragraph). Modules (menus) are
// flattened (implicit-single-Module mapping) — their pages emit as topics.
export async function getCourseStoryboardBlocks(courseId: string): Promise<unknown[]> {
  const [contentObjects, articles, blocks, components, assetIdMap] = await Promise.all([
    getContentByCourse("contentobject", courseId),
    getContentByCourse("article", courseId),
    getContentByCourse("block", courseId),
    getContentByCourse("component", courseId),
    getCourseAssetIdMap(courseId),
  ]);

  const label = storyboardLabel;
  // Plugin fields live under `properties`; fall back to the top level for any
  // legacy data written before that was fixed.
  const propOf = (n: EngineContentNode, key: "_graphic" | "_media") =>
    ((n.properties as Record<string, unknown> | undefined)?.[key] ?? n[key]) as Record<string, unknown> | undefined;
  const childrenOf = (rows: EngineContentNode[], parentId: string) =>
    rows.filter((r) => r._parentId === parentId).sort(bySortOrder);
  const pages = contentObjects.filter((c) => c._type === "page");
  const menus = contentObjects.filter((c) => c._type === "menu");

  const out: StoryboardBlock[] = [];

  // Graphic/media components project as rich sbComponent cards (so the chosen
  // asset renders + round-trips); every other component stays as an H4 heading
  // + body paragraph (keeps the text write-back contract intact).
  const emitMediaCard = (comp: EngineContentNode, mediaKind: "image" | "video" | "audio") => {
    const props = (comp.properties as Record<string, unknown>) || {};
    // `description` is an HTML string everywhere it's actually consumed
    // (BasicRichTextEditor, dangerouslySetInnerHTML via sanitizeEditorHtml in
    // componentBlock.tsx) — stripHtml() here used to delete every tag
    // (bold/italic/lists/paragraph breaks) on every single reload/reseed of
    // the Storyboard from the live course, which is what actually destroyed
    // formatting after Generate/Save (not the render templates, which pass
    // body through untouched). `comp.body` is trusted, already-stored
    // content — sanitization (if ever needed) belongs at the render/edit
    // boundary, which already sanitizes before display.
    const description = comp.body || "";
    const instruction = (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction;
    if (mediaKind === "image") {
      const image = imageFromMediaPoster(propOf(comp, "_media"), assetIdMap);
      out.push({
        id: comp._id,
        type: "sbComponent",
        props: {
          kind: "image",
          title: label(comp),
          adaptComponent: LAERDAL_MEDIA_COMPONENT,
          data: JSON.stringify({ showTitle: true, description, instruction, image }),
        },
      });
      return;
    }
    const { data } = mediaFromComponent(propOf(comp, "_media"), assetIdMap);
    out.push({
      id: comp._id,
      type: "sbComponent",
      props: {
        kind: mediaKind,
        title: label(comp),
        adaptComponent: LAERDAL_MEDIA_COMPONENT,
        data: JSON.stringify({ showTitle: true, description, instruction, media: data }),
      },
    });
  };

  const emitCard = (comp: EngineContentNode, kind: string, data: Record<string, unknown>) => {
    out.push({
      id: comp._id,
      type: "sbComponent",
      props: { kind, title: label(comp), adaptComponent: comp._component || kind, data: JSON.stringify(data) },
    });
  };

  const emitComponent = (comp: EngineContentNode) => {
    const kindOf = comp._component;
    const props = (comp.properties as Record<string, unknown>) || {};
    const sbKind = reverseKind(kindOf);

    // Media (laerdal-media / contrib media) → image/video/audio, classified by
    // which `_media` fields are set.
    if (kindOf === LAERDAL_MEDIA_COMPONENT) {
      emitMediaCard(comp, classifyLaerdalMedia(propOf(comp, "_media")));
      return;
    }
    if (kindOf === "media") {
      const { kind } = mediaFromComponent(propOf(comp, "_media"), assetIdMap);
      emitMediaCard(comp, kind);
      return;
    }
    // Graphic → Image card.
    if (kindOf === "graphic") {
      const image = imageFromGraphic(propOf(comp, "_graphic"), assetIdMap);
      emitCard(comp, "image", {
        showTitle: true,
        // See the matching comment in emitMediaCard — description is HTML,
        // not plain text; stripHtml() here destroyed formatting on reload.
        description: comp.body || "",
        instruction: (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction,
        image,
      });
      return;
    }
    // Accordion / Narrative → Grouped Content card. Items round-trip via
    // `_items[].{title, body, _graphic.src}` (accept legacy `.small`).
    if (sbKind === "groupedContent") {
      const rawItems = Array.isArray(props._items) ? (props._items as Array<Record<string, unknown>>) : [];
      const items = rawItems.map((it) => {
        const g = (it._graphic as { src?: string; small?: string } | undefined) || {};
        const link = g.src || g.small || "";
        return {
          title: String(it.title || ""),
          // `itemBody` is also an HTML rich-text field (componentBlock.tsx's
          // getRichTextEditableFields) — same fix as description above.
          body: String(it.body || ""),
          image: link, // persisted link (course/assets/<file> or external URL)
          imageUrl: resolveAssetUrl(link, assetIdMap), // servable preview
        };
      });
      emitCard(comp, "groupedContent", {
        showTitle: true,
        description: comp.body || "",
        instruction: (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction,
        items,
      });
      return;
    }
    // Assessment question components → assessment card (options + feedback).
    if (sbKind && isAssessmentComponentKind(sbKind)) {
      // `title`/`displayTitle` is a generic heading label, NOT the question —
      // the installed component's own schema defaults
      // (conf/componentPropertyDefaults.json) prove this for mcq/gmcq:
      // title/displayTitle default to "Check your understanding" while body
      // defaults to the question placeholder text.
      // So for those kinds, `body` is the question source; title/displayTitle
      // only surface as the separate block-level Title input when they carry
      // something OTHER than that generic default (an author-set label).
      const isMcqShaped = sbKind === "mcq" || sbKind === "gmcq";
      const ASSESSMENT_GENERIC_TITLES = new Set(["Check your understanding"]);
      const isGenericOrDefaultTitle = (t: string) => isDefaultSchemaTitle(t) || (isMcqShaped && ASSESSMENT_GENERIC_TITLES.has(t));
      const displayTitle = ((comp.displayTitle as string) || "").trim();
      const rawTitle = ((comp.title as string) || "").trim();
      const cleanDisplayTitle = isGenericOrDefaultTitle(displayTitle) ? "" : displayTitle;
      const cleanTitle = isGenericOrDefaultTitle(rawTitle) ? "" : rawTitle;
      // `data.question` is HTML (BasicRichTextEditor) — same fix as
      // description above; this used to strip all formatting on reload.
      const bodyText = comp.body || "";
      // Save writes the question to `body` (and the title to displayTitle) for
      // EVERY assessment kind, so body is always the question source on read-
      // back; title only seeds it when body is empty (legacy content).
      // Title-first for non-MCQ kinds made Matching show its title as the
      // question body after Save + reload (ADAPT-3976).
      const questionSeed = bodyText || cleanDisplayTitle || cleanTitle;
      // Block-title input stays empty unless the AT stored a distinct `title`
      // (independent of displayTitle) — avoids duplicating displayTitle into
      // the block-title input on reload.
      const blockTitleProp = cleanTitle && cleanTitle !== questionSeed ? cleanTitle : "";
      const data = parseAssessmentData(
        sbKind as AssessmentKind,
        props,
        questionSeed,
        (typeof props.instruction === 'string' ? props.instruction : '') || comp.instruction
      );
      out.push({
        id: comp._id,
        type: "sbAssessment",
        props: { kind: sbKind, title: blockTitleProp, adaptComponent: kindOf, data: JSON.stringify(data) },
      });
      return;
    }
    // H5P and Laerdal Form → their own cards. Config round-trips so a
    // save/reopen cycle preserves the picked asset / form fields.
    if (sbKind === "h5p") {
      const external = String(props._h5pExternalAsset || "");
      const asset = String(props.h5pAsset || "");
      const link = external || asset;
      const media = link
        ? {
            asset: {
              link,
              url: external ? external : resolveAssetUrl(asset, assetIdMap),
              external: !!external,
            },
          }
        : undefined;
      emitCard(comp, "h5p", {
        showTitle: true,
        // See the matching comment in emitMediaCard above.
        description: comp.body || "",
        instruction: (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction,
        media,
      });
      return;
    }
    if (sbKind === "laerdalForm") {
      // Reverse of the generation mapping in storyboardGeneration.ts.
      //
      // Generation collapses UI "Dropdown" and "Checkbox" onto the same
      // backend `_inputType: "options"` because Adapt has no boolean control.
      // The two are distinguished by the shape of the `options` array:
      //   * Checkbox  → exactly one option (the yes/no marker)
      //   * Dropdown  → zero or many options
      // Without this check every Checkbox field would round-trip as a
      // Dropdown, silently changing the author's intent on reload.
      const controlFor = (t: string, opts: unknown): string => {
        switch ((t || "").toLowerCase()) {
          case "textarea":
            return "Multi-Line Text";
          case "number":
          case "range":
            return "Number";
          case "options": {
            const arr = Array.isArray(opts) ? opts : [];
            return arr.length === 1 ? "Checkbox" : "Dropdown";
          }
          default:
            return "Single-Line Text";
        }
      };
      // Placeholder/options live nested per input type on the real component
      // (`_inputTypeText._placeholder`, `_inputTypeChoice.options`, etc.) —
      // see the matching write-side comment in storyboardGeneration.ts. Fall
      // back to a flat `_placeholder`/`options` on the item itself so content
      // saved before this fix (which wrote the flat shape) still round-trips.
      const placeholderOf = (it: Record<string, unknown>): string => {
        const text = it._inputTypeText as { _placeholder?: string } | undefined;
        const textarea = it._inputTypeTextArea as { _placeholder?: string } | undefined;
        const number = it._inputTypeNumber as { _placeholder?: string } | undefined;
        return String(
          text?._placeholder ?? textarea?._placeholder ?? number?._placeholder ?? it._placeholder ?? ""
        );
      };
      const optionsOf = (it: Record<string, unknown>): unknown => {
        const choice = it._inputTypeChoice as { options?: unknown } | undefined;
        return Array.isArray(choice?.options) ? choice.options : it.options;
      };
      const rawItems = Array.isArray(props._items) ? (props._items as Array<Record<string, unknown>>) : [];
      const fields = rawItems.map((it) => ({
        control: controlFor(String(it._inputType || "text"), optionsOf(it)),
        label: String(it._label || ""),
        placeholder: placeholderOf(it),
        mandatory: !!it._isRequired,
      }));
      emitCard(comp, "laerdalForm", {
        showTitle: true,
        // See the matching comment in emitMediaCard above.
        description: comp.body || "",
        instruction: (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction,
        fields,
      });
      return;
    }
    // Assessment Results → dedicated card that round-trips its bands and
    // retry. Not a real assessment/question component on the Adapt side
    // (sbKind resolves via assessmentResult, not isAssessmentComponentKind),
    // but listed under the Storyboard's Assessment section by design.
    if (sbKind === "assessmentResult") {
      const rawBands = Array.isArray(props._bands) ? (props._bands as Array<Record<string, unknown>>) : [];
      const retry = (props._retry as Record<string, unknown>) || {};
      emitCard(comp, "assessmentResult", {
        showTitle: true,
        description: "",
        instruction: "",
        result: {
          assessmentId: String(props._assessmentId || ""),
          completionBody: String(props._completionBody || ""),
          retryButton: String(retry.button || "Try again"),
          retryFeedback: String(retry.feedback || ""),
          bands: rawBands.map((b) => ({
            score: Math.max(0, Math.min(100, Number(b._score) || 0)),
            feedback: String(b.feedback || ""),
            allowRetry: !!b._allowRetry,
          })),
        },
      });
      return;
    }
    // Plain text (Adapt's "text" / "laerdal-text" component) → sbComponent
    // "text" card — the SAME clickable card (Show title / Description /
    // Instruction / AI / Delete) the "Add Content" flow already creates for a
    // brand-new Text component. This must match that shape exactly so every
    // text component in the course — including the empty default one seeded   // clickable and editable. Previously text fell through to the generic
    // "Unknown" fallback below, which emits a bare H4 heading + body
    // paragraph; with an empty body (the default component's starting state)
    // htmlBodyToBlocks() returns zero blocks, so nothing at all was rendered
    // for it — no heading, no paragraph, nothing to click.
    if (sbKind === "text") {
      const compTitle = label(comp);
      emitCard(comp, "text", {
        showTitle: !!compTitle,
        // This is THE primary case the reported "Generate Course → Preview
        // strips all formatting" bug traces to: a plain BlockNote paragraph
        // authored in the Storyboard generates into exactly this component
        // type (storyboardGeneration.ts), so every reload/reseed after
        // Generate/Save ran the author's real multi-paragraph/bold/list HTML
        // through stripHtml() here, deleting it — then the degraded result
        // got saved back as the new "clean" baseline on the very next
        // Save/Generate. See the matching comment in emitMediaCard above.
        description: comp.body || "",
        instruction: (typeof props.instruction === "string" ? props.instruction : "") || comp.instruction,
      });
      return;
    }
    // Unknown → H4 heading + body paragraph (text write-back contract).
    // Suppress the H4 entirely when the component has no authored title —
    // otherwise the storyboard/export show an anonymous heading line above
    // the body paragraph, which reads as an "empty title" placeholder.
    const compTitle = label(comp);
    if (compTitle) out.push({ id: comp._id, type: "heading", props: { level: 4 }, content: compTitle });
    // One native block PER paragraph/list-item in the stored body — each its
    // real BlockNote type (paragraph/bulletListItem/numberedListItem) with
    // its own bold/italic/underline/strike — not stripHtml's old flat,
    // unstyled, single '\n'-joined string that also turned <ul>/<ol> lists
    // into plain text. Only the FIRST keeps the special ::body id (the
    // "update content only" sync's 1-block-per-component contract can only
    // track one); the rest surface as new blocks there (pre-existing
    // "structural create is Phase 4" limit) but round-trip correctly through
    // a full Generate, which re-merges any number of consecutive blocks back
    // into this one component.
    const htmlBlocks = htmlBodyToBlocks(comp.body || "");
    htmlBlocks.forEach((b, i) => {
      const id = i === 0 ? `${comp._id}${BODY_SUFFIX}` : `${comp._id}-body-${i}`;
      if (b.kind === "table") {
        out.push({
          id,
          type: "table",
          content: {
            type: "tableContent",
            rows: (b.tableRows || []).map((cells) => ({
              cells: cells.map((cellRuns) => cellRuns.map((r) => ({ type: "text", text: r.text, styles: r.styles }))),
            })),
          },
        });
        return;
      }
      out.push({
        id,
        type: b.kind,
        content: b.runs.map((r) => ({ type: "text", text: r.text, styles: r.styles })),
      });
    });
  };
  const emitTopic = (page: EngineContentNode) => {
    const topicTitle = label(page);
    out.push({ id: page._id, type: "heading", props: { level: 1 }, content: topicTitle });
    for (const article of childrenOf(articles, page._id)) {
      const articleTitle = label(article);
      out.push({ id: article._id, type: "heading", props: { level: 2 }, content: articleTitle });
      // Each Adapt block is a real Content Group with its own identity. Keep
      // every heading, even when sibling groups share a title: generation
      // uses these ids to update the existing structure instead of creating
      // replacement groups for items whose ids were collapsed here.
      for (const blk of childrenOf(blocks, article._id)) {
        const title = label(blk);
        out.push({ id: blk._id, type: "heading", props: { level: 3 }, content: title });
        for (const comp of childrenOf(components, blk._id)) emitComponent(comp);
      }
    }
  };
  const emitMenu = (menu: EngineContentNode) => {
    for (const page of childrenOf(pages, menu._id)) emitTopic(page);
    for (const sub of childrenOf(menus, menu._id)) emitMenu(sub);
  };

  for (const page of childrenOf(pages, courseId)) emitTopic(page);
  for (const menu of childrenOf(menus, courseId)) emitMenu(menu);

  return out;
}

// WRITE: persist edits of EXISTING nodes (titles + text bodies) back to course
// content. New/removed/moved structure is NOT reconciled here (Phase 4) — such
// blocks are counted as `unmapped` and left for the generation engine.
export async function saveStoryboardToCourse(
  courseId: string,
  doc: unknown[]
): Promise<CourseWriteBackResult> {
  const [contentObjects, articles, blocks, components] = await Promise.all([
    getContentByCourse("contentobject", courseId),
    getContentByCourse("article", courseId),
    getContentByCourse("block", courseId),
    getContentByCourse("component", courseId),
  ]);

  const label = storyboardLabel;
  const index = new Map<
    string,
    { level: StructureLevel; title: string; body?: string; instruction?: string; component?: string; parentId?: string; properties?: Record<string, unknown> }
  >();
  contentObjects.forEach((c) =>
    index.set(c._id, { level: c._type === "menu" ? "module" : "topic", title: label(c) })
  );
  articles.forEach((a) => index.set(a._id, { level: "section", title: label(a) }));
  blocks.forEach((b) => index.set(b._id, { level: "contentGroup", title: label(b) }));
  components.forEach((c) =>
    index.set(c._id, {
      level: "component",
      title: label(c),
      body: c.body || "",
      // `properties.instruction` is the real field (every installed component
      // declares its own `instruction` in its OWN properties.schema — there is
      // no generic top-level `instruction` in the content model). `c.instruction`
      // is only a fallback for components a pre-fix Storyboard save wrote to
      // the wrong (inert, publish-ignored) top-level location.
      instruction: (typeof (c.properties as Record<string, unknown> | undefined)?.instruction === "string"
        ? ((c.properties as Record<string, unknown>).instruction as string)
        : c.instruction) || "",
      component: c._component,
      parentId: c._parentId,
      // Kept so an update can seed `patch.properties` from what's actually on
      // the live document before merging in the storyboard's own fields —
      // otherwise mergeProperties builds `properties` from scratch and wipes
      // every field the storyboard doesn't model (ADAPT-3760 properties-wipe fix).
      properties: c.properties,
    })
  );

  let updatedTitles = 0;
  let updatedBodies = 0;
  let unmapped = 0;
  const tasks: Promise<unknown>[] = [];
  const hasQuestions = (doc as Array<{ type?: string }>).some((block) => block.type === "sbAssessment");

  for (const component of components) {
    if (component._component !== LAERDAL_MEDIA_COMPONENT) continue;
    const properties = (component.properties as Record<string, unknown> | undefined) || {};
    const rawMedia =
      (properties._media as Record<string, unknown> | undefined) ||
      (component._media as Record<string, unknown> | undefined);
    if (rawMedia && Array.isArray(rawMedia.cc)) continue;
    const normalizedMedia = normalizeLaerdalMedia(rawMedia);
    tasks.push(
      apiClient.put(`/api/content/component/${component._id}`, {
        properties: {
          ...properties,
          _media: normalizedMedia,
        },
      })
    );
    component.properties = {
      ...properties,
      _media: normalizedMedia,
    };
  }

  for (const raw of doc as StoryboardBlock[]) {
    const id = raw && typeof raw.id === "string" ? raw.id : undefined;
    if (!id) continue;

    if (id.endsWith(BODY_SUFFIX)) {
      const compId = id.slice(0, -BODY_SUFFIX.length);
      const info = index.get(compId);
      if (!info || info.level !== "component") {
        unmapped += 1;
        continue;
      }
      // `raw.content` is either real BlockNote inline content (an array of
      // styled runs, from a live editor Save) or a pre-built HTML string (a
      // synthetic patch block from storyboardContentUpdate.ts's "Update
      // content only" import mode — see flattenComponentToText, which passes
      // a Text component's `body` through as-is, and that body is already
      // multi-paragraph styled HTML per storyboardGeneration.ts). Running an
      // already-HTML string through inlineToHtml's plain-text escaping would
      // double-encode it — the literal <p>/<b> tags show up on the page
      // instead of rendering, exactly the "seeing HTML tags" bug this fixes.
      const rawContent = raw.content;
      const alreadyHtml = typeof rawContent === "string" && rawContent.trim().startsWith("<");
      const nextBodyHtml = alreadyHtml ? rawContent : `<p>${inlineToHtml(rawContent)}</p>`;
      const nextPlainText = alreadyHtml ? stripHtml(rawContent) : inlineToText(rawContent);
      if (nextPlainText !== stripHtml(info.body || "")) {
        tasks.push(apiClient.put(`/api/content/component/${compId}`, { body: nextBodyHtml }));
        updatedBodies += 1;
      }
      continue;
    }

    const info = index.get(id);
    if (!info) {
      unmapped += 1; // new block — structural create is Phase 4
      continue;
    }
    if (raw.type === "heading") {
      const nextTitle = inlineToText(raw.content).trim();
      if (nextTitle && nextTitle !== info.title) {
        tasks.push(renameStructureNode(info.level, id, nextTitle));
        updatedTitles += 1;
      }
      continue;
    }
    // Media card mapped to an existing graphic/media component → write its
    // asset fields (+ title) and (re)link the courseasset for publish.
    if (raw.type === "sbComponent" && info.level === "component") {
      const kind = raw.props?.kind;
      let parsed: {
        showTitle?: boolean;
        image?: ImageData;
        media?: MediaData;
        description?: string;
        instruction?: string;
        items?: Array<{ title?: string; body?: string; image?: string; imageAssetId?: string }>;
        fields?: Array<{ control?: string; label?: string; placeholder?: string; mandatory?: boolean }>;
        result?: {
          assessmentId?: string;
          completionBody?: string;
          retryButton?: string;
          retryFeedback?: string;
          bands?: Array<{ score?: number; feedback?: string; allowRetry?: boolean }>;
        };
      } = {};
      try {
        parsed = raw.props?.data ? JSON.parse(raw.props.data) : {};
      } catch {
        parsed = {};
      }
      const patch: Record<string, unknown> = {};
      const nextTitle = (raw.props?.title || "").trim();
      const showTitle = parsed.showTitle !== false;
      if (nextTitle && nextTitle !== info.title) {
        patch.title = nextTitle;
        updatedTitles += 1;
      }
      patch.displayTitle = showTitle ? nextTitle : "";
      let assetLink: string | undefined;
      let assetId: string | undefined;
      const isLaerdalMedia = info.component === LAERDAL_MEDIA_COMPONENT;
      const isGrouped =
        info.component === "accordion" ||
        info.component === "laerdal-narrative" ||
        info.component === "narrative";
      // Seed from what's actually live on the document BEFORE merging —
      // mergeProperties merges onto `patch.properties` if already present, so
      // this preserves any property the storyboard doesn't model instead of
      // replacing the whole object with just the new patch (ADAPT-3760).
      const seedProperties = () => {
        if (patch.properties === undefined) patch.properties = { ...(info.properties || {}) };
      };
      if (kind === "image" && (info.component === "graphic" || isLaerdalMedia)) {
        // Image → _graphic (or legacy laerdal-media poster if the existing comp
        // is a laerdal-media from a course generated before this change).
        // Plugin fields nest under `properties` (top-level is dropped by the
        // content model).
        seedProperties();
        mergeProperties(patch, isLaerdalMedia ? buildImageAsMedia(parsed.image) : buildGraphicField(parsed.image));
        assetLink = parsed.image?.link;
        assetId = parsed.image?.assetId;
        patch.body = parsed.description || "";
        mergeProperties(patch, { instruction: parsed.instruction || "" });
      } else if ((kind === "video" || kind === "audio") && (isLaerdalMedia || info.component === "media")) {
        seedProperties();
        const originalMedia = (info.properties?._media as Record<string, unknown> | undefined) || {};
        mergeProperties(patch, buildMediaField(kind, parsed.media, originalMedia));
        for (const asset of mediaAssetRefs(parsed.media)) {
          tasks.push(linkContentAsset(courseId, "component", id, info.parentId || "", filenameFromLink(asset.link), asset.assetId!));
        }
        patch.body = parsed.description || "";
        mergeProperties(patch, { instruction: parsed.instruction || "" });
      } else if (kind === "groupedContent" && isGrouped) {
        // Grouped Content → accordion / narrative `properties._items` with
        // `_graphic.src` (matches the installed schemas). Persist any link
        // (course/assets/<file> or external URL).
        seedProperties();
        const items = Array.isArray(parsed.items) ? parsed.items : [];
        mergeProperties(patch, {
          _items: items.map((it) => {
            const rawBody = (it?.body || "").trim();
            const body = rawBody
              ? rawBody.startsWith("<")
                ? rawBody
                : `<p>${escapeHtml(rawBody)}</p>`
              : "";
            const imgLink = (it?.image || "").trim();
            return { title: it?.title || "", body, _graphic: { alt: "", src: imgLink, attribution: "" } };
          }),
        });
        patch.body = parsed.description || "";
        mergeProperties(patch, { instruction: parsed.instruction || "" });
        // Each item image needs its own courseasset link for publish.
        for (const it of items) {
          const fn = filenameFromLink((it?.image || "").trim());
          if (fn && it?.imageAssetId) {
            tasks.push(linkContentAsset(courseId, "component", id, info.parentId || "", fn, it.imageAssetId));
          }
        }
      } else if (kind === "h5p" && info.component === "laerdal-h5p") {
        seedProperties();
        const asset = parsed.media?.asset;
        mergeProperties(patch, {
          _h5pExternalAsset: asset?.external ? asset.link || asset.url || "" : "",
          h5pAsset: asset?.external ? "" : asset?.link || "",
        });
        assetLink = asset?.link;
        assetId = asset?.assetId;
        patch.body = parsed.description || "";
        mergeProperties(patch, { instruction: parsed.instruction || "" });
      } else if (kind === "laerdalForm" && info.component === "laerdal-form") {
        seedProperties();
        const inputTypeFor = (control: string): string => {
          switch ((control || "").toLowerCase()) {
            case "multi-line text":
              return "textarea";
            case "number":
              return "number";
            case "dropdown":
            case "checkbox":
              return "options";
            default:
              return "text";
          }
        };
        const slugify = (value: string, index: number) =>
          (value || `field-${index + 1}`)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || `field-${index + 1}`;
        const fields = Array.isArray(parsed.fields) ? parsed.fields : [];
        mergeProperties(patch, {
          _items: fields.map((field, index) => {
            const control = field?.control || "";
            const _inputType = inputTypeFor(control);
            const item: Record<string, unknown> = {
              _inputType,
              _label: field?.label || "",
              _name: slugify(field?.label || "", index),
              _isRequired: !!field?.mandatory,
            };
            // See the matching comment in storyboardGeneration.ts — the installed
            // adapt-laerdal-form schema nests placeholder/options per input type.
            if (_inputType === "text") item._inputTypeText = { _placeholder: field?.placeholder || "" };
            else if (_inputType === "textarea") item._inputTypeTextArea = { _placeholder: field?.placeholder || "" };
            else if (_inputType === "number") item._inputTypeNumber = { _placeholder: field?.placeholder || "" };
            else if (_inputType === "options") {
              item._inputTypeChoice = {
                options: control.toLowerCase() === "checkbox" ? [{ label: field?.placeholder || "Yes" }] : [],
              };
            }
            return item;
          }),
        });
        patch.body = parsed.description || "";
        mergeProperties(patch, { instruction: parsed.instruction || "" });
      } else if (kind === "assessmentResult" && info.component === "assessmentResults") {
        seedProperties();
        const result = parsed.result || {};
        const bands = Array.isArray(result.bands) ? result.bands : [];
        mergeProperties(patch, {
          _assessmentId: (result.assessmentId || "").trim() || undefined,
          _completionBody: result.completionBody || "",
          _isVisibleBeforeCompletion: false,
          _setCompletionOn: "pass",
          _resetType: "hard",
          _retry: {
            button: result.retryButton || "Try again",
            feedback: result.retryFeedback || "",
            _routeToAssessment: true,
          },
          _bands: bands
            .slice()
            .sort((a, b) => (Number(a?.score) || 0) - (Number(b?.score) || 0))
            .map((band) => ({
              _score: Math.max(0, Math.min(100, Number(band?.score) || 0)),
              feedback: band?.feedback || "",
              feedbackNotFinal: band?.feedback || "",
              _allowRetry: !!band?.allowRetry,
            })),
        });
      } else if (kind === "text" && (info.component === "text" || info.component === "laerdal-text")) {
        // Plain text component — write the edited description back onto
        // `body` and the instruction field, so the sbComponent "text" card
        // (used for every text component, including the default one —
        // ADAPT-3902) round-trips exactly like the legacy heading+paragraph
        // contract did.
        // `data.description` for this card is a BasicRichTextEditor field —
        // real HTML (<p>/<strong>/<ul>/etc.), the same as every other card's
        // description — NOT always-plain-text as a previous version of this
        // comment assumed. Unconditionally escaping it turned any formatting
        // the author applied (or any literal tag that survived a reload —
        // see the emitMediaCard-side fix for the cause) into VISIBLE escaped
        // text (e.g. a literal "&lt;br&gt;"), and collapsed every paragraph
        // into one. Mirror the ::body branch's own `alreadyHtml` check above
        // instead: treat a leading "<" as real HTML and pass it through;
        // only escape+wrap when it's genuinely plain text (e.g. typed
        // directly without going through the rich editor).
        const rawDescription = (parsed.description || "").trim();
        const alreadyHtmlDescription = rawDescription.startsWith("<");
        const nextBodyHtml = !rawDescription
          ? ""
          : alreadyHtmlDescription
            ? rawDescription
            : `<p>${escapeHtml(rawDescription)}</p>`;
        if (stripHtml(nextBodyHtml) !== stripHtml(info.body || "") || nextBodyHtml !== (info.body || "")) {
          patch.body = nextBodyHtml;
        }
        const nextInstruction = (parsed.instruction || "").trim();
        if (nextInstruction !== (info.instruction || "")) {
          seedProperties();
          mergeProperties(patch, { instruction: nextInstruction });
        }
      }
      if (Object.keys(patch).length) {
        tasks.push(apiClient.put(`/api/content/component/${id}`, patch));
        updatedBodies += 1;
        if (assetId && assetLink) {
          const fn = filenameFromLink(assetLink);
          if (fn) tasks.push(linkContentAsset(courseId, "component", id, info.parentId || "", fn, assetId));
        }
      }
      continue;
    }
    // Assessment card (mcq/gmcq/matching/reorder/textInput/slider/checklist)
    // mapped to an existing question component → write its real question
    // data (options/correct-flags/feedback/etc., not just the title). This
    // was previously missing entirely — an assessment's title could be
    // renamed via the generic heading branch, but its actual question data
    // never persisted through this write-back path (ADAPT-3760).
    if (raw.type === "sbAssessment" && info.level === "component") {
      const kind = raw.props?.kind;
      if (kind && isAssessmentComponentKind(kind)) {
        let data: AssessmentData = { question: "" };
        try {
          data = raw.props?.data ? (JSON.parse(raw.props.data) as AssessmentData) : { question: "" };
        } catch {
          data = { question: "" };
        }
        const patch: Record<string, unknown> = {};
        const nextTitle = (raw.props?.title || "").trim();
        const showTitle = data.showTitle !== false;
        if (nextTitle && nextTitle !== info.title) {
          patch.title = nextTitle;
          updatedTitles += 1;
        }
        patch.displayTitle = showTitle ? nextTitle : "";
        // `data.question` is a BasicRichTextEditor field — real HTML, same as
        // description/instruction elsewhere in this file (see the ::body and
        // sbComponent-description branches above). Unconditionally
        // escape+wrap here turned authored formatting into visible escaped
        // text (literal "&lt;strong&gt;") on every save; mirror the same
        // `alreadyHtml` check instead.
        const rawQuestion = (data.question || "").trim();
        const alreadyHtmlQuestion = rawQuestion.startsWith("<");
        patch.body = !rawQuestion ? "" : alreadyHtmlQuestion ? rawQuestion : `<p>${escapeHtml(rawQuestion)}</p>`;
        const assessmentFields = buildAssessmentFields(kind as AssessmentKind, data);
        if (Object.keys(assessmentFields).length || data.instruction !== undefined) {
          // Seed from live properties first — same reasoning as the
          // sbComponent branch above (ADAPT-3760 properties-wipe fix).
          // `instruction` nests under `properties` like every other plugin
          // field (see the matching comment on the sbComponent branch) — it
          // is never a generic top-level model field.
          patch.properties = { ...(info.properties || {}) };
          if (Object.keys(assessmentFields).length) mergeProperties(patch, assessmentFields);
          mergeProperties(patch, { instruction: data.instruction || "" });
        }
        if (Object.keys(patch).length) {
          tasks.push(apiClient.put(`/api/content/component/${id}`, patch));
          updatedBodies += 1;
        }
      }
    }
  }

  if (hasQuestions) tasks.push(ensureQuestionFeedbackExtensions(courseId));

  await Promise.all(tasks);
  return { updatedTitles, updatedBodies, unmapped };
}

const TUTOR_EXTENSION_NAME = "adapt-contrib-tutor";
const ANSWER_SPECIFIC_FEEDBACK_EXTENSION_NAME = "adapt-answer-specific-feedback";

export async function ensureQuestionFeedbackExtensions(courseId: string): Promise<void> {
  await seedMissingCourseDefaults(courseId);
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const toEnable = [TUTOR_EXTENSION_NAME, ANSWER_SPECIFIC_FEEDBACK_EXTENSION_NAME]
    .filter((name) => !isExtensionInstalledByName(config, name));

  if (toEnable.length) {
    const ids = await resolveExtensionTypeIdsByNames(toEnable);
    if (ids.length) {
      await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
    }
  }

}

// ── Component types (Add Component drawer) ──────────────────────────────────
export async function getAvailableComponents(): Promise<ComponentTypeOption[]> {
  const rows = await apiClient.get<
    Array<Partial<ComponentTypeOption> & { component?: string }>
  >("/api/componenttype");
  return (Array.isArray(rows) ? rows : [])
    .filter((c) => c && c.component)
    .map((c) => ({
      component: c.component as string,
      displayName:
        c.component === LAERDAL_MEDIA_COMPONENT
          ? "Laerdal Media"
          : c.displayName || (c.component as string),
      description: c.description || "",
      icon: c.icon || null,
      _id: c._id as string,
      version: c.version, // leave undefined if absent — server applies its default
      properties: c.properties || {},
    }));
}

// Merged content schemas keyed by component name (GET /api/content/schema),
// cached for the session. Used to pre-populate a new component's defaults so
// question components (e.g. mcq) get a valid _buttons sub-tree at runtime.
// Ported from adapt-preview-edit/js/contentEditView.js (fetchMergedComponentSchema).
let mergedSchemaCache: Record<string, { properties?: Record<string, unknown> }> | null = null;
let mergedSchemaRequest: Promise<typeof mergedSchemaCache> | null = null;

async function loadMergedSchema(): Promise<typeof mergedSchemaCache> {
  if (mergedSchemaCache) return mergedSchemaCache;
  if (!mergedSchemaRequest) {
    mergedSchemaRequest = apiClient.get<NonNullable<typeof mergedSchemaCache>>("/api/content/schema")
      .then((schema) => {
        mergedSchemaCache = schema;
        return schema;
      })
      .finally(() => {
        mergedSchemaRequest = null;
      });
  }
  return mergedSchemaRequest;
}

async function fetchMergedComponentSchema(
  componentKey: string
): Promise<{ properties?: Record<string, unknown> } | null> {
  if (!componentKey) return null;
  try {
    await loadMergedSchema();
    return mergedSchemaCache?.[componentKey] ?? null;
  } catch {
    return null;
  }
}

export async function getMergedContentSchema(schemaKey: string): Promise<Record<string, unknown> | null> {
  const key = (schemaKey || "").trim();
  if (!key) return null;

  try {
    await loadMergedSchema();
    const entry = mergedSchemaCache?.[key];
    return entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasOwnRecordKey(value: unknown, key: string): boolean {
  return !!value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, key);
}

export async function componentSchemaSupportsPropertiesField(
  componentKey: string,
  fieldName: string
): Promise<boolean> {
  const key = (componentKey || "").trim();
  const field = (fieldName || "").trim();
  if (!key || !field) return false;

  const schema = await fetchMergedComponentSchema(key);
  if (!schema?.properties || typeof schema.properties !== "object") {
    return false;
  }

  const root = schema.properties as Record<string, unknown>;
  const candidates: unknown[] = [
    root,
    (root as { properties?: unknown }).properties,
    ((root as { properties?: { properties?: unknown } }).properties as { properties?: unknown } | undefined)?.properties,
  ];

  for (const candidate of candidates) {
    if (hasOwnRecordKey(candidate, field)) {
      return true;
    }
  }

  return false;
}

// Component-specific property schema (GET /api/componenttype, `.properties`),
// keyed by `_component`. Ported from adapt-preview-edit/js/componentConfigView.js
// (`ComponentConfigView` fetches `/api/componentType` and matches by `.component`).
// Feeds the page editor's Component "Behaviour" accordion (dynamic per-component
// fields), separately from `fetchMergedComponentSchema` above (used for defaults).
let componentTypePropertiesCache: Record<string, Record<string, unknown>> | null = null;

export async function getComponentBehaviourSchema(
  componentKey: string
): Promise<Record<string, unknown>> {
  const key = (componentKey || "").trim().toLowerCase();
  if (!key) return {};

  if (!componentTypePropertiesCache) {
    const rows = await apiClient.get<Array<{ component?: string; properties?: Record<string, unknown> }>>(
      "/api/componenttype"
    );
    componentTypePropertiesCache = {};
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      if (row && row.component) {
        componentTypePropertiesCache![row.component.toLowerCase()] =
          row.properties && typeof row.properties === "object" ? row.properties : {};
      }
    });
  }

  const availableTypeSchema = componentTypePropertiesCache[key];
  if (availableTypeSchema) return availableTypeSchema;

  // Deprecated component types are intentionally absent from
  // /api/componenttype, but an existing course instance must remain editable.
  const mergedSchema = await fetchMergedComponentSchema(key);
  return mergedSchema?.properties ?? {};
}

// ── Extensions accordion (Topic/Section/Content Group/Component) ───────────
// Installed extensions (GET /api/extensiontype) — the plugin-manager record,
// keyed by `.name` (the bower package name, e.g. "adapt-contrib-trickle").
export interface ExtensionTypeOption {
  _id: string;
  name: string;
  displayName: string;
  version?: string;
}

let extensionTypeOptionsCache: ExtensionTypeOption[] | null = null;
let extensionTypeRowsPromise: Promise<EngineExtensionType[]> | null = null;

async function getExtensionTypeRows(): Promise<EngineExtensionType[]> {
  if (!extensionTypeRowsPromise) {
    extensionTypeRowsPromise = apiClient.get<EngineExtensionType[]>("/api/extensiontype")
      .then((rows) => Array.isArray(rows) ? rows : [])
      .catch((error) => {
        extensionTypeRowsPromise = null;
        throw error;
      });
  }

  return extensionTypeRowsPromise;
}

export async function getExtensionTypeOptions(): Promise<ExtensionTypeOption[]> {
  if (!extensionTypeOptionsCache) {
    const rows = await getExtensionTypeRows();
    extensionTypeOptionsCache = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && row.name)
      .map((row) => ({
        _id: row._id as string,
        name: row.name as string,
        displayName: row.displayName || (row.name as string),
        version: row.version,
      }));
  }
  return extensionTypeOptionsCache;
}

export async function getExtensionTypeSchemaByName(extensionName: string): Promise<Record<string, unknown> | null> {
  const normalizedTarget = normalize(extensionName);
  if (!normalizedTarget) return null;

  const rows = await getExtensionTypeRows();
  const match = rows.find((row) => {
    const candidates = [row.name, row.displayName, row.targetAttribute]
      .map((value) => normalize(value))
      .filter(Boolean);
    return candidates.includes(normalizedTarget);
  });

  if (!match?.properties || typeof match.properties !== "object" || Array.isArray(match.properties)) {
    return null;
  }

  return match.properties;
}

// Enables an extension type for a course (POST /api/extension/enable/:courseId),
// so the framework build actually bundles it. Safe to call redundantly — the
// server no-ops if the extension is already enabled for the course.
export async function enableExtensionForCourse(courseId: string, extensionTypeId: string): Promise<void> {
  if (!courseId || !extensionTypeId) return;
  try {
    await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: [extensionTypeId] });
  } catch (err) {
    console.warn("Failed to enable extension for course", err);
  }
}

// Disables an extension type for a course (POST /api/extension/disable/:courseId).
// The server cascades this across the WHOLE course in one shot — it $unsets the
// extension's `_extensions.<targetAttribute>` from every course/contentobject/
// article/block/component document belonging to this course, and removes its
// entry from config._enabledExtensions (see plugins/content/extension/index.js
// toggleExtensions) — i.e. this is the single source of truth for "remove this
// extension from everywhere", not something the client needs to replicate
// document-by-document.
export async function disableExtensionForCourse(courseId: string, extensionTypeId: string): Promise<void> {
  if (!courseId || !extensionTypeId) return;
  try {
    await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: [extensionTypeId] });
  } catch (err) {
    console.warn("Failed to disable extension for course", err);
    throw err;
  }
}

const PREVIEW_EDIT_EXTENSION_NAME = "adapt-preview-edit";

// New UI Preview always needs this extension available: Quick Edit invokes its
// text-only iframe bridge. This is intentionally strict (unlike the generic
// editor helper above) so Preview can surface a real failure instead of
// building a shell that lacks the bridge.
export async function ensurePreviewEditEnabledForCourse(courseId: string): Promise<void> {
  if (!courseId) throw new Error("Course id is required to prepare Quick Edit.");

  const config = await apiClient.get<EngineConfigDetails>(`/api/content/config/${courseId}`);
  const installed = Object.values(config._enabledExtensions ?? {}).some(
    (extension) => extension?.name === PREVIEW_EDIT_EXTENSION_NAME
  );
  if (installed) return;

  const extensionTypes = await getExtensionTypeOptions();
  const previewEdit = extensionTypes.find((extension) => extension.name === PREVIEW_EDIT_EXTENSION_NAME);
  if (!previewEdit?._id) {
    throw new Error("The Adapt Preview Editor extension is not installed on this environment.");
  }

  await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: [previewEdit._id] });
}

export type ExtensionSchemaLevel = "course" | "contentobject" | "article" | "block" | "component";

export interface ExtensionFieldSchema {
  type?: string;
  title?: string;
  legend?: string;
  name?: string; // extensiontype `.name` this settings key belongs to (set server-side from pluginLocations)
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

const EXTENSION_SCHEMA_LEVELS: ExtensionSchemaLevel[] = ["course", "contentobject", "article", "block", "component"];
let extensionSchemasByLevelCache: Record<ExtensionSchemaLevel, Record<string, ExtensionFieldSchema>> | null = null;

// Extension settings fields available at each content level, sourced from
// GET /api/content/schema: the server merges every installed extension's
// `pluginLocations` schema onto the matching level's `_extensions.properties`
// (see contentmanager.js `processPluginLocations`/`filterSchemas`). Only
// extensions with a schema entry for a given level should be offered there
// (e.g. Trickle only declares `article`/`block` locations, so it's only
// ever listed as available on Section/Content Group, never Topic/Component).
export async function getExtensionSchemasByLevel(): Promise<
  Record<ExtensionSchemaLevel, Record<string, ExtensionFieldSchema>>
> {
  if (!extensionSchemasByLevelCache) {
    await loadMergedSchema();
    const result = {} as Record<ExtensionSchemaLevel, Record<string, ExtensionFieldSchema>>;
    for (const level of EXTENSION_SCHEMA_LEVELS) {
      const levelSchema = (mergedSchemaCache as Record<string, unknown> | null)?.[level] as
        | { _extensions?: { properties?: Record<string, ExtensionFieldSchema> } }
        | undefined;
      result[level] = levelSchema?._extensions?.properties ?? {};
    }
    extensionSchemasByLevelCache = result;
  }
  return extensionSchemasByLevelCache;
}

// Theme/menu settings fields available at each content level, sourced from
// GET /api/content/schema (contentmanager.js processPluginLocations merges
// every installed themetype's/menutype's `pluginLocations` schema onto the
// matching level's `themeSettings`/`menuSettings` properties, keyed by that
// plugin's own `targetAttribute`, e.g. `_vanilla`/`_life`/`_boxMenu`). Each
// keyed entry additionally carries a `.name` (the owning theme/menu's bower
// package name, set server-side) so the CURRENTLY APPLIED theme/menu's entry
// can be looked up by matching against course config `_theme`/`_menu` -
// mirrors the old tool's schemas.js `trimDisabledPlugins` (which keeps only
// the schema entry whose `targetAttribute` equals the applied plugin).
export interface PluginSettingsFieldSchema {
  name?: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

let themeSettingsSchemaByLevelCache: Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>> | null = null;
let menuSettingsSchemaByLevelCache: Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>> | null = null;

async function getPluginSettingsSchemaByLevel(
  settingsProperty: "themeSettings" | "menuSettings"
): Promise<Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>>> {
  await loadMergedSchema();
  const result = {} as Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>>;
  for (const level of EXTENSION_SCHEMA_LEVELS) {
    const levelSchema = (mergedSchemaCache as Record<string, unknown> | null)?.[level] as
      | Record<string, { properties?: Record<string, PluginSettingsFieldSchema> } | undefined>
      | undefined;
    result[level] = levelSchema?.[settingsProperty]?.properties ?? {};
  }
  return result;
}

export async function getThemeSettingsSchemaByLevel(): Promise<
  Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>>
> {
  if (!themeSettingsSchemaByLevelCache) {
    themeSettingsSchemaByLevelCache = await getPluginSettingsSchemaByLevel("themeSettings");
  }
  return themeSettingsSchemaByLevelCache;
}

export async function getMenuSettingsSchemaByLevel(): Promise<
  Record<ExtensionSchemaLevel, Record<string, PluginSettingsFieldSchema>>
> {
  if (!menuSettingsSchemaByLevelCache) {
    menuSettingsSchemaByLevelCache = await getPluginSettingsSchemaByLevel("menuSettings");
  }
  return menuSettingsSchemaByLevelCache;
}

// Find the schema entry (and its keyed property-set) belonging to the plugin
// whose bower package `name` matches the applied theme/menu name for a given
// level - i.e. the ONLY entry whose fields should actually be rendered.
export function findAppliedPluginSchemaFields(
  levelSchemas: Record<string, PluginSettingsFieldSchema> | undefined,
  appliedPluginName: string
): Record<string, unknown> | null {
  if (!levelSchemas) return null;
  const match = Object.values(levelSchemas).find((entry) => entry?.name === appliedPluginName);
  return match?.properties ?? null;
}

// Same lookup as findAppliedPluginSchemaFields, but returns the schema's own
// KEY (e.g. "_life-v2") rather than its fields — this is the real, engine-
// authoritative `themeSettings`/`menuSettings` object key for the currently
// applied theme/menu at this level, straight from the plugin's own
// `targetAttribute` (server-stamped as this entry's `.name` match). Prefer
// this over any hand-rolled name-substring heuristic (e.g. guessing "_life"
// vs "_life-v2" from the theme's display name) - those heuristics can only
// ever guess, and guessing wrong silently strands saved settings under a key
// the real theme/old tool never reads.
export function findAppliedPluginSchemaKey(
  levelSchemas: Record<string, PluginSettingsFieldSchema> | undefined,
  appliedPluginName: string
): string | null {
  if (!levelSchemas) return null;
  const match = Object.entries(levelSchemas).find(([, entry]) => entry?.name === appliedPluginName);
  return match?.[0] ?? null;
}

// Raw course-level `_extensions` (actual stored values, no schema defaults
// merged in) — the ultimate ancestor when computing whether a Topic/Section/
// Content Group/Component extension setting is Inherited from or Overridden
// vs. its nearest configured parent.
export async function getCourseExtensions(courseId: string): Promise<Record<string, unknown>> {
  const course = await apiClient.get<{ _extensions?: Record<string, unknown> }>(`/api/content/course/${courseId}`);
  return course._extensions ?? {};
}

// Per-component-type extension schema (GET /api/content/schema, keyed by the
// componenttype's `.component` name, e.g. "mcq"/"text"). Unlike the generic
// `component` level from getExtensionSchemasByLevel, this merge goes through
// contentmanager.js's `isComponentTypeSchema` branch, which additionally runs
// questionComponentHelper.filterQuestionOnlyExtensionProperties — so
// question-only extension attrs (e.g. `_questionStateGraphic`) are stripped
// out for every component type except actual question components (mcq,
// gmcq, ...). Use this (not the generic level) to list "available extensions"
// for a specific selected component instance.
let componentExtensionSchemaIndex: Record<string, Record<string, ExtensionFieldSchema>> | null = null;

export async function getComponentExtensionSchema(
  componentKey: string
): Promise<Record<string, ExtensionFieldSchema>> {
  const key = (componentKey || "").trim().toLowerCase();
  if (!key) return {};

  if (!componentExtensionSchemaIndex) {
    await loadMergedSchema();
    componentExtensionSchemaIndex = {};
    Object.entries(mergedSchemaCache ?? {}).forEach(([schemaKey, schema]) => {
      const extensionsProperties = (
        schema as { _extensions?: { properties?: Record<string, ExtensionFieldSchema> } }
      )?._extensions?.properties;
      if (extensionsProperties) {
        componentExtensionSchemaIndex![schemaKey.toLowerCase()] = extensionsProperties;
      }
    });
  }

  return componentExtensionSchemaIndex[key] ?? {};
}

// Walk a schema `properties` object, producing each property's default value.
// Ported from adapt-preview-edit/js/contentEditView.js (buildSchemaDefaults).
export function buildSchemaDefaults(
  schemaProperties: Record<string, unknown> | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!schemaProperties || typeof schemaProperties !== "object") return out;

  for (const key of Object.keys(schemaProperties)) {
    const prop = schemaProperties[key] as {
      type?: string;
      default?: unknown;
      properties?: Record<string, unknown>;
    };
    if (!prop || typeof prop !== "object") continue;

    if (prop.type === "object" && prop.properties) {
      let base: Record<string, unknown> = {};
      if (prop.default && typeof prop.default === "object") {
        try {
          base = JSON.parse(JSON.stringify(prop.default));
        } catch {
          base = {};
        }
      }
      const nested = buildSchemaDefaults(prop.properties);
      const merged = { ...nested, ...base }; // schema-declared default wins
      if (Object.keys(merged).length) out[key] = merged;
      continue;
    }

    if (prop.default !== undefined) {
      try {
        out[key] = JSON.parse(JSON.stringify(prop.default));
      } catch {
        out[key] = prop.default;
      }
      continue;
    }

    if (prop.type === "array") out[key] = [];
  }
  return out;
}

// ── Accessibility globals defaults (schema-seeded) ──────────────────────────
// A freshly created course has no `_globals` persisted yet; the legacy settings
// form still shows every field because it applies the course schema defaults.
// Mirror that here: seed from `/api/content/schema` (course._globals, which the
// server builds with core + per-plugin globals merged in) and overlay the stored
// values, so all Global/Extensions/Components strings are visible and editable —
// and get persisted on the next save.
function deepMergeGlobals(base: GlobalsObject, override: GlobalsObject): GlobalsObject {
  const out: GlobalsObject = { ...base };
  for (const [k, v] of Object.entries(override)) {
    const b = out[k];
    if (v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)) {
      out[k] = deepMergeGlobals(b as GlobalsObject, v as GlobalsObject);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function getGlobalsDefaults(): Promise<GlobalsObject> {
  try {
    await loadMergedSchema();
    // The filtered course schema exposes `_globals` directly; guard the alternate
    // `.properties._globals` shape too, in case the server response changes.
    const courseSchema = (mergedSchemaCache as Record<string, unknown> | null)?.course as
      | {
          _globals?: { properties?: Record<string, unknown> };
          properties?: { _globals?: { properties?: Record<string, unknown> } };
        }
      | undefined;
    const globalsNode = courseSchema?._globals ?? courseSchema?.properties?._globals;
    return buildSchemaDefaults(globalsNode?.properties) as GlobalsObject;
  } catch (err) {
    console.warn("Failed to fetch globals schema defaults", err);
    return {};
  }
}

// Course `_globals` prepared for editing: schema defaults as the base, the stored
// course values overlaid on top (stored wins). This is what the Accessibility
// panel loads so a never-saved course still shows the full field set.
export async function getCourseGlobalsMerged(courseId: string): Promise<GlobalsObject> {
  const [stored, defaults] = await Promise.all([getCourseGlobals(courseId), getGlobalsDefaults()]);
  return deepMergeGlobals(defaults, stored);
}

// ── Course schema defaults (for runtime-critical fields) ────────────────────
// The Adapt runtime templates and views read a handful of top-level course
// fields directly — `_buttons`, `_globals`, `_navigation`, `_start`, `_tooltips`,
// `themeVariables._components` — and crash with `Cannot read properties of
// undefined` when any of them is missing. Courses created via the minimal
// `POST /api/courses` flow (new UI) don't get those seeded. This helper
// deep-merges schema defaults into the persisted course document, filling only
// missing branches (existing values ALWAYS win) and PATCHes the doc back so
// preview + publish + Adapt runtime never see an undefined critical field.
async function computeCourseSchemaDefaults(): Promise<Record<string, unknown>> {
  await loadMergedSchema();
  const courseSchema = (mergedSchemaCache as Record<string, unknown> | null)?.course as
    | Record<string, unknown>
    | undefined;
  if (!courseSchema || typeof courseSchema !== "object") return {};
  // /api/content/schema returns each schema already unwrapped to `properties`,
  // so `courseSchema` is directly the map of top-level fields (see contentmanager.js
  // `filteredSchemas[key] = _.omit(_.pick(schema, 'properties').properties, blackList)`).
  return buildSchemaDefaults(courseSchema);
}

function isDeepEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

/**
 * Seed any missing top-level course-schema defaults onto the persisted course
 * document. Existing authored values are ALWAYS preserved (deep-merged wins);
 * only branches that are absent or empty get filled from the schema. Idempotent
 * — a second call with the same doc is a no-op.
 */
export async function seedMissingCourseDefaults(courseId: string): Promise<void> {
  try {
    const [defaults, course] = await Promise.all([
      computeCourseSchemaDefaults(),
      apiClient.get<Record<string, unknown>>(`/api/content/course/${courseId}`),
    ]);

    const patch: Record<string, unknown> = {};

    for (const [k, defaultVal] of Object.entries(defaults || {})) {
      const existing = course[k];
      if (isDeepEmpty(existing)) {
        patch[k] = defaultVal;
        continue;
      }
      if (
        defaultVal &&
        typeof defaultVal === "object" &&
        !Array.isArray(defaultVal) &&
        typeof existing === "object" &&
        existing &&
        !Array.isArray(existing)
      ) {
        // Deep-merge to backfill any missing sub-keys (existing sub-value wins).
        const merged = deepMergeGlobals(defaultVal as GlobalsObject, existing as GlobalsObject);
        if (JSON.stringify(merged) !== JSON.stringify(existing)) {
          patch[k] = merged;
        }
      }
    }

    // `themeVariables` is NOT part of the course JSON schema — the theme plugin
    // stores per-theme customizations under this key, and the schema for it
    // comes from the applied theme's `properties.variables`. Runtime theme code
    // (e.g. adapt-laerdal-life-v2 `themeComponentView.js` line ~33) dereferences
    // `Adapt.course.get('themeVariables')._components?._canShowFinalMarking`.
    // The inner `?.` protects `_components` but NOT the outer object, so when
    // `themeVariables` is undefined the framework crashes with
    //   TypeError: Cannot read properties of undefined (reading '_components')
    // Guarantee at least an empty object so `undefined._components → {}._components`.
    if (course.themeVariables === undefined || course.themeVariables === null) {
      patch.themeVariables = {};
    }

    if (Object.keys(patch).length) {
      await apiClient.put(`/api/content/course/${courseId}`, patch);
    }
  } catch (err) {
    console.warn("Failed to seed missing course schema defaults", err);
  }
}

interface CreateContentResult { _id: string }

// _sortOrder is 1-based and appended to the end of the sibling list.
async function createContentNode(
  type: string,
  body: Record<string, unknown>
): Promise<string> {
  const res = await apiClient.post<CreateContentResult>(`/api/content/${type}`, body);
  return res._id;
}

// Module / Sub-Module = menu contentobject. `parentId` is the course (top-level
// module) or another menu (sub-module).
export function createModule(
  courseId: string,
  parentId: string,
  title: string,
  sortOrder: number
): Promise<string> {
  return createContentNode("contentobject", {
    _courseId: courseId,
    _parentId: parentId,
    _type: "menu",
    title,
    displayTitle: title,
    _sortOrder: sortOrder,
  });
}

// Topic = page contentobject; parent is the course (top-level) or a module.
export function createTopic(
  courseId: string,
  parentId: string,
  title: string,
  sortOrder: number
): Promise<string> {
  return createContentNode("contentobject", {
    _courseId: courseId,
    _parentId: parentId,
    _type: "page",
    title,
    displayTitle: title,
    subtitle: "",
    _subtitle: "",
    body: "",
    description: "",
    instruction: "",
    linkText: "View",
    duration: "",
    _lockType: "",
    _lockedBy: [],
    _classes: "",
    _htmlClasses: "",
    requirecompletionof: "-1",
    _isOptional: false,
    _isAvailable: true,
    _isHidden: false,
    _isVisible: true,
    _onScreen: {
      _isEnabled: false,
      _classes: "",
      _percentInviewVertical: 50,
    },
    _ariaLevel: "",
    _extensions: {},
    _graphic: {
      src: "",
      alt: "",
    },
    themeSettings: {},
    menuSettings: {},
    _sortOrder: sortOrder,
  });
}

export function createArticle(
  courseId: string,
  parentId: string,
  title: string,
  sortOrder: number
): Promise<string> {
  return createContentNode("article", {
    _courseId: courseId,
    _parentId: parentId,
    title,
    displayTitle: title,
    body: "",
    description: "",
    instruction: "",
    _sortOrder: sortOrder,
  });
}

export function createBlock(
  courseId: string,
  parentId: string,
  title: string,
  sortOrder: number
): Promise<string> {
  return createContentNode("block", {
    _courseId: courseId,
    _parentId: parentId,
    title,
    displayTitle: title,
    body: "",
    description: "",
    instruction: "",
    _sortOrder: sortOrder,
  });
}

// The engine's own course model.schema declares `_buttons` as `type: "object"`
// but its own `"default"` is the STRING "" (a copy/paste artifact, confirmed by
// reading plugins/content/course/model.schema directly — not something we can
// fix from here without touching backend schema files). Any course created
// through the generic course-creation route without an explicit `_buttons`
// therefore gets that literal empty string written into the DB. Question-type
// components (mcq, sentenceOrdering, ...) read course-level `_buttons` at
// runtime for their button text/ARIA label defaults — `"".anything` is
// `undefined`, so the very first read (e.g. `_submit.buttonText`) throws,
// which is exactly the "Cannot read properties of undefined" crash. Only
// components that don't touch question-state button defaults (text, media,
// ...) are unaffected, which is why it looks component-specific.
const DEFAULT_COURSE_BUTTONS = {
  _submit: { buttonText: "Submit", ariaLabel: "Submit" },
  _reset: { buttonText: "Reset", ariaLabel: "Reset" },
  _showCorrectAnswer: { buttonText: "Show correct answer", ariaLabel: "Show correct answer" },
  _hideCorrectAnswer: { buttonText: "Hide correct answer", ariaLabel: "Hide correct answer" },
  _showFeedback: { buttonText: "Show feedback", ariaLabel: "Show feedback" },
  remainingAttemptsText: "remaining attempts",
  remainingAttemptText: "final attempt",
  disabledAriaLabel: "This button is disabled at the moment",
};

// Self-heals a course whose `_buttons` is the broken "" default (see above) —
// safe to call repeatedly; it's a no-op once `_buttons` is a real object.
async function ensureCourseButtonDefaults(courseId: string): Promise<void> {
  try {
    const course = await apiClient.get<{ _buttons?: unknown }>(`/api/content/course/${courseId}`);
    const buttons = course?._buttons;
    if (buttons && typeof buttons === "object" && !Array.isArray(buttons)) return;
    await apiClient.put(`/api/content/course/${courseId}`, { _buttons: DEFAULT_COURSE_BUTTONS });
  } catch {
    /* non-fatal — worst case the pre-existing crash still happens */
  }
}

// Create a component of the given type inside a content group (block), applying
// schema defaults + a defensive PUT (mirrors adapt-preview-edit contentEditView).
export async function createComponent(
  courseId: string,
  blockId: string,
  componentType: ComponentTypeOption,
  sortOrder: number,
  layout: "full" | "left" | "right" = "full"
): Promise<string> {
  // Must complete BEFORE the component exists, otherwise the new component's
  // model can initialise (and throw — see ensureCourseButtonDefaults above)
  // against the still-broken course document.
  await ensureCourseButtonDefaults(courseId);

  const merged = await fetchMergedComponentSchema(componentType.component);
  const schemaSource =
    (merged && merged.properties) || componentType.properties || {};
  const schemaDefaults = buildSchemaDefaults(
    schemaSource as Record<string, unknown>
  );
  const defaultProperties =
    schemaDefaults.properties &&
    typeof schemaDefaults.properties === "object" &&
    !Array.isArray(schemaDefaults.properties)
      ? (schemaDefaults.properties as Record<string, unknown>)
      : {};

  const mergedProperties: Record<string, unknown> = {
    ...defaultProperties,
  };

  if (!Object.prototype.hasOwnProperty.call(mergedProperties, "subtitle")) {
    mergedProperties.subtitle = "";
  }

  if (!Object.prototype.hasOwnProperty.call(mergedProperties, "instruction")) {
    mergedProperties.instruction = "";
  }

  const body: Record<string, unknown> = {
    ...schemaDefaults,
    _courseId: courseId,
    _parentId: blockId,
    _type: "component",
    _component: componentType.component,
    _componentType: componentType._id,
    _componentTypeDisplayName:
      componentType.component === LAERDAL_MEDIA_COMPONENT
        ? "Laerdal Media"
        : componentType.displayName,
    _layout: layout,
    title:
      componentType.component === LAERDAL_MEDIA_COMPONENT
        ? "Laerdal Media"
        : componentType.displayName,
    displayTitle:
      componentType.component === LAERDAL_MEDIA_COMPONENT
        ? "Laerdal Media"
        : componentType.displayName,
    properties: mergedProperties,
    _sortOrder: sortOrder,
  };
  // Only send version when known; otherwise let the server's default apply.
  if (componentType.version) body.version = componentType.version;

  const id = await createContentNode("component", body);

  // Defensive: some POST handlers strip componenttype-specific fields on create;
  // re-apply the schema defaults so nested sub-trees (e.g. _buttons) persist.
  if (Object.keys(schemaDefaults).length) {
    try {
      await apiClient.put(`/api/content/component/${id}`, {
        ...schemaDefaults,
        _layout: layout,
      });
    } catch {
      /* non-fatal */
    }
  }
  return id;
}

// Resolve the "text" component type (for default seeding). Cached.
let textComponentPromise: Promise<ComponentTypeOption | null> | null = null;
function getTextComponentType(): Promise<ComponentTypeOption | null> {
  if (!textComponentPromise) {
    textComponentPromise = getAvailableComponents()
      .then(
        (list) =>
          list.find((c) => c.component.toLowerCase() === "text") ?? null
      )
      .catch(() => null);
  }
  return textComponentPromise;
}

// Seed a Module → Topic → Section → Content Group → text Component under `parentId`
// (the course, or a parent module). Returns the new module and topic ids.
export async function seedDefaultModule(
  courseId: string,
  parentId: string,
  moduleTitle = "New Module",
  sortOrder = 1
): Promise<{ moduleId: string; topicId: string }> {
  const moduleId = await createModule(courseId, parentId, moduleTitle, sortOrder);
  const topicId = await seedDefaultTopic(courseId, moduleId, NEW_TOPIC_TITLE, 1);
  return { moduleId, topicId };
}

// Seed a Topic → Section → Content Group → text Component under `parentId`
// (the course, or a module). Returns the new topic id.
export async function seedDefaultTopic(
  courseId: string,
  parentId: string,
  topicTitle = NEW_TOPIC_TITLE,
  sortOrder = 1
): Promise<string> {
  const topicId = await createTopic(courseId, parentId, topicTitle, sortOrder);
  const articleId = await createArticle(courseId, topicId, NEW_SECTION_TITLE, 1);
  const blockId = await createBlock(courseId, articleId, NEW_CONTENT_GROUP_TITLE, 1);
  const text = await getTextComponentType();
  // A single component should start as full-width.
  if (text) await createComponent(courseId, blockId, text, 1, "full");
  return topicId;
}

export async function seedDefaultSection(
  courseId: string,
  parentId: string,
  sectionTitle = NEW_SECTION_TITLE,
  sortOrder = 1
): Promise<string> {
  const articleId = await createArticle(courseId, parentId, sectionTitle, sortOrder);
  const blockId = await createBlock(courseId, articleId, NEW_CONTENT_GROUP_TITLE, 1);
  const text = await getTextComponentType();
  if (text) await createComponent(courseId, blockId, text, 1, "full");
  return articleId;
}

export async function seedDefaultContentGroup(
  courseId: string,
  parentId: string,
  groupTitle = NEW_CONTENT_GROUP_TITLE,
  sortOrder = 1
): Promise<string> {
  const blockId = await createBlock(courseId, parentId, groupTitle, sortOrder);
  const text = await getTextComponentType();
  if (text) await createComponent(courseId, blockId, text, 1, "full");
  return blockId;
}

// Change a component's column layout (left | right | full).
export function updateComponentLayout(
  id: string,
  layout: "full" | "left" | "right"
): Promise<unknown> {
  return apiClient.put(`/api/content/component/${id}`, { _layout: layout });
}

// Old-tool parity (editorView.js addToClipboard/pasteFromClipboard): a real
// server-side clipboard copy+paste, not a client-side clone — this is what
// actually deep-copies a node's descendants (Section > Blocks > Components,
// etc).
export async function copyStructureNodeToClipboard(
  level: StructureLevel,
  objectId: string,
  courseId: string
): Promise<string> {
  const referenceType = LEVEL_TO_CONTENT_TYPE[level];
  const copyResult = await apiClient.post<{ success: boolean; message?: string; clipboardId?: string }>(
    "/api/content/clipboard/copy",
    { objectId, courseId, referenceType }
  );
  if (!copyResult?.success || !copyResult.clipboardId) {
    throw new Error(copyResult?.message || "Failed to copy content");
  }
  return copyResult.clipboardId;
}

export async function pasteStructureNodeFromClipboard(
  clipboardId: string,
  courseId: string,
  parentId: string,
  sortOrder: number,
  layout?: "full" | "left" | "right"
): Promise<string> {
  const pasteResult = await apiClient.post<{ message?: string; _id?: string }>(
    "/api/content/clipboard/paste",
    { id: clipboardId, parentId, layout, sortOrder, courseId }
  );
  if (!pasteResult?._id) {
    throw new Error(pasteResult?.message || "Failed to paste copied content");
  }
  return pasteResult._id;
}

// Pastes immediately back into the SAME parent right after the original
// (sortOrder + 1) — a single-click "Copy" action (used for Topic), rather
// than old tool's separate copy-then-click-a-paste-zone flow.
export async function copyStructureNodeViaClipboard(
  level: StructureLevel,
  objectId: string,
  courseId: string,
  parentId: string,
  sortOrder: number,
  layout?: "full" | "left" | "right"
): Promise<string> {
  const clipboardId = await copyStructureNodeToClipboard(level, objectId, courseId);
  return pasteStructureNodeFromClipboard(clipboardId, courseId, parentId, sortOrder, layout);
}

// Fresh-course default: one top-level topic with a starter text component.
export function seedDefaultStructure(courseId: string): Promise<string> {
  return seedDefaultTopic(courseId, courseId, NEW_TOPIC_TITLE, 1);
}

// title == displayTitle (the two are kept in sync — see developer notes).
export function renameStructureNode(
  level: StructureLevel,
  id: string,
  title: string
): Promise<unknown> {
  return apiClient.put(`/api/content/${LEVEL_TO_CONTENT_TYPE[level]}/${id}`, {
    title,
    displayTitle: title,
  });
}

export function updateStructureNode(
  level: StructureLevel,
  id: string,
  patch: Record<string, unknown>,
  options?: { syncTitleDisplayTitle?: boolean }
): Promise<unknown> {
  const shouldSync = options?.syncTitleDisplayTitle !== false;
  const body =
    shouldSync && typeof patch.title === "string" && patch.displayTitle === undefined
      ? { ...patch, displayTitle: patch.title }
      : patch;
  return apiClient.put(`/api/content/${LEVEL_TO_CONTENT_TYPE[level]}/${id}`, body);
}

export function deleteStructureNode(level: StructureLevel, id: string): Promise<unknown> {
  return apiClient.delete(`/api/content/${LEVEL_TO_CONTENT_TYPE[level]}/${id}`);
}

// Re-parent a node (drag-and-drop across the hierarchy): set its _parentId and
// _sortOrder. The engine's generic PUT accepts a partial update.
export function moveContentNode(
  level: StructureLevel,
  id: string,
  newParentId: string,
  sortOrder: number
): Promise<unknown> {
  return apiClient.put(`/api/content/${LEVEL_TO_CONTENT_TYPE[level]}/${id}`, {
    _parentId: newParentId,
    _sortOrder: sortOrder,
  });
}

// Persist a new sibling order by re-numbering _sortOrder (1-based) for each id.
export async function reorderStructureNodes(
  level: StructureLevel,
  orderedIds: string[]
): Promise<void> {
  const type = LEVEL_TO_CONTENT_TYPE[level];
  await Promise.all(
    orderedIds.map((id, i) =>
      apiClient.put(`/api/content/${type}/${id}`, { _sortOrder: i + 1 })
    )
  );
}

function fmtDate(v?: string): string {
  if (!v) return "";
  const d = new Date(v);
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB"); // dd/mm/yyyy
}

// ── CDN Deployment ────────────────────────────────────────────────────────────
// Adapt Studio's "CDN Deployment" panel: enable/edit the course's adapt-cdn-config
// extension settings, plus build-trigger / previous-links / restore / expiry
// actions against the existing plugins/output/cdn REST API.

const CDN_CONFIG_EXTENSION_NAME = "adapt-cdn-config";

// Matches the adapt-cdn-config extension's properties.schema Select options
// (pluginLocations.config._cdnConfig._courseDeployment.cdnid) — these are real
// storage-container ids the `cdndeploy` CLI understands, not placeholders.
export const CDN_STORAGE_CONTAINERS = ["cdn-esim-dev", "cdn-esim-prod", "cdn-esim-cn-dev"] as const;

// Schema defaults (adapt-cdn-config/properties.schema) used when the extension
// hasn't been configured on this course yet.
export const DEFAULT_CDN_DEPLOYMENT_SETTINGS: CdnDeploymentSettings = {
  isEnabled: false,
  cdnid: CDN_STORAGE_CONTAINERS[0],
  groupid: "default-project",
  courseid: "default-course",
  version: "0.0.1",
  buildTriggerComment: "Build Triggered",
};

export interface CdnDeploymentSettings {
  isEnabled: boolean;
  cdnid: string;
  groupid: string;
  courseid: string;
  version: string;
  buildTriggerComment: string;
}

export async function getCdnDeploymentSettings(courseId: string): Promise<CdnDeploymentSettings> {
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const cdnConfig = obj(obj(config._extensions)._cdnConfig);
  const deployment = obj(cdnConfig._courseDeployment);
  const isEnabled =
    isExtensionInstalledByName(config, CDN_CONFIG_EXTENSION_NAME) && bool(cdnConfig._isEnabled, false);

  return {
    isEnabled,
    cdnid: str(deployment.cdnid, DEFAULT_CDN_DEPLOYMENT_SETTINGS.cdnid),
    groupid: str(deployment.groupid, DEFAULT_CDN_DEPLOYMENT_SETTINGS.groupid),
    courseid: str(deployment.courseid, DEFAULT_CDN_DEPLOYMENT_SETTINGS.courseid),
    version: str(deployment.version, DEFAULT_CDN_DEPLOYMENT_SETTINGS.version),
    buildTriggerComment: str(deployment.buildTriggerComment, DEFAULT_CDN_DEPLOYMENT_SETTINGS.buildTriggerComment),
  };
}

// Reconciles extension install state with `settings.isEnabled`, then writes the
// course-deployment fields — mirrors setCompletionNotifierEnabledInConfig's
// single-extension, config-location-only enable/disable + patch pattern.
export async function saveCdnDeploymentSettings(courseId: string, settings: CdnDeploymentSettings): Promise<unknown> {
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const installed = isExtensionInstalledByName(config, CDN_CONFIG_EXTENSION_NAME);

  if (settings.isEnabled && !installed) {
    const ids = await resolveExtensionTypeIdsByNames([CDN_CONFIG_EXTENSION_NAME]);
    if (ids.length) await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
  } else if (!settings.isEnabled && installed) {
    const ids = await resolveExtensionTypeIdsByNames([CDN_CONFIG_EXTENSION_NAME]);
    if (ids.length) await apiClient.post(`/api/extension/disable/${courseId}`, { extensions: ids });
  }

  // Re-read after (dis/en)abling: enabling seeds the extension's schema-default
  // _cdnConfig block, which we then need to merge our field values onto.
  const freshConfig = settings.isEnabled === installed
    ? config
    : await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const existingCdnConfig = obj(obj(freshConfig._extensions)._cdnConfig);

  return apiClient.patch(`/api/content/config/${freshConfig._id}`, {
    _id: freshConfig._id,
    _courseId: courseId,
    _extensions: {
      ...obj(freshConfig._extensions),
      _cdnConfig: {
        ...existingCdnConfig,
        _isEnabled: settings.isEnabled,
        _courseDeployment: {
          ...obj(existingCdnConfig._courseDeployment),
          cdnid: settings.cdnid,
          groupid: settings.groupid,
          courseid: settings.courseid,
          version: settings.version,
          buildTriggerComment: settings.buildTriggerComment,
        },
      },
    },
  });
}

export async function getCdnVersion(): Promise<string> {
  const result = await apiClient.get<{ data?: string }>("/api/cdn/version");
  return result?.data ?? "";
}

// Shape returned by `cdndeploy ls` (adapt-cdn-deploy-cli's util/azcopy.js `list()`),
// passed straight through by plugins/output/cdn/routes/getlinks.js.
export interface CdnLinkEntry {
  entry: string; // raw version folder name, or "latest"
  link: string;
  timestamp?: string;
  timestampPretty?: string;
  version?: string;
  sourceInstance?: string;
  [key: string]: unknown;
}

export async function getCdnPreviousLinks(groupid: string, courseid: string, cdnid: string): Promise<CdnLinkEntry[]> {
  const result = await apiClient.get<{ data?: CdnLinkEntry[] }>(
    `/api/cdn/getlinks/${encodeURIComponent(groupid)}/${encodeURIComponent(courseid)}/${encodeURIComponent(cdnid)}`,
  );
  return Array.isArray(result?.data) ? result.data : [];
}

export interface CdnLinkStatus {
  url: string;
  statusCode: number;
}

export async function checkCdnLinkStatuses(urls: string[]): Promise<CdnLinkStatus[]> {
  const result = await apiClient.post<{ success?: boolean; data?: CdnLinkStatus[] }>(
    "/api/cdn/checklinkstatuses",
    { urls },
  );
  return result?.success && Array.isArray(result.data) ? result.data : [];
}

export async function restoreCdnLink(
  groupid: string,
  courseid: string,
  cdnid: string,
  versionfolder: string,
): Promise<boolean> {
  // Backend `handleCDNRestoreLink` shells out to `cdndeploy mv` and returns
  // whatever JSON.parse'd stdout produces — historically an array of link
  // rows, but on some CLI versions/paths it's an object or a status string,
  // and it isn't always wrapped in a `{ success }` envelope. The caller only
  // needs to know whether the request succeeded (HTTP 2xx); apiClient.request
  // already throws on non-2xx, so reaching this line at all IS the success
  // signal — don't gate on a `success` field that may not be present.
  await apiClient.get(
    `/api/cdn/restoreLink/${encodeURIComponent(groupid)}/${encodeURIComponent(courseid)}/${encodeURIComponent(cdnid)}/${encodeURIComponent(versionfolder)}`,
  );
  return true;
}

export async function setCdnLinkExpiry(
  groupid: string,
  courseid: string,
  cdnid: string,
  versionfolder: string,
  expiredate: string,
): Promise<boolean> {
  // Backend `handleCDNSaveLinks` inserts the row and now returns the
  // refreshed rows for the key, but the caller only needs a success signal —
  // the page reloads the previous-links table separately, which is the
  // source of truth for what's displayed. See restoreCdnLink comment for
  // why we don't gate on a `success` field in the payload.
  await apiClient.get(
    `/api/cdn/setExpiry/${encodeURIComponent(groupid)}/${encodeURIComponent(courseid)}/${encodeURIComponent(cdnid)}/${encodeURIComponent(versionfolder)}/${encodeURIComponent(expiredate)}`,
  );
  return true;
}

// ── Preflight Validation & Publish ────────────────────────────────────────────
// Adapt Studio's "Publish ▾" workflow: a Preflight Validator settings page
// (Course Evaluation + Accessibility Checker / SCORM-HyperBridge Validation)
// and a Publish Course action. Both reuse existing engine plugins rather than
// introducing new backend surface area:
//   • Course Evaluation results come from the existing plugins/output/preflight
//     plugin's report endpoint.
//   • Publish Course reuses the existing legacy `/download/:tenant/:course`
//     route, which already runs the full build+zip pipeline
//     (plugin.publish(..., Constants.Modes.Publish, ...)).
//   • Accessibility/SCORM validation reuses the existing CDN deploy pipeline +
//     the adapt-validator-enabler framework extension's query-param contract
//     (isAccessibilityChecker / isSuspendReport) — there is no machine-readable
//     result channel for these two checks anywhere in the platform today, so
//     results surface the same way they always have: in the deployed course's
//     own "Course Complete" screen, opened in a new tab.

export interface PreflightCheckIssue {
  id: string;
  title: string;
  errorDescription?: string;
}

export interface PreflightAssessmentArticle {
  assessmentId: string;
  articleId: string;
  articleTitle?: string;
  isAsciiValid: boolean;
  isWhiteSpaceValid: boolean;
  isDuplicateId: boolean;
  isBlankId: boolean;
}

export interface PreflightAssessmentComponentBand {
  review: { _reviewPageId?: string; _isValid: boolean };
  retry: { _retryPageId?: string; _isValid: boolean };
}

export interface PreflightAssessmentComponent {
  componentTitle?: string;
  componentId: string;
  bandsInfo: PreflightAssessmentComponentBand[];
  hasErrors: boolean;
}

export interface PreflightReport {
  assessmentArticles: PreflightAssessmentArticle[];
  asciiErrors: PreflightAssessmentArticle[];
  whiteSpaceErrors: PreflightAssessmentArticle[];
  duplicateErrors: PreflightAssessmentArticle[];
  blankErrors: PreflightAssessmentArticle[];
  extensionConflicts: PreflightCheckIssue[];
  extensionDependencies: PreflightCheckIssue[];
  completionCriteriaErrors: PreflightCheckIssue[];
  assessmentComponents: PreflightAssessmentComponent[];
  hasCourseErrors: number;
}

// GET /api/preflight/report/:courseid → { success, data } (utils/sendResponse.js envelope).
export async function getPreflightReport(courseId: string): Promise<PreflightReport> {
  const result = await apiClient.get<{ success: boolean; data?: PreflightReport; error?: string; message?: string }>(
    `/api/preflight/report/${courseId}`,
  );
  // The engine can respond 200 with { success: false, error/message } (utils/sendResponse.js)
  // rather than a non-2xx status, so apiClient's own throw-on-non-2xx doesn't catch this case —
  // callers must not be handed `undefined` as if it were a valid report.
  if (!result.success || !result.data) {
    throw new Error(result.error || result.message || "Couldn't generate the preflight report.");
  }
  return result.data;
}

const VALIDATOR_ENABLER_EXTENSION_NAME = "adapt-validator-enabler";
const SPOOR_EXTENSION_NAME = "adapt-contrib-spoor";
const HYPER_BRIDGE_EXTENSION_NAME = "adapt-hyper-bridge";

export interface AccessibilityScormPrerequisites {
  validatorEnablerInstalled: boolean;
  trackingExtensionInstalled: boolean; // SPOOR or HyperBridge
  cdnConfigEnabled: boolean;
}

// Mirrors the "Prerequisites: Dependent Extensions for Validation" banner on
// the Preflight Validator page — checked before running Accessibility/SCORM
// validation, since that flow needs a CDN-deployed build with tracking enabled.
export async function getAccessibilityScormPrerequisites(courseId: string): Promise<AccessibilityScormPrerequisites> {
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  const cdnConfig = obj(obj(config._extensions)._cdnConfig);
  return {
    validatorEnablerInstalled: isExtensionInstalledByName(config, VALIDATOR_ENABLER_EXTENSION_NAME),
    trackingExtensionInstalled:
      isExtensionInstalledByName(config, SPOOR_EXTENSION_NAME) ||
      isExtensionInstalledByName(config, HYPER_BRIDGE_EXTENSION_NAME),
    cdnConfigEnabled: isExtensionInstalledByName(config, CDN_CONFIG_EXTENSION_NAME) && bool(cdnConfig._isEnabled, false),
  };
}

export interface PublishCourseResult {
  success: boolean;
  zipName?: string;
  downloadUrl?: string;
  message?: string;
}

// GET /download/:tenant/:course (routes/download/index.js) — NOT under /api/,
// a pre-existing top-level route that runs the full build+zip pipeline
// (plugin.publish(course, Constants.Modes.Publish, ...)) and returns
// { success, filename, zipName }. The actual file is served separately by
// GET /download/:tenant/:course/:title/download.zip, where `:title` is only
// used for the downloaded file's display name.
export async function publishCoursePackage(tenantId: string, courseId: string): Promise<PublishCourseResult> {
  const result = await apiClient.get<{ success: boolean; zipName?: string; message?: string }>(
    `/download/${tenantId}/${courseId}`,
  );
  if (!result.success || !result.zipName) {
    return { success: false, message: result.message || "Publish failed." };
  }
  return {
    success: true,
    zipName: result.zipName,
    downloadUrl: `/download/${tenantId}/${courseId}/${encodeURIComponent(result.zipName)}/download.zip`,
  };
}

// Auto-installs the Laerdal Validator Enabler extension when the user turns on
// Accessibility Checker in the Course Evaluation accordion, so they never have
// to go find and enable it manually elsewhere in Course Settings. No-ops (and
// returns true) if it's already installed. Mirrors the enable-dance already
// used by saveCdnDeploymentSettings/Navigation Settings for other extensions.
export async function ensureValidatorEnablerEnabled(courseId: string): Promise<boolean> {
  const config = await apiClient.get<EngineConfigDetails & AnyRecord>(`/api/content/config/${courseId}`);
  if (isExtensionInstalledByName(config, VALIDATOR_ENABLER_EXTENSION_NAME)) return true;

  const ids = await resolveExtensionTypeIdsByNames([VALIDATOR_ENABLER_EXTENSION_NAME]);
  if (!ids.length) return false;
  await apiClient.post(`/api/extension/enable/${courseId}`, { extensions: ids });
  return true;
}

// ── Users & roles ─────────────────────────────────────────────────────────────
export type RoleName = "Super Admin" | "Authenticated User" | "Course Creator";
const KNOWN_ROLES: RoleName[] = ["Super Admin", "Authenticated User", "Course Creator"];
const coerceRole = (n?: string): RoleName =>
  (KNOWN_ROLES as string[]).includes(n ?? "") ? (n as RoleName) : "Authenticated User";

export interface AdaptRole { _id: string; name: string }

export interface DashboardUser {
  id: number;
  backendId: string;
  email: string;
  tenant: string;
  role: RoleName;
  roleIds: string[];
  failedLogins: number;
  lastAccess: string;
  isDeleted: boolean;
}

interface EngineUser {
  _id: string;
  email?: string;
  roles?: Array<{ _id: string; name: string }>;
  _tenantId?: { name?: string } | string | null;
  failedLoginCount?: number;
  lastAccess?: string;
  _isDeleted?: boolean;
}

export async function getRoles(): Promise<AdaptRole[]> {
  const roles = await apiClient.get<AdaptRole[]>("/api/role");
  return Array.isArray(roles) ? roles : [];
}

export async function getUsers(): Promise<DashboardUser[]> {
  const docs = await apiClient.get<EngineUser[]>("/api/user");
  return (Array.isArray(docs) ? docs : []).map((u, i) => {
    const roles = Array.isArray(u.roles) ? u.roles : [];
    const tenant = u._tenantId && typeof u._tenantId === "object" ? u._tenantId.name ?? "" : "";
    return {
      id: i + 1,
      backendId: u._id,
      email: u.email ?? "",
      tenant: tenant || "master",
      role: coerceRole(roles[0]?.name),
      roleIds: roles.map((r) => r._id),
      failedLogins: u.failedLoginCount ?? 0,
      lastAccess: fmtDate(u.lastAccess),
      isDeleted: !!u._isDeleted,
    };
  });
}

export function disableUser(userBackendId: string): Promise<unknown> {
  return apiClient.put(`/api/user/${userBackendId}`, { _isDeleted: true });
}

export function restoreUser(userBackendId: string): Promise<unknown> {
  return apiClient.put(`/api/user/${userBackendId}`, { _isDeleted: false });
}

// Change a user's role: unassign existing roles, then assign the chosen one.
export async function setUserRole(
  userBackendId: string,
  currentRoleIds: string[],
  newRole: RoleName
): Promise<void> {
  const roles = await getRoles();
  const target = roles.find((r) => r.name === newRole);
  if (!target) throw new Error(`Role not found: ${newRole}`);
  for (const rid of currentRoleIds) {
    if (rid !== target._id) await apiClient.post(`/api/role/${rid}/unassign/${userBackendId}`);
  }
  await apiClient.post(`/api/role/${target._id}/assign/${userBackendId}`);
}

export function deleteUser(userBackendId: string): Promise<unknown> {
  return apiClient.delete(`/api/user/${userBackendId}`);
}

// ── Templates ─────────────────────────────────────────────────────────────────
export type TemplateType = "Topic" | "Section" | "Content Group" | "Component";
// The engine stores the template's content kind in `referenceType`
// (contentobject/article/block/component). A "contentobject" template is a Topic.
const coerceTemplateType = (v?: string): TemplateType => {
  switch ((v ?? "").toLowerCase()) {
    case "contentobject":
    case "page":
      return "Topic";
    case "article":
      return "Section";
    case "block":
      return "Content Group";
    case "component":
      return "Component";
    default:
      return "Topic";
  }
};

export interface DashboardTemplate {
  id: number;
  backendId: string;
  name: string;
  type: TemplateType;
  description: string;
  timestamp: Date;
  author: string;
  isShared: boolean;
  shareWithUsers: string[];
}

interface EngineTemplate {
  _id: string;
  _isShared?: boolean;
  _shareWithUsers?: string[];
  title?: string;
  displayName?: string;
  name?: string;
  referenceType?: string;
  description?: string;
  createdBy?: string | { _id?: string };
  author?: string;
  createdAt?: string;
  updatedAt?: string;
}

// "mine"   → templates I created            → GET /api/my/templating
// "shared" → templates shared with me        → GET /api/shared/templating
//   (shared with everyone, or explicitly with me — mirrors /shared/course)
export type TemplateScope = "mine" | "shared";

export async function getTemplates(
  scope: TemplateScope = "mine"
): Promise<DashboardTemplate[]> {
  const endpoint = scope === "shared" ? "/api/shared/templating" : "/api/my/templating";
  const docs = await apiClient.get<EngineTemplate[]>(endpoint);
  return (Array.isArray(docs) ? docs : []).map((t, i) => ({
    id: i + 1,
    backendId: t._id,
    name: t.title || t.displayName || t.name || "Untitled",
    type: coerceTemplateType(t.referenceType),
    description: t.description || "",
    timestamp: new Date(t.updatedAt || t.createdAt || 0),
    author: t.author || "",
    isShared: !!t._isShared,
    shareWithUsers: t._shareWithUsers || [],
  }));
}

// Persist a template rename/description edit. Matches the legacy UI which PUTs
// { title, description } to the templating content endpoint.
export function updateTemplate(
  backendId: string,
  patch: { title?: string; description?: string; _isShared?: boolean; _shareWithUsers?: string[] }
): Promise<unknown> {
  return apiClient.put(`/api/content/templating/${backendId}`, patch);
}

export function deleteTemplate(backendId: string): Promise<unknown> {
  return apiClient.delete(`/api/content/templating/${backendId}`);
}

export interface TemplatePasteRequest {
  objectId: string;
  parentId: string;
  courseId: string;
  sortOrder?: number;
  layout?: "full" | "left" | "right";
}

export function pasteTemplateIntoCourse(
  payload: TemplatePasteRequest
): Promise<{ success?: boolean }> {
  return apiClient.post<{ success?: boolean }>("/api/templating/paste", payload);
}

// "Save as template" — reuses the exact same backend flow the legacy Authoring
// Tool's frontend/src/plugins/templating uses (lib/contentmanager.js's
// generic clipboard + templating content-plugin routes, unchanged, no backend
// edits here): copy the node — and its full subtree, gathered server-side —
// into a clipboard record, fetch that record back, then persist it as a
// `templating` content document with the user-supplied title/description/
// sharing layered on top.
export interface SaveContentAsTemplateInput {
  level: StructureLevel;
  objectId: string;
  courseId: string;
  title: string;
  description: string;
  isShared: boolean;
  shareWithUsers: string[];
}

export async function saveContentAsTemplate(input: SaveContentAsTemplateInput): Promise<void> {
  const referenceType = LEVEL_TO_CONTENT_TYPE[input.level];

  const copyResult = await apiClient.post<{ success: boolean; message?: string; clipboardId?: string }>(
    "/api/content/clipboard/copy",
    { objectId: input.objectId, courseId: input.courseId, referenceType }
  );
  if (!copyResult?.success || !copyResult.clipboardId) {
    throw new Error(copyResult?.message || "Failed to copy content for templating");
  }

  const copiedData = await apiClient.get<Record<string, unknown>>(
    `/api/content/clipboard/${copyResult.clipboardId}`
  );

  const templateData: Record<string, unknown> = {
    ...copiedData,
    title: input.title.trim() || "New template title",
    description: input.description.trim() || "New template description",
    _referenceId: copiedData?._id,
    _isShared: !!input.isShared,
    _shareWithUsers: Array.isArray(input.shareWithUsers) ? input.shareWithUsers : [],
  };
  delete templateData._id;

  await apiClient.post("/api/content/templating", templateData);
}

// ── Assets ────────────────────────────────────────────────────────────────────
export type AssetFormat = "image" | "audio" | "video" | "other";
const coerceFormat = (mime?: string, assetType?: string): AssetFormat => {
  const s = `${mime ?? ""} ${assetType ?? ""}`.toLowerCase();
  if (s.includes("image")) return "image";
  if (s.includes("audio")) return "audio";
  if (s.includes("video")) return "video";
  return "other";
};
const fmtSize = (bytes?: number): string => {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

export interface DashboardAsset {
  id: number;
  backendId: string;
  title: string;
  description: string;
  size: string;
  format: AssetFormat;
  tags: string[];
  uploadedAt: string;
  thumbnail?: string;
  filename?: string;
  path?: string;
  mimeType?: string;
  isDeleted?: boolean;
  metadata?: {
    width?: number;
    height?: number;
    duration?: number | string;
  };
}

interface EngineAsset {
  _id: string;
  title?: string;
  filename?: string;
  path?: string;
  description?: string;
  size?: number;
  mimeType?: string;
  assetType?: string;
  _isDeleted?: boolean;
  tags?: Array<string | { title?: string }>;
  createdAt?: string;
  metadata?: {
    width?: number;
    height?: number;
    duration?: number | string;
  };
}

const DEFAULT_ASSET_PAGE_SIZE = 30;
const MAX_ASSET_PAGE_SIZE = 100;

export interface AssetQueryOptions {
  includeDeleted?: boolean;
  skip?: number;
  limit?: number;
  search?: string;
  format?: AssetFormat | "All";
  tagIds?: string[];
  // Scopes the query to one course's AI Tutor source documents (lib/assetmanager.js
  // queryAssets -> _resolveAiTutorTags), mirroring the classic UI's scaffoldAssetView.js.
  // Omitting this hides tutor-tagged docs from the general list instead of showing them.
  aiTutorCourseId?: string;
}

export interface AssetPage {
  items: DashboardAsset[];
  hasMore: boolean;
}

function mapEngineAsset(a: EngineAsset, id: number): DashboardAsset {
  const format = coerceFormat(a.mimeType, a.assetType);
  return {
    id,
    backendId: a._id,
    title: a.title || "Untitled",
    description: a.description || "",
    size: fmtSize(a.size),
    format,
    tags: Array.isArray(a.tags)
      ? a.tags.map((t) => (typeof t === "string" ? t : t?.title ?? "")).filter((s): s is string => !!s && !OBJECT_ID.test(s))
      : [],
    uploadedAt: fmtDate(a.createdAt),
    thumbnail: format === "image" ? `/api/asset/serve/${a._id}` : undefined,
    filename: a.filename,
    path: a.path,
    mimeType: a.mimeType,
    isDeleted: !!a._isDeleted,
    metadata: a.metadata,
  };
}

// Paged, server-filtered asset query (was: fetch every asset in the tenant, filter/sort
// client-side). Text search matches title/filename as plain strings so the backend's
// query builder (lib/assetmanager.js queryAssets) routes them into its OR bucket; format
// and tags are sent as regex/operator OBJECTS specifically so they land in its AND bucket
// instead of joining that OR group — mixing the two would silently turn "text AND format"
// into "text OR format". Deleted-asset filtering stays client-side per page: the server's
// _isDeleted handling coerces any value to an exact true/false match, which doesn't cleanly
// express "active, including legacy docs with the field unset".
export async function getAssets(options: AssetQueryOptions = {}): Promise<AssetPage> {
  const {
    includeDeleted = false,
    skip = 0,
    limit = DEFAULT_ASSET_PAGE_SIZE,
    search,
    format,
    tagIds,
    aiTutorCourseId,
  } = options;
  const cappedLimit = Math.min(limit, MAX_ASSET_PAGE_SIZE);

  const params = new URLSearchParams();
  const text = search?.trim();
  if (text) {
    params.append("search[title]", text);
    params.append("search[filename]", text);
  }
  if (format && format !== "All") {
    if (format === "other" && aiTutorCourseId) {
      // Match the classic AI Tutor picker only: the scaffold field is Asset:other and
      // the old UI sends search.assetType={$in:['other']} together with aiTutorCourseId.
      // Keep that behavior scoped to AI Tutor so normal "other files" flows continue to
      // use the broader mime-based document bucket they already relied on.
      params.append("search[assetType][$in][]", "other");
    }
    else if (format === "other") {
      params.append("search[mimeType][$not][$regex]", "image|audio|video");
      params.append("search[mimeType][$not][$options]", "i");
    }
    else {
      params.append("search[mimeType][$regex]", format);
      params.append("search[mimeType][$options]", "i");
    }
  }
  if (tagIds && tagIds.length) {
    tagIds.forEach((id) => params.append("search[tags][$all][]", id));
  }
  if (aiTutorCourseId) {
    params.append("aiTutorCourseId", aiTutorCourseId);
  }
  params.append("operators[skip]", String(skip));
  params.append("operators[limit]", String(cappedLimit + 1));
  params.append("operators[sort][createdAt]", "-1");

  const res = await apiClient.get<EngineAsset[] | { assets?: EngineAsset[] }>(`/api/asset/query?${params}`);
  const docs = Array.isArray(res) ? res : res?.assets ?? [];
  const hasMore = docs.length > cappedLimit;
  const rawPage = hasMore ? docs.slice(0, cappedLimit) : docs;
  const active = rawPage.filter((asset) => includeDeleted || asset?._isDeleted !== true);

  return {
    items: active.map((a, i) => mapEngineAsset(a, skip + i + 1)),
    hasMore,
  };
}

// Mirrors classic's scaffoldAssetView.js: tag an asset as an AI Tutor source for a
// specific course at add time (upload or select), so it's immediately hidden from
// the general asset list and scoped to this course's own picker - no dependency on
// a later preview/publish. Best-effort; failure shouldn't block attaching the document.
export async function tagAssetForAiTutor(assetId: string, courseId: string): Promise<void> {
  try {
    await apiClient.post("/api/asset/aitutor-tag", { assetId, courseId });
  } catch {
    // best-effort, see comment above
  }
}

export function trashAsset(backendId: string): Promise<unknown> {
  return apiClient.put(`/api/asset/trash/${backendId}`);
}

export function restoreAsset(backendId: string): Promise<unknown> {
  return apiClient.put(`/api/asset/restore/${backendId}`);
}

export async function updateAsset(
  backendId: string,
  patch: {
    title?: string;
    description?: string;
    tags?: string[];
  }
): Promise<unknown> {
  const updateData: Record<string, unknown> = { _id: backendId };
  if (patch.title !== undefined) updateData.title = patch.title;
  if (patch.description !== undefined) updateData.description = patch.description;
  if (patch.tags !== undefined) {
    updateData.tags = (await resolveOrCreateTagIds(patch.tags)).map((id) => ({ _id: id }));
  }
  return apiClient.put(`/api/asset/${backendId}`, updateData);
}

// ── Plugins (all bower-backed plugin types) ───────────────────────────────────
export type PluginStatus = "Enabled" | "Disabled";
export type PluginCategory = "extensions" | "components" | "themes" | "menus";

// Each category maps onto its own engine collection/route (extensiontype, …).
const PLUGIN_CATEGORY_ENDPOINTS: Record<PluginCategory, string> = {
  extensions: "extensiontype",
  components: "componenttype",
  themes: "themetype",
  menus: "menutype",
};

export interface DashboardPlugin {
  id: number;
  backendId: string;
  name: string;
  packageName: string;
  description: string;
  version: string;
  author: string;
  homepage?: string;
  category: PluginCategory;
  status: PluginStatus;
  isDeprecated: boolean;
  isLocalPackage: boolean;
  isAddedByDefault: boolean;
  installedDate: string;
}

interface EnginePlugin {
  _id: string;
  name?: string;
  displayName?: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
  isLocalPackage?: boolean;
  _isAddedByDefault?: boolean;
  _isAvailableInEditor?: boolean;
  _isDeprecated?: boolean;
  createdAt?: string;
}

export async function getPlugins(category?: PluginCategory | null): Promise<DashboardPlugin[]> {
  const categories: PluginCategory[] = category
    ? [category]
    : (Object.keys(PLUGIN_CATEGORY_ENDPOINTS) as PluginCategory[]);

  const results = await Promise.all(
    categories.map(async (cat) => {
      try {
        const docs = await apiClient.get<EnginePlugin[]>(`/api/${PLUGIN_CATEGORY_ENDPOINTS[cat]}`);
        return { cat, docs: Array.isArray(docs) ? docs : [] };
      } catch {
        // One unavailable collection must not blank out the whole list.
        return { cat, docs: [] as EnginePlugin[] };
      }
    })
  );

  let seq = 0;
  return results.flatMap(({ cat, docs }) =>
    docs.map((p) => ({
      id: ++seq,
      backendId: p._id,
      name: p.displayName || p.name || "Unknown",
      packageName: p.name || "",
      description: p.description || "",
      version: p.version || "",
      author: p.author || "",
      homepage: p.homepage,
      category: cat,
      status: (p._isAvailableInEditor === false ? "Disabled" : "Enabled") as PluginStatus,
      isDeprecated: p._isDeprecated === true,
      isLocalPackage: p.isLocalPackage === true,
      isAddedByDefault: p._isAddedByDefault === true,
      installedDate: fmtDate(p.createdAt),
    }))
  );
}

export function setPluginEnabled(
  category: PluginCategory,
  backendId: string,
  enabled: boolean
): Promise<unknown> {
  return apiClient.put(`/api/${PLUGIN_CATEGORY_ENDPOINTS[category]}/${backendId}`, {
    _isAvailableInEditor: enabled,
  });
}

export function setPluginAddedByDefault(backendId: string, enabled: boolean): Promise<unknown> {
  return apiClient.put(`/api/extensiontype/${backendId}`, { _isAddedByDefault: enabled });
}

export async function checkPluginUpdate(
  category: PluginCategory,
  backendId: string
): Promise<boolean> {
  const result = await apiClient.get<{ isUpdateable?: boolean }>(
    `/api/${PLUGIN_CATEGORY_ENDPOINTS[category]}/checkversion/${backendId}`
  );
  return result.isUpdateable === true;
}

export function updatePlugin(category: PluginCategory, backendId: string): Promise<unknown> {
  return apiClient.post(`/api/${PLUGIN_CATEGORY_ENDPOINTS[category]}/update`, { targets: [backendId] });
}

export async function getPluginUses(
  category: PluginCategory,
  backendId: string
): Promise<Array<{ _id: string; title: string; createdByEmail?: string }>> {
  const result = await apiClient.get<{ courses?: Array<{ _id: string; title: string; createdByEmail?: string }> }>(
    `/api/${PLUGIN_CATEGORY_ENDPOINTS[category]}/${backendId}/uses`
  );
  return result.courses ?? [];
}

export function deletePlugin(category: PluginCategory, backendId: string): Promise<unknown> {
  return apiClient.delete(`/api/${PLUGIN_CATEGORY_ENDPOINTS[category]}/${backendId}`);
}

export async function uploadPlugin(file: File): Promise<{ pluginType?: string }> {
  const formData = new FormData();
  formData.append("file", file);
  const response = await writeFetch("/api/upload/contentplugin", {
    method: "POST",
    body: formData,
    credentials: "same-origin",
  });
  const result = await response.json().catch(() => ({ message: response.statusText }));
  if (!response.ok) throw new Error(result.message || "Plugin upload failed");
  return result;
}

// ── Storyboard Authoring (ADAPT-3760 / ADAPT-3779) ──────────────────────────
// CRUD over /api/storyboard/{documents,comments,audit}. documentJson and
// _generatedContentMap are exchanged as parsed JSON (the backend stores them as
// strings and (de)serialises at the route boundary).

export type StoryboardStatus = "draft" | "in_review" | "approved";

export interface StoryboardRecord {
  _id: string;
  _courseId: string;
  title: string;
  status: StoryboardStatus;
  version: number;
  documentJson: unknown[];
  _generatedContentMap: Record<string, string>;
  _shareWithUsers?: string[];
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface StoryboardComment {
  _id: string;
  _storyboardId: string;
  _courseId?: string;
  blockId: string;
  _parentCommentId?: string;
  body: string;
  resolved: boolean;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface StoryboardAuditEvent {
  _id: string;
  _storyboardId: string;
  _courseId?: string;
  event: "status_change" | "generated" | "imported" | "shared";
  fromStatus?: string;
  toStatus?: string;
  meta?: Record<string, unknown>;
  createdBy?: string;
  createdAt?: string;
}

const SB_DOCS = "/api/storyboard/documents";
const SB_COMMENTS = "/api/storyboard/comments";

// Storyboard documents ------------------------------------------------------

// Returns null when the course has no storyboard yet.
export function getStoryboardByCourse(courseId: string): Promise<StoryboardRecord | null> {
  return apiClient.get<StoryboardRecord | null>(`${SB_DOCS}/course/${courseId}`);
}

export function getStoryboard(id: string): Promise<StoryboardRecord> {
  return apiClient.get<StoryboardRecord>(`${SB_DOCS}/${id}`);
}

export function createStoryboard(input: {
  _courseId: string;
  title?: string;
  documentJson?: unknown[];
  status?: StoryboardStatus;
}): Promise<StoryboardRecord> {
  return apiClient.post<StoryboardRecord>(SB_DOCS, input);
}

export function updateStoryboard(
  id: string,
  patch: Partial<Pick<StoryboardRecord, "title" | "status" | "version" | "documentJson" | "_generatedContentMap">>
): Promise<StoryboardRecord> {
  return apiClient.put<StoryboardRecord>(`${SB_DOCS}/${id}`, patch);
}

// Changes status and appends a status_change audit event server-side.
export function setStoryboardStatus(id: string, status: StoryboardStatus): Promise<StoryboardRecord> {
  return apiClient.put<StoryboardRecord>(`${SB_DOCS}/${id}/status`, { status });
}

// Shares the storyboard with the given instance users (reviewers) — replaces
// the reviewer list wholesale — and appends a 'shared' audit event server-side.
export function shareStoryboard(id: string, userIds: string[]): Promise<StoryboardRecord> {
  return apiClient.put<StoryboardRecord>(`${SB_DOCS}/${id}/share`, { userIds });
}

export function deleteStoryboard(id: string): Promise<{ success: boolean }> {
  return apiClient.delete<{ success: boolean }>(`${SB_DOCS}/${id}`);
}

// Comments ------------------------------------------------------------------

export function listStoryboardComments(id: string): Promise<StoryboardComment[]> {
  return apiClient.get<StoryboardComment[]>(`${SB_DOCS}/${id}/comments`);
}

export function addStoryboardComment(
  id: string,
  input: { blockId: string; body: string; _parentCommentId?: string; _courseId?: string }
): Promise<StoryboardComment> {
  return apiClient.post<StoryboardComment>(`${SB_DOCS}/${id}/comments`, input);
}

export function updateStoryboardComment(
  commentId: string,
  patch: { body?: string; resolved?: boolean }
): Promise<StoryboardComment> {
  return apiClient.put<StoryboardComment>(`${SB_COMMENTS}/${commentId}`, patch);
}

export function deleteStoryboardComment(commentId: string): Promise<{ success: boolean }> {
  return apiClient.delete<{ success: boolean }>(`${SB_COMMENTS}/${commentId}`);
}

// Audit ---------------------------------------------------------------------

export function listStoryboardAudit(id: string): Promise<StoryboardAuditEvent[]> {
  return apiClient.get<StoryboardAuditEvent[]>(`${SB_DOCS}/${id}/audit`);
}

export function addStoryboardAudit(
  id: string,
  input: {
    event: StoryboardAuditEvent["event"];
    fromStatus?: string;
    toStatus?: string;
    meta?: Record<string, unknown>;
    _courseId?: string;
  }
): Promise<StoryboardAuditEvent> {
  return apiClient.post<StoryboardAuditEvent>(`${SB_DOCS}/${id}/audit`, input);
}

// Import / Export (AC10) — binary exchanged as base64 through the JSON client.
export type ImportFormat = "word" | "pdf" | "pptx";

// `title` (the course title) drives both the in-document heading and the
// download filename server-side; falls back to the storyboard record title.
export function exportStoryboardWord(
  id: string,
  title?: string
): Promise<{ filename: string; mime: string; dataBase64: string }> {
  const q = title ? `?title=${encodeURIComponent(title)}` : "";
  return apiClient.get<{ filename: string; mime: string; dataBase64: string }>(`${SB_DOCS}/${id}/export/word${q}`);
}

export function exportStoryboardPdf(
  id: string,
  title?: string
): Promise<{ filename: string; mime: string; dataBase64: string }> {
  const q = title ? `?title=${encodeURIComponent(title)}` : "";
  return apiClient.get<{ filename: string; mime: string; dataBase64: string }>(`${SB_DOCS}/${id}/export/pdf${q}`);
}

// Real multipart upload (mirrors uploadAsset, above) rather than base64-in-JSON
// — gets a real file-size limit (the backend's maxFileUploadSize, not the
// generic JSON body cap) and safe temp-file handling for free (ADAPT-3760).
export async function importStoryboardDocument(
  format: ImportFormat,
  file: File
): Promise<ImportResult> {
  const form = new FormData();
  form.append("file", file);
  const res = await writeFetch(`${SB_DOCS}/import/${format}`, {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: string } | null;
    // The status travels with the error so callers can word it for the author.
    throw Object.assign(new Error((body && body.error) || `Import failed — ${res.statusText}`), { status: res.status });
  }
  return res.json() as Promise<ImportResult>;
}
