// Studio-only display naming for plugin schema text.
//
// The Adapt framework (and the plugin schemas shared with the classic authoring
// tool) call the course hierarchy "page", "article" and "block". Studio calls the same
// levels "Topic", "Section" and "Content Group". Rather than editing every schema (which
// is shared with classic and overwritten on plugin updates), the Studio API
// client runs schema responses through relabelSchemaForStudio() once, so every
// help text / title / legend rendered anywhere in Studio uses Studio's names.
//
// Display text ONLY: just the string values of DISPLAY_KEYS are rewritten.
// Property keys, `name`, `default`, `val`, enum/option values and everything
// that is saved or matched on stay exactly as the schema defines them.

const DISPLAY_KEYS = new Set(["help", "helpText", "helptext", "title", "legend", "label"]);

// Endpoints that return plugin/schema metadata only (never user-authored course content).
const SCHEMA_ENDPOINT = /^\/api\/(content\/schema|componenttype|extensiontype|themetype|menutype)(?=[/?]|$)/;

// "page"/"article"/"block" as a whole word -> "topic"/"section"/"content group".
// Skipped on purpose (left exactly as the schema has them):
//  - text Studio already pairs, e.g. "Topic (Page)", "Section (Article)", "Content Group (Block)";
//  - identifiers / code-ish text: _blocks, .block, article-reveal, router:page, `block`;
//  - the "Article Reveal" and "Page Level Progress" extension names;
//  - "Pages:"-style quoted learner labels, and the Results/menu/feedback *page* features (see KEEP_PAGE_AFTER).
const OLD_NAME = /(?<![\w./#`:]|(?:topic|section|content group)s?\s*\()(?:(an?)(\s+))?(pages?|articles?|blocks?)\b(?!:)(?!(?:\s|-)+reveal\b)(?!\s+level\s+progress\b)(?!\s*\((?:topic|section|content group)s?\))/gi;

// "Results page", "result page", "menu page", "submenu page", "feedback page" are different features, not topics.
const KEEP_PAGE_AFTER = /\b(?:results?(?:\s+total)?|menu|submenu|feedback)\s+$/i;
// "page tabs" in the favicon help is the browser's tab, not a topic.
const KEEP_PAGE_BEFORE = /^\s+tabs?\b/i;

const NEW_NAME: Record<string, string> = { page: "topic", article: "section", block: "content group" };

function matchCase(source: string, replacement: string): string {
  if (source.length > 1 && source === source.toUpperCase()) return replacement.toUpperCase();
  if (source[0] === source[0].toUpperCase()) {
    // "Block" -> "Content Group", "Article" -> "Section", "Page" -> "Topic"
    return replacement.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return replacement;
}

export function relabelStudioText(text: string): string {
  return text.replace(
    OLD_NAME,
    (match: string, indefinite: string | undefined, space: string | undefined, word: string, offset: number) => {
      const lower = word.toLowerCase();
      const singular = lower.endsWith("s") ? lower.slice(0, -1) : lower;
      if (singular === "page" && (KEEP_PAGE_AFTER.test(text.slice(0, offset)) || KEEP_PAGE_BEFORE.test(text.slice(offset + match.length)))) return match;
      const base = NEW_NAME[singular];
      const replacement = matchCase(word, lower.endsWith("s") ? `${base}s` : base);
      // "an article" -> "a section"; "a block" -> "a content group" (all new names start with a consonant).
      if (indefinite) return `${indefinite[0]}${space ?? " "}${replacement}`;
      return replacement;
    }
  );
}

function walk(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(walk);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (typeof value === "string") {
      // A select option without a separate `val` uses its label AS the saved value (see
      // behaviourFieldOptionPairs), so that label is functional and must never be renamed.
      const isValueLabel = key === "label" && !("val" in record);
      if (DISPLAY_KEYS.has(key) && !isValueLabel) record[key] = relabelStudioText(value);
    } else {
      walk(value);
    }
  }
}

export function isSchemaEndpoint(endpoint: string): boolean {
  return SCHEMA_ENDPOINT.test(endpoint);
}

/** Rewrites display text in place and returns the same object. */
export function relabelSchemaForStudio<T>(data: T): T {
  walk(data);
  return data;
}
