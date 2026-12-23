// Shared media/asset mapping for storyboard component cards.
//
// This module has NO React/BlockNote dependency so it can be imported by both
// the editor card (componentBlock.tsx) and the persistence layer
// (api/adaptAuthoring.ts, api/storyboardGeneration.ts). It is the single source
// of truth for how a card's chosen asset maps to Adapt's `_graphic` / `_media`
// component fields and back.

// A selected asset. `link` is what persists into course data
// (`course/assets/<filename>` for DAM assets, or an external URL). `url` is a
// directly-loadable preview URL (`/api/asset/serve/<id>` or the external URL).
export interface AssetRef {
  assetId?: string; // DAM asset _id ("" / undefined for external)
  link?: string; // persisted value (course/assets/<filename> OR external URL)
  url?: string; // preview URL
  external?: boolean;
}

export interface ImageData extends AssetRef {
  alt: string;
}

export const MEDIA_SOURCE_KEYS = ['transcriptSource', 'captionsSource', 'descriptionsSource', 'chaptersSource'] as const;
export type MediaSourceKey = typeof MEDIA_SOURCE_KEYS[number];

export interface MediaData {
  asset?: AssetRef; // main video/audio source
  poster?: AssetRef; // video poster image
  transcriptSource: string;
  transcriptText: string;
  captionsSource: string;
  descriptionsSource: string;
  chaptersSource: string;
  sourceAssets?: Partial<Record<MediaSourceKey, AssetRef>>;
  originalTracks?: Array<Record<string, unknown>>;
  language?: string; // BCP 47 language tag (e.g., 'en', 'es', 'fr') for transcript/caption tracks; defaults to 'en'
}

export function mediaAssetRefs(media?: MediaData): AssetRef[] {
  const assets = new Map<string, AssetRef>();
  for (const asset of [media?.asset, media?.poster, ...MEDIA_SOURCE_KEYS.map((key) => media?.sourceAssets?.[key])]) {
    const filename = filenameFromLink(asset?.link);
    if (asset?.assetId && filename && !assets.has(filename)) assets.set(filename, asset);
  }
  return [...assets.values()];
}

export function emptyMediaData(): MediaData {
  return {
    asset: undefined,
    poster: undefined,
    transcriptSource: "",
    transcriptText: "",
    captionsSource: "",
    descriptionsSource: "",
    chaptersSource: "",
    language: "en",
  };
}

// ── Asset-link helpers ───────────────────────────────────────────────────────

const COURSE_ASSETS_PREFIX = "course/assets/";

export function isCourseAssetLink(link?: string): boolean {
  return !!link && link.startsWith(COURSE_ASSETS_PREFIX);
}

// A `course/assets/<filename>` reference is never directly loadable by the
// browser — it must first be resolved (via resolveAssetUrl) to something like
// `/api/asset/serve/<id>`. If that resolution didn't happen or missed (e.g.
// the id map hadn't caught up with a just-linked asset), `url` can end up
// holding the raw, unresolved reference — using it as an <img>/<video> src
// then resolves as a broken relative URL against the current page instead of
// erroring loudly. Prefer `url`, fall back to `link` ONLY when neither one is
// an unresolved course-asset reference (i.e. it's a genuine absolute/external
// URL); otherwise there's nothing safe to render.
export function safePreviewSrc(url?: string, link?: string): string {
  if (url && !isCourseAssetLink(url)) return url;
  if (link && !isCourseAssetLink(link)) return link;
  return "";
}

export function h5pContentRoot(asset?: AssetRef): string | null {
  const link = asset?.link || '';
  if (asset?.external || !isCourseAssetLink(link) || !/\.h5p$/i.test(link)) return null;
  const filename = filenameFromLink(link).replace(/\.h5p$/i, '');
  if (!filename || /[/\\]/.test(filename) || filename === '.' || filename === '..') return null;
  return `/h5p-preview-assets/packages/${encodeURIComponent(filename)}`;
}

