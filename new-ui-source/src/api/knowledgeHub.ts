// Knowledge Hub publishing — metadata schema, prefill, validation and API calls.
//
// The metadata the course creator reviews lives in the course config under
// `_knowledgeHub` (a tool-level setting, like themeSettings) — NOT in an
// extension. Backend: the `adapt-output-knowledge-hub` plugin
// (adapt-authoring-plugins/plugins/output/knowledge-hub), whose
// utils/metadata.js mirrors the rules below — keep both in sync.
//
// To support a future metadata field: add it to KnowledgeHubFormValues,
// KNOWLEDGE_HUB_DEFAULT_VALUES, validateKnowledgeHubForm() and the page's field
// list; the backend counterpart is utils/metadata.js (normalise + validate).

import { apiClient } from "./client";
import { getCourseSummaryDescription } from "./adaptAuthoring";

export const KNOWLEDGE_HUB_LANGUAGES = [
  "en", "de-DE", "es-ES", "zh-CN", "sv-SE", "nl-NL", "da-DK", "pt-PT",
  "nb-NO", "fr-FR", "pl-PL", "pt-BR", "ko-KR", "ja-JP", "fi-FI", "it-IT",
] as const;

export const KNOWLEDGE_HUB_COURSE_TYPES = [
  "Online course", "Onboarding", "Technical", "Freemium", "Simulation Methodology",
] as const;

export const KNOWLEDGE_HUB_SIMULATORS = [
  "None", "MamaAnne", "MegaCode Kelly", "MegaCode Kid", "Nursing Anne", "Nursing Anne Simulator",
  "Nursing Anne Simulator Geriatric", "Nursing Anne Simulator Male", "Nursing Kelly", "Nursing Baby",
  "Nursing Kid", "Premature Anne", "Resusci Anne Advanced SkillTrainer", "Resusci Anne Simulator",
  "SimBaby", "SimCapture", "SimCapture Pro", "SimCapture Enterprise", "SimCapture Enterprise with CCM",
  "SimCapture For Skills", "SimCapture Mobile Camera", "SimJunior", "SimMan 3G", "SimMan 3G PLUS",
  "SimMan 3G Trauma", "SimMan Critical Care", "SimMan ALS", "SimMan Essential", "SimMan Essential Bleeding",
  "SimMom", "SimNewB", "Simulation Based Education", "Generic", "SimPad", "Laerdal Learning Application",
  "vrClinicals",
] as const;

export const KNOWLEDGE_HUB_VISIBILITY_OPTIONS = [
  { value: "0", label: "0", meaning: "Free" },
  { value: "1", label: "1", meaning: "Limited Access No Subscription" },
  { value: "2", label: "2", meaning: "Unlimited Access" },
  { value: "3", label: "3", meaning: "Subscription Only" },
] as const;

export const KNOWLEDGE_HUB_SERVICE_TYPE_OPTIONS = [
  { value: "0", label: "0", meaning: "Educational" },
  { value: "1", label: "1", meaning: "SSM" },
  { value: "2", label: "2", meaning: "RAI" },
  { value: "3", label: "3", meaning: "Mixed Reality" },
  { value: "4", label: "4", meaning: "CCEI" },
  { value: "5", label: "5", meaning: "Sim Begin Level 1" },
  { value: "6", label: "6", meaning: "Program" },
] as const;

// Where Publish sends the course. "preprod" uses the pre-production (DEV/UAT) token and upload endpoints,
// "prod" the production ones. The backend maps these to its own environment names.
export const KNOWLEDGE_HUB_ENVIRONMENTS = [
  { value: "preprod", label: "Pre-prod" },
  { value: "prod", label: "Prod" },
] as const;
export type KnowledgeHubEnvironment = (typeof KNOWLEDGE_HUB_ENVIRONMENTS)[number]["value"];

// Course creator's reviewed values. Numbers/booleans-as-strings keep form state simple;
// the backend converts them.
export interface KnowledgeHubFormValues {
  environment: KnowledgeHubEnvironment; // where Publish uploads to
  courseCode: string; // generated from the product code and title until edited by hand; fixed after the first publish
  title: string;
  language: string;
  description: string;
  authors: string;
  courseType: string;
  simulator: string;
  durationFrom: string;
  durationTo: string;
  productCode: string; // product code of any length ("xxxx" until the real code is known); its first four characters start the course code
  visibility: string;
  serviceType: string;
  freeForLimitedTime: boolean;
  releaseDate: string;
  publishedCourseCode: string; // Knowledge Hub course code, stored after the first successful publish; the code stays fixed from then on
  lastPublish: KnowledgeHubLastPublish | null; // what Knowledge Hub answered to the latest upload
  imageAssetId: string; // asset id of the course image (defaults to the course's own image)
}

