// Structure fingerprint for "is there ungenerated structure?" decisions
// (ADAPT-3976 review). Id membership alone cannot tell a reorder or a re-level
// from "nothing changed", so the fingerprint covers ORDER and HIERARCHY:
// every structural block (headings, components, assessments) as
// `type[:level]:id`, in document order, depth first.

type BlockLike = {
  id?: string;
  type?: string;
  props?: { level?: number | string };
  children?: BlockLike[];
};

const STRUCTURAL = new Set(['heading', 'sbComponent', 'sbAssessment']);

function collect(blocks: BlockLike[] | undefined, out: string[]): void {
  for (const b of blocks ?? []) {
    if (b && b.type && STRUCTURAL.has(b.type)) {
      const level = b.type === 'heading' ? Number(b.props?.level ?? 1) : '';
      out.push(`${b.type}${level}:${b.id ?? ''}`);
    }
    if (b?.children?.length) collect(b.children, out);
  }
}

/** Short, stable digest of the document's structure (order + hierarchy). */
export function structureFingerprint(blocks: unknown[] | undefined): string {
  const tokens: string[] = [];
  collect(blocks as BlockLike[] | undefined, tokens);
  // FNV-1a 32-bit over the joined tokens, plus the count (cheap collision guard).
  let h = 0x811c9dc5;
  const s = tokens.join('|');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${tokens.length}:${h.toString(16)}`;
}

export type BootstrapChoice = 'course' | 'saved';

/**
 * Which document to open with.
 *  - `baseline` is the course fingerprint recorded when the saved draft was
 *    last persisted (Save) or generated (Generate / Replace).
 *  - The saved draft wins only when it holds ungenerated structure (it differs
 *    from the baseline) AND the course has not moved since (course still equals
 *    the baseline). If the course changed in the meantime (e.g. Editor
 *    additions) the course wins — `draftDiscarded` tells the caller to say so.
 */
export function chooseBootstrapSource(
  courseFp: string,
  savedFp: string | null,
  baseline: string
): { choice: BootstrapChoice; draftDiscarded: boolean } {
  if (!savedFp || !baseline) return { choice: 'course', draftDiscarded: false };
  const draftPending = savedFp !== baseline;
  if (!draftPending) return { choice: 'course', draftDiscarded: false };
  if (courseFp === baseline) return { choice: 'saved', draftDiscarded: false };
  return { choice: 'course', draftDiscarded: true };
}