export function h5pEmbedUrl(raw?: string): string {
  try {
    const url = new URL((raw || '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    if (/\.h5p\/?$/i.test(decodeURIComponent(url.pathname))) return '';
    return url.href;
  } catch {
    return '';
  }
}

// The DAM filename (hash.ext) from a `course/assets/<filename>` link — this is
// the `_fieldName` used by the courseasset join collection.
export function filenameFromLink(link?: string): string {
  if (!link) return "";
  return isCourseAssetLink(link) ? link.slice(COURSE_ASSETS_PREFIX.length) : "";
}

// Turn a stored link into a loadable preview URL. Course assets are resolved to
// `/api/asset/serve/<id>` via the filename→assetId map; external URLs pass
// through unchanged. A miss (id map hasn't caught up with a just-linked
// asset) returns "" rather than the raw `course/assets/<filename>` — that
// string is never itself a loadable URL, and returning it here previously let
// it flow through as if it were one (browser resolves it as a broken relative
// path against the current page).
export function resolveAssetUrl(link: string | undefined, idByFilename: Record<string, string>): string {
  if (!link) return "";
  if (!isCourseAssetLink(link)) return link; // external URL
  const id = idByFilename[filenameFromLink(link)];
  return id ? `/api/asset/serve/${id}` : "";
}

// Detect an external streaming provider for `_media.type`.
export function detectMediaType(link?: string): string {
  const l = (link || "").toLowerCase();
  if (l.includes("youtube.com") || l.includes("youtu.be")) return "video/youtube";
  if (l.includes("vimeo.com")) return "video/vimeo";
  return "";
}

// A YouTube/Vimeo watch/link URL → an embeddable iframe URL (a <video> tag
// cannot play watch-page URLs). Returns null for direct file URLs. Mirrors the
// Lovable VideoPlayer behaviour.
export function toEmbedUrl(raw?: string): string | null {
  const url = (raw || "").trim();
  if (!url) return null;
  const yt = url.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{6,})/i
  );
  if (yt) return `https://www.youtube.com/embed/${yt[1]}`;
  const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return null;
}

// ── properties nesting ───────────────────────────────────────────────────────
// Plugin-specific component attributes (`_graphic`, `_media`, `_items`,
// `_feedback`, …) are NOT top-level fields on an Adapt authoring `component`
// document — they live under a single `properties` object (see
// plugins/content/component/model.schema). Writing them at the top level makes
// the content model silently drop them. This helper merges a raw field patch
// (e.g. `{_graphic: {...}}`) into `target.properties`, preserving any fields
// already staged there (so title/_layout stay top-level and multiple plugin
// fields accumulate under properties).
export function mergeProperties(target: Record<string, unknown>, fields: Record<string, unknown>): void {
  if (!fields || !Object.keys(fields).length) return;
  const existing = (target.properties as Record<string, unknown> | undefined) || {};
  target.properties = { ...existing, ...fields };
}

// ── Card data → Adapt component fields ───────────────────────────────────────

// The Laerdal Media Component (`laerdal-media`) backs BOTH image and video/audio
// (spec: no generic components). Its `_media` object is the single asset store.
export const LAERDAL_MEDIA_COMPONENT = "laerdal-media";

function emptyMediaObject(): Record<string, unknown> {
  return { mp4: "", ogv: "", webm: "", mp3: "", source: "", type: "", poster: "", cc: [] };
}

export function normalizeLaerdalMedia(media?: Record<string, unknown>): Record<string, unknown> {
  const source = media && typeof media === "object" && !Array.isArray(media) ? media : {};
  return {
    ...emptyMediaObject(),
    ...source,
    cc: Array.isArray(source.cc) ? source.cc : [],
  };
}

// Image card → `laerdal-media` `_media` patch: the image is the poster (the only
// image asset field on the media component).
export function buildImageAsMedia(image?: ImageData): { _media: Record<string, unknown>; title?: string } {
  const link = image?.link || "";
  return { _media: { ...normalizeLaerdalMedia(), poster: link } };
}