export interface KnowledgeHubLastPublish {
  at: string;
  environment: string;
  created?: boolean;
  imcCourseId?: number;
  imcMediaId?: number;
  sanityDocumentId?: string;
}

export type KnowledgeHubFieldErrors = Partial<Record<keyof KnowledgeHubFormValues, string>>;

export const KNOWLEDGE_HUB_DEFAULT_VALUES: KnowledgeHubFormValues = {
  environment: "preprod",
  courseCode: "",
  title: "",
  language: "en",
  description: "",
  authors: "Laerdal",
  courseType: "Online course",
  simulator: "",
  durationFrom: "",
  durationTo: "",
  productCode: "xxxx",
  visibility: "3",
  serviceType: "0", // Educational — the document gives no default; its example uses 0
  freeForLimitedTime: false,
  releaseDate: "",
  imageAssetId: "",
  publishedCourseCode: "",
  lastPublish: null,
};

// Fields filled from existing Adapt data (editable by the course creator).
export const KNOWLEDGE_HUB_PREFILLED_FIELDS: ReadonlyArray<keyof KnowledgeHubFormValues> = [
  "title", "language", "description", "authors", "courseCode", "imageAssetId", "productCode", "serviceType", "releaseDate", "courseType", "environment",
];

// Adapt's default language ("de", "fr", "pt-br"…) → Knowledge Hub language code.
const LANGUAGE_BASE_MAP: Record<string, string> = {
  en: "en", de: "de-DE", es: "es-ES", zh: "zh-CN", sv: "sv-SE", nl: "nl-NL", da: "da-DK",
  pt: "pt-PT", nb: "nb-NO", no: "nb-NO", fr: "fr-FR", pl: "pl-PL", ko: "ko-KR", ja: "ja-JP",
  fi: "fi-FI", it: "it-IT",
};

