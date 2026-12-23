// When a component is added with no Topic / Section / Content Group above it,
// the missing headings are created for it — the same behaviour the Page Editor
// has when a component is added (it builds the article/block around it).

type BlockLike = { type?: string; props?: { level?: number } };

export interface StructurePlan {
  /** Heading levels to create, in order (a subset of [1, 2, 3], always a tail: 1-3, 2-3 or 3). */
  levels: number[];
  /**
   * Index in the document before which the new headings go. Equal to
   * `anchorIndex + 1` when the anchor itself is the last heading (headings then
   * follow the anchor directly).
   */
  insertAt: number;
}

/**
 * Which structural headings are missing for content placed right after
 * `doc[anchorIndex]`.
 *
 * Walks the document top to bottom tracking the open Topic (H1), Section (H2)
 * and Content Group (H3): a heading closes every deeper level. The missing
 * levels are those from the first unopened one down to H3. The headings go
 * right after the last heading above the anchor, so any loose content between
 * that heading and the anchor falls under the new Content Group too.
 */
export function planMissingStructure(doc: BlockLike[], anchorIndex: number): StructurePlan | null {
  const open = [false, false, false]; // H1, H2, H3
  let lastHeading = -1;
  const end = Math.min(anchorIndex, doc.length - 1);
  for (let i = 0; i <= end; i += 1) {
    const b = doc[i];
    if (b?.type !== 'heading') continue;
    const level = Number(b.props?.level ?? 1);
    if (level > 3) continue; // H4+ is a component title, not structure
    lastHeading = i;
    open[level - 1] = true;
    for (let d = level; d < 3; d += 1) open[d] = false;
  }
  const first = open.findIndex((o) => !o);
  if (first === -1) return null;
  return { levels: [1, 2, 3].slice(first), insertAt: lastHeading + 1 };
}