// Image card → `_graphic` patch (legacy adapt-contrib-graphic fallback).
export function buildGraphicField(image?: ImageData): { _graphic: Record<string, unknown> } {
  const link = image?.link || "";
  return { _graphic: { large: link, small: link, alt: image?.alt || "" } };
}

function buildTranscriptTrack(media?: MediaData): Record<string, unknown> | null {
  const transcriptSource = media?.transcriptSource?.trim() || "";
  const transcriptText = media?.transcriptText?.trim() || "";
  if (!transcriptSource && !transcriptText) return null;

  const lang = media?.language || "en";
  const langLabel = lang === "en" ? "English" : lang.toUpperCase();

  // Preselect "how to add the transcript" so the content is visible without
  // the author having to pick the option manually (inline text wins).
  const track: Record<string, unknown> = {
    _srcType: "transcript",
    _srcTypeTranscript: { _transcriptType: transcriptText ? "transcriptInline" : "asset" },
  };
  if (transcriptSource) {
    track._srcAssetTranscript = {
      src: transcriptSource,
      inlineTranscriptTitle: "Transcript",
      label: langLabel,
      srclang: lang,
    };
  }
  if (transcriptText) {
    track._transcriptInline = {
      inlineTranscriptTitle: "Transcript",
      inlineTranscriptBody: transcriptText,
      label: langLabel,
      srclang: lang,
    };
  }
  return track;
}

function buildNamedTrack(
  type: "captions" | "descriptions" | "chapters",
  src: string,
  language?: string
): Record<string, unknown> | null {
  const trimmed = src.trim();
  if (!trimmed) return null;

  const lang = language || "en";
  const langLabel = lang === "en" ? "English" : lang.toUpperCase();

  const fieldName =
    type === "captions"
      ? "_srcTypeCaption"
      : type === "descriptions"
        ? "_srcTypeDescriptions"
        : "_srcTypeChapters";

  return {
    _srcType: type,
    [fieldName]: {
      label: langLabel,
      srclang: lang,
      src: trimmed,
    },
  };
}