export function mapAdaptLanguageToKnowledgeHub(language: string | undefined | null): string {
  const raw = (language ?? "").trim();
  if (!raw) return "en";
  const exact = KNOWLEDGE_HUB_LANGUAGES.find((l) => l.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  return LANGUAGE_BASE_MAP[raw.toLowerCase().split(/[-_]/)[0]] ?? "en";
}

interface LoadedKnowledgeHubSettings {
  values: KnowledgeHubFormValues;
  heroAssetId: string | null;
  imageUrl: string | null;
}

type AnyRecord = Record<string, unknown>;
const OBJECT_ID = /^[a-f0-9]{24}$/i;

function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Course code is generated (naming rule from the Knowledge Hub team): the first four characters of the product
// code, a hyphen, then an abbreviation made of the first letter of every word in the title. The author can still
// edit it. The product code is not available yet, so "xxxx" is the placeholder.
export const KNOWLEDGE_HUB_PRODUCT_CODE_PLACEHOLDER = "xxxx";

export function generateKnowledgeHubCourseCode(title: string, productCode: string = KNOWLEDGE_HUB_PRODUCT_CODE_PLACEHOLDER): string {
  const abbreviation = title
    .split(/\s+/)
    .map((word) => /[\p{L}\p{N}]/u.exec(word)?.[0] ?? "")
    .join("")
    .toUpperCase();
  return `${productCode.trim().slice(0, 4) || KNOWLEDGE_HUB_PRODUCT_CODE_PLACEHOLDER}-${abbreviation}`;
}

// Prefilled from the course, then overlaid with anything the
// course creator previously saved in the course config's `_knowledgeHub`.
// The course's document in the "knowledgehub" collection, or null before the first save.
async function getKnowledgeHubRecord(courseId: string): Promise<(AnyRecord & { _id?: string }) | null> {
  const found = await apiClient.get<Array<AnyRecord & { _id?: string }>>(`/api/content/knowledgehub?_courseId=${courseId}`);
  return Array.isArray(found) && found.length ? found[0] : null;
}

export async function loadKnowledgeHubSettings(
  courseId: string,
): Promise<LoadedKnowledgeHubSettings> {
  const [course, config, record] = await Promise.all([
    apiClient.get<AnyRecord>(`/api/content/course/${courseId}`),
    apiClient.get<AnyRecord>(`/api/content/config/${courseId}`),
    getKnowledgeHubRecord(courseId),
  ]);

  const rawHero = typeof course.heroImage === "string" ? course.heroImage : "";
  const heroAssetId = OBJECT_ID.test(rawHero) ? rawHero : null;

  const prefilled: KnowledgeHubFormValues = {
    ...KNOWLEDGE_HUB_DEFAULT_VALUES,
    title: typeof course.title === "string" ? course.title.trim() : "",
    description: getCourseSummaryDescription({
      body: typeof course.body === "string" ? course.body : "",
      description: typeof course.description === "string" ? course.description : "",
    }),
    language: mapAdaptLanguageToKnowledgeHub(typeof config._defaultLanguage === "string" ? config._defaultLanguage : ""),
    releaseDate: todayIso(), // document default: today
    imageAssetId: heroAssetId ?? "",
  };

  // Saved in the "knowledgehub" collection, one document per course (linked by _courseId).
  const stored = (record ?? {}) as Partial<KnowledgeHubFormValues>;
  const values = { ...prefilled };
  (Object.keys(KNOWLEDGE_HUB_DEFAULT_VALUES) as Array<keyof KnowledgeHubFormValues>).forEach((key) => {
    const value = stored[key];
    if (value === undefined || value === null) return;
    if (typeof value === "string" && value === "" && KNOWLEDGE_HUB_PREFILLED_FIELDS.includes(key)) return;
    (values as AnyRecord)[key] = value;
  });

  // A code saved by the author wins; otherwise it is generated. After the first publish the published code stays fixed.
  values.courseCode = values.publishedCourseCode || values.courseCode.trim() || generateKnowledgeHubCourseCode(values.title, values.productCode);
  return { values, heroAssetId, imageUrl: heroAssetId ? `/api/asset/serve/${heroAssetId}` : null };
}

// Saves the reviewed values to the course config (`_knowledgeHub`).
export async function saveKnowledgeHubSettings(courseId: string, values: KnowledgeHubFormValues): Promise<void> {
  const { lastPublish, ...fields } = values;
  const body: AnyRecord = { ...fields, _courseId: courseId };
  if (lastPublish) body.lastPublish = lastPublish;
  const existing = await getKnowledgeHubRecord(courseId);
  if (existing?._id) await apiClient.put(`/api/content/knowledgehub/${existing._id}`, body);
  else await apiClient.post("/api/content/knowledgehub", body);
}

// Same rules as the backend (utils/metadata.js). Returns field → message; empty = valid.
// "new": first publish. "update": the course is already in Knowledge Hub, a new package version is published and the
// provided fields are patched. "language": the package is added as another language of an existing Knowledge Hub course.
export type KnowledgeHubPublishMode = "new" | "update" | "language";

// A real calendar date (Date.parse alone accepts 2024-02-31 and rolls it over to March).
function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function validateKnowledgeHubForm(values: KnowledgeHubFormValues, mode: KnowledgeHubPublishMode = "new"): KnowledgeHubFieldErrors {
  const errors: KnowledgeHubFieldErrors = {};
  if (mode === "language") {
    if (!values.courseCode.trim()) errors.courseCode = "Enter the Knowledge Hub course code this language belongs to.";
    if (!values.language) errors.language = "Language is required.";
    else if (!(KNOWLEDGE_HUB_LANGUAGES as readonly string[]).includes(values.language)) errors.language = "Choose a supported language.";
    return errors;
  }
  if (!values.productCode.trim()) errors.productCode = "Product code is required.";
  if (!values.courseCode.trim()) errors.courseCode = "Course code is required.";
  else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(values.courseCode.trim())) errors.courseCode = "Use letters, digits, dots, hyphens or underscores, starting with a letter or digit.";
  if (!values.title.trim()) errors.title = "Title is required.";
  if (!values.description.trim()) errors.description = "Description is required.";
  if (!values.courseType) errors.courseType = "Course type is required.";
  if (!values.simulator) errors.simulator = "Simulator is required.";
  if (values.language && !(KNOWLEDGE_HUB_LANGUAGES as readonly string[]).includes(values.language)) errors.language = "Choose a supported language.";

  const parseMinutes = (v: string) => (v.trim() === "" ? undefined : Number(v));
  const from = parseMinutes(values.durationFrom);
  const to = parseMinutes(values.durationTo);
  const bad = (n: number | undefined) => n !== undefined && (!Number.isInteger(n) || n < 0);
  if (bad(from)) errors.durationFrom = "Enter a whole number of minutes.";
  if (bad(to)) errors.durationTo = "Enter a whole number of minutes.";
  if (!errors.durationFrom && !errors.durationTo && from !== undefined && to !== undefined && from > to) {
    errors.durationTo = 'Must be greater than or equal to "from".';
  }

  if (values.releaseDate && !isRealDate(values.releaseDate)) {
    errors.releaseDate = "Enter a valid date as DD-MM-YYYY.";
  }
  return errors;
}

