// Storyboard placeholder-title filtering.
//
// Adapt's content model.schema falls back to placeholder titles ("New Article
// Title", "New Block Title", "New Component Title", "New Menu/Page Title",
// "New Course Title") whenever a node is created without an explicit title,
// and the new UI's Course Structure panel seeds nodes with its own
// Topic/Section/Content Group terminology (see constants/structureDefaults).
// Those are scaffolding, not authored content — the Storyboard must not
// project them as if the author had typed them.
//
// The Storyboard editor's own historical seed content and the editor's input
// placeholders land in this same list so any legacy storyboard record that
// captured them as heading text is also cleaned up on load and on export.
//
// Kept in sync with plugins/content/storyboard/utils/documentConvert.js::
// DEFAULT_PLACEHOLDER_TITLES (the server-side export filter).

import {
  NEW_TOPIC_TITLE,
  NEW_SECTION_TITLE,
  NEW_CONTENT_GROUP_TITLE,
} from '@/constants/structureDefaults';

export const DEFAULT_SCHEMA_TITLES = new Set([
  // Backend model.schema defaults
  'New Article Title',
  'New Block Title',
  'New Component Title',
  'New Menu/Page Title',
  'New Course Title',
  'New Page Title',
  // New-UI structure terminology (Topic / Section / Content Group / Component)
  NEW_TOPIC_TITLE,
  NEW_SECTION_TITLE,
  NEW_CONTENT_GROUP_TITLE,
  'New Section',
  'New Content',
  // Editor input placeholders / historical seed text
  'Article Title',
  'Block Title',
  'Component title',
  'Component Title',
  'Section Title',
  'Page Title',
  'Topic Title',
  'Content Group Title',
]);

export function isDefaultSchemaTitle(text: string | undefined | null): boolean {
  const t = (text || '').trim();
  return !t || DEFAULT_SCHEMA_TITLES.has(t);
}

// The new UI's own saved structure defaults. These are real, persisted titles
// the author sees in Course Structure, the Editor and Preview, so the
// Storyboard shows them too instead of blanking them to "Untitled".
const SAVED_STRUCTURE_TITLES = new Set([NEW_TOPIC_TITLE, NEW_SECTION_TITLE, NEW_CONTENT_GROUP_TITLE]);

// Resolve the display label for a backend content node. Backend schema
// defaults (e.g. "New Article Title") are treated as "untitled" so they never
// surface in the storyboard document; the saved structure defaults above are
// kept so the Storyboard matches the rest of the app from the start.
export const storyboardLabel = (n: { displayTitle?: string; title?: string }): string => {
  const t = (n.displayTitle || n.title || '').trim();
  if (SAVED_STRUCTURE_TITLES.has(t)) return t;
  return DEFAULT_SCHEMA_TITLES.has(t) ? '' : t;
};

// Clear scaffolding text in saved snapshots while retaining heading identities
// and structural boundaries for generation. Non-heading blocks are unchanged.
export function stripPlaceholderHeadings(blocks: unknown[]): unknown[] {
  if (!Array.isArray(blocks)) return blocks;
  const inline = (content: unknown): string => {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .map((n) => (n && typeof (n as { text?: unknown }).text === 'string' ? (n as { text: string }).text : ''))
      .join('');
  };
  return blocks.map((b) => {
    if (!b || typeof b !== 'object') return b;
    const block = b as { type?: string; content?: unknown };
    if (block.type !== 'heading' || !isDefaultSchemaTitle(inline(block.content))) return b;
    return { ...block, content: '' };
  });
}