// Video/audio card → `_media` patch. A DAM file goes into mp4 (video) / mp3
// (audio); an external URL goes into `source` (+ `type` for YouTube/Vimeo).
// Preserves existing cc tracks (multilingual captions/descriptions/chapters)
// except for types being edited here (transcript, captions, descriptions, chapters).
export function buildMediaField(kind: "video" | "audio", media?: MediaData, originalMedia?: Record<string, unknown>): { _media: Record<string, unknown> } {
  const asset = media?.asset;
  const link = asset?.link || "";
  const external = !!asset?.external || (!!link && !isCourseAssetLink(link));
  const _media: Record<string, unknown> = normalizeLaerdalMedia({ poster: media?.poster?.link || "" });
  if (link) {
    if (external) {
      _media.source = link;
      _media.type = detectMediaType(link);
    } else if (kind === "audio") {
      _media.mp3 = link;
    } else {
      _media.mp4 = link;
    }
  }
  
  // Preserve existing tracks that aren't being edited, then add edited tracks
  const existingCc = Array.isArray((originalMedia as Record<string, unknown>)?.cc) 
    ? ((originalMedia as Record<string, unknown>).cc as Array<Record<string, unknown>>)
    : media?.originalTracks ?? [];
  
  const newTracks = [
    buildTranscriptTrack(media),
    buildNamedTrack("captions", media?.captionsSource || "", media?.language),
    buildNamedTrack("descriptions", media?.descriptionsSource || "", media?.language),
    buildNamedTrack("chapters", media?.chaptersSource || "", media?.language),
  ].filter((track): track is Record<string, unknown> => !!track);
  
  const handledTypes = ['transcript', 'captions', 'descriptions', 'chapters'];
  const tracks = [...existingCc];
  for (const type of handledTypes) {
    const selected = media?.originalTracks?.find((track) => String(track._srcType || '').toLowerCase() === type);
    const next = newTracks.find((track) => track._srcType === type);
    const identity = (track: Record<string, unknown>): string => {
      const fields = ['_srcAssetTranscript', '_transcriptInline', '_srcTypeCaption', '_srcTypeDescriptions', '_srcTypeChapters'];
      const settings = fields.map((key) => track[key] as Record<string, unknown> | undefined).find(Boolean) || {};
      const reference = selected ?? next;
      const selectedSettings = reference && fields.map((key) => reference[key] as Record<string, unknown> | undefined).find(Boolean);
      let language = selectedSettings?.srclang ? settings.srclang : selectedSettings?.label ? settings.label : settings.srclang ?? settings.label;
      if (language === undefined) {
        const source = settings.src ?? settings.inlineTranscriptBody;
        const selectedSource = selectedSettings?.src ?? selectedSettings?.inlineTranscriptBody;
        language = source === selectedSource ? media?.language || 'en' : source;
      }
      return JSON.stringify([track._id ?? null, language ?? null]);
    };
    let index = tracks.findIndex((track) => String(track._srcType || '').toLowerCase() === type &&
      (selected ? identity(track) === identity(selected) : media?.originalTracks === undefined));
    if (index < 0 && next && !selected) {
      index = tracks.findIndex((track) => String(track._srcType || '').toLowerCase() === type && identity(track) === identity(next));
    }
    if (!next) {
      if (index >= 0) tracks.splice(index, 1);
      continue;
    }
    const previous = index >= 0 ? tracks[index] : selected ?? {};
    const merged = { ...previous, ...next };
    for (const key of ['_srcAssetTranscript', '_transcriptInline', '_srcTypeCaption', '_srcTypeDescriptions', '_srcTypeChapters']) {
      if (!(key in next)) {
        if (type === 'transcript') delete merged[key];
        continue;
      }
      const settings = previous[key] as Record<string, unknown> | undefined;
      const edited = next[key] as Record<string, unknown>;
      merged[key] = { ...edited, ...settings, ...('src' in edited ? { src: edited.src } : {}),
        ...('inlineTranscriptBody' in edited ? { inlineTranscriptBody: edited.inlineTranscriptBody } : {}) };
    }
    // Keep an author's existing "how to add the transcript" choice — but only
    // while the source that choice points at still exists; otherwise a deleted
    // asset transcript would restore "asset" and hide the remaining inline text
    // (and the reverse), so the newly derived mode stays.
    const prevType = (previous._srcTypeTranscript as Record<string, unknown> | undefined)?._transcriptType;
    const prevSourceKey =
      prevType === 'asset' ? '_srcAssetTranscript' : prevType === 'transcriptInline' ? '_transcriptInline' : null;
    if (type === 'transcript' && prevSourceKey && merged._srcTypeTranscript && merged[prevSourceKey]) {
      merged._srcTypeTranscript = { ...(previous._srcTypeTranscript as object) };
    }
    if (index >= 0) tracks[index] = merged;
    else tracks.push(merged);
  }
  _media.cc = tracks;
  return { _media };
}

// ── Adapt component fields → card data (read-back) ───────────────────────────

interface GraphicShape {
  large?: string;
  small?: string;
  alt?: string;
}
interface MediaShape {
  mp4?: string;
  ogv?: string;
  webm?: string;
  mp3?: string;
  source?: string;
  type?: string;
  poster?: string;
  cc?: Array<Record<string, unknown>>;
}

function trackSrc(track: unknown, key: string): string {
  const obj = track && typeof track === "object" ? (track as Record<string, unknown>) : {};
  return typeof obj[key] === "string" ? (obj[key] as string) : "";
}

export function imageFromGraphic(graphic: GraphicShape | undefined, idByFilename: Record<string, string>): ImageData {
  const link = (graphic && (graphic.large || graphic.small)) || "";
  return {
    assetId: idByFilename[filenameFromLink(link)] || undefined,
    link,
    url: resolveAssetUrl(link, idByFilename),
    alt: (graphic && graphic.alt) || "",
    external: !!link && !isCourseAssetLink(link),
  };
}