// Body for POST /api/knowledge-hub/validate|publish — the backend normalises it
// into the exact Knowledge Hub JSON (empty optionals are omitted).
export function buildKnowledgeHubMetadata(values: KnowledgeHubFormValues, mode: KnowledgeHubPublishMode = "new") {
  // Adding a language only needs the course code and the language of the new package.
  if (mode === "language") return { courseCode: values.courseCode.trim(), language: values.language };
  return {
    courseCode: values.courseCode,
    title: values.title,
    language: values.language,
    description: values.description,
    authors: values.authors,
    courseType: values.courseType,
    simulator: values.simulator,
    durationFrom: values.durationFrom,
    durationTo: values.durationTo,
    mappings: {
      productCode: values.courseCode,
      visibility: values.visibility,
      serviceType: values.serviceType,
      freeForLimitedTime: values.freeForLimitedTime === true,
      releaseDate: values.releaseDate,
    },
  };
}

export interface KnowledgeHubStatus {
  environment: "uat" | "production";
  endpointConfigured: boolean;
  configured: boolean;
  missing: string[];
  tokenConfigured?: boolean;
  missingCredentials?: string[];
}

// GET /api/knowledge-hub/config → { success, data: { status } }. Never throws:
// the page still works (save/validate) when the plugin isn't reachable.
export async function getKnowledgeHubStatus(environment?: KnowledgeHubEnvironment): Promise<KnowledgeHubStatus | null> {
  try {
    const result = await apiClient.get<{ success: boolean; data?: { status?: KnowledgeHubStatus } }>(
      `/api/knowledge-hub/config${environment ? `?environment=${environment}` : ""}`,
    );
    return result.data?.status ?? null;
  } catch {
    return null;
  }
}

// Labels shown in "please fix …" messages.
export const KNOWLEDGE_HUB_FIELD_LABELS: Partial<Record<keyof KnowledgeHubFormValues, string>> = {
  courseCode: "Course code",
  productCode: "Product code",
  title: "Title",
  description: "Description",
  language: "Language",
  courseType: "Course type",
  simulator: "Simulator",
  durationFrom: "Duration from",
  durationTo: "Duration to",
  releaseDate: "Release date",
};

export interface KnowledgeHubCheck {
  id: string;
  label: string;
  passed: boolean;
  message: string;
  level: "error" | "warning";
}

export interface KnowledgeHubPreparedPackage {
  ready: boolean;
  metadata: Record<string, unknown>;
  package: { fileName?: string; zipName?: string; sizeBytes?: number; entryCount?: number; scormVersion?: string | null; launchFile?: string | null };
  image: { fileName?: string; sizeBytes?: number; extension?: string } | null;
  checks: KnowledgeHubCheck[];
}

// POST /api/knowledge-hub/prepare/:courseid — builds the SCORM package and verifies
// package, image and metadata. Never uploads and needs no credentials. Throws Error(message).
export async function prepareKnowledgeHubPackage(courseId: string, values: KnowledgeHubFormValues, runId?: string, mode: KnowledgeHubPublishMode = "new"): Promise<KnowledgeHubPreparedPackage> {
  const result = await apiClient.post<{ success: boolean; data?: KnowledgeHubPreparedPackage; error?: string }>(
    `/api/knowledge-hub/prepare/${courseId}`,
    { metadata: buildKnowledgeHubMetadata(values, mode), mode, imageAssetId: mode === "language" ? undefined : values.imageAssetId || undefined, runId },
  );
  if (!result.success || !result.data) throw new Error(result.error || "Unable to verify the Knowledge Hub package.");
  return result.data;
}

// POST /api/knowledge-hub/publish/:courseid. Throws Error(message) on failure —
// the message comes from the backend and is shown in the error dialog. No retry.
export async function publishToKnowledgeHub(courseId: string, values: KnowledgeHubFormValues, runId?: string, mode: KnowledgeHubPublishMode = "new"): Promise<unknown> {
  const result = await apiClient.post<{ success: boolean; data?: unknown; error?: string }>(
    `/api/knowledge-hub/publish/${courseId}`,
    { metadata: buildKnowledgeHubMetadata(values, mode), mode, environment: values.environment, imageAssetId: mode === "language" ? undefined : values.imageAssetId || undefined, runId },
  );
  if (!result.success) throw new Error(result.error || "Publishing to Knowledge Hub failed.");
  return result.data;
}