// A laerdal-media component with only a poster (no video/audio/source) is an
// image; anything with a playable source is video/audio.
export function classifyLaerdalMedia(media: MediaShape | undefined): "image" | "video" | "audio" {
  const m = media || {};
  const hasVideo = !!(m.mp4 || m.webm || m.ogv);
  const hasAudio = !!m.mp3;
  const hasSource = !!m.source;
  if (!hasVideo && !hasAudio && !hasSource && m.poster) return "image";
  if (hasAudio && !hasVideo && !hasSource) return "audio";
  return "video";
}

// laerdal-media poster → image card data.
export function imageFromMediaPoster(media: MediaShape | undefined, idByFilename: Record<string, string>): ImageData {
  const link = (media && media.poster) || "";
  return {
    assetId: idByFilename[filenameFromLink(link)] || undefined,
    link,
    url: resolveAssetUrl(link, idByFilename),
    alt: "",
    external: !!link && !isCourseAssetLink(link),
  };
}

// Returns the card kind ('video' | 'audio') implied by which fields are set,
// plus the reconstructed MediaData.
export function mediaFromComponent(
  media: MediaShape | undefined,
  idByFilename: Record<string, string>
): { kind: "video" | "audio"; data: MediaData } {
  const m = media || {};
  const isAudio = !!m.mp3 && !m.mp4 && !m.webm && !m.ogv;
  const link = m.mp4 || m.webm || m.ogv || m.mp3 || m.source || "";
  const external = !!m.source && !m.mp4 && !m.mp3;
  const data = emptyMediaData();
  if (link) {
    data.asset = {
      assetId: idByFilename[filenameFromLink(link)] || undefined,
      link,
      url: resolveAssetUrl(link, idByFilename),
      external,
    };
  }
  if (m.poster) {
    data.poster = {
      assetId: idByFilename[filenameFromLink(m.poster)] || undefined,
      link: m.poster,
      url: resolveAssetUrl(m.poster, idByFilename),
    };
  }
  const tracks = Array.isArray(m.cc) ? m.cc : [];
  data.originalTracks = tracks;
  const seenTypes = new Set<string>();
  for (const rawTrack of tracks) {
    const track = rawTrack && typeof rawTrack === "object" ? (rawTrack as Record<string, unknown>) : {};
    const type = String(track._srcType || "").toLowerCase();
    if (seenTypes.has(type)) continue;
    seenTypes.add(type);
    if (type === "transcript") {
      const transcriptAsset =
        track._srcAssetTranscript && typeof track._srcAssetTranscript === "object"
          ? (track._srcAssetTranscript as Record<string, unknown>)
          : {};
      const transcriptInline =
        track._transcriptInline && typeof track._transcriptInline === "object"
          ? (track._transcriptInline as Record<string, unknown>)
          : {};
      data.transcriptSource = trackSrc(transcriptAsset, "src");
      data.transcriptText = trackSrc(transcriptInline, "inlineTranscriptBody");
      continue;
    }
    if (type === "captions") {
      data.captionsSource = trackSrc(track._srcTypeCaption, "src");
      continue;
    }
    if (type === "descriptions") {
      data.descriptionsSource = trackSrc(track._srcTypeDescriptions, "src");
      continue;
    }
    if (type === "chapters") {
      data.chaptersSource = trackSrc(track._srcTypeChapters, "src");
    }
  }
  data.sourceAssets = {};
  for (const key of MEDIA_SOURCE_KEYS) {
    const source = data[key];
    if (!source) continue;
    data.sourceAssets[key] = {
      link: source,
      url: resolveAssetUrl(source, idByFilename),
      assetId: idByFilename[filenameFromLink(source)] || undefined,
      external: !isCourseAssetLink(source),
    };
  }
  return { kind: isAudio ? "audio" : "video", data };
}
