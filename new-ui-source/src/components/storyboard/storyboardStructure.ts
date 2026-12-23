// When a component is added with no Topic / Section / Content Group above it,
// the missing headings are created for it — the same behaviour the Page Editor
// has when a component is added (it builds the article/block around it).

type BlockLike = { type?: string; props?: { level?: number } };

/** Headings to insert directly BEFORE an existing heading (a missing parent). */
export interface ParentInsert {
  /** Heading levels to create, in order. */
  levels: number[];
  /** Index of the existing heading they go in front of. */
  at: number;
}

export interface StructurePlan {
  /**
   * Missing parents of headings that already exist (e.g. an H3 sitting right
   * under an H1 with no Section): created before that heading, which is then
   * reused instead of adding a second group after it.
   */
  before: ParentInsert[];
  /**
   * Missing deepest levels (always a tail: 1-3, 2-3 or 3) for content that has
   * no open heading to sit under. `insertAt` is the index before which they go
   * — `anchorIndex + 1` when the anchor itself is the last heading.
   */
  tail?: { levels: number[]; insertAt: number };
}

/**
 * Which structural headings are missing for content placed right after
 * `doc[anchorIndex]`.
 *
 * Walks the document top to bottom tracking the open Topic (H1), Section (H2)
 * and Content Group (H3): a heading closes every deeper level. A missing level
 * that has an open level BELOW it is a missing parent: it goes before the
 * heading that opened that lower level. Missing levels below the deepest open
 * one are a tail, placed right after the last heading above the anchor so any
 * loose content between that heading and the anchor joins the new group.
 */
export function planMissingStructure(doc: BlockLike[], anchorIndex: number): StructurePlan | null {
  const openAt: Array<number | null> = [null, null, null]; // doc index that opened H1, H2, H3
  let lastHeading = -1;
  const end = Math.min(anchorIndex, doc.length - 1);
  for (let i = 0; i <= end; i += 1) {
    const b = doc[i];
    if (b?.type !== 'heading') continue;
    const level = Number(b.props?.level ?? 1);
    if (level > 3) continue; // H4+ is a component title, not structure
    lastHeading = i;
    openAt[level - 1] = i;
    for (let d = level; d < 3; d += 1) openAt[d] = null;
  }

  const missing = [1, 2, 3].filter((l) => openAt[l - 1] === null);
  if (!missing.length) return null;

  const before = new Map<number, number[]>();
  const tailLevels: number[] = [];
  for (const l of missing) {
    // The nearest open level below this one (its heading is the child).
    const child = [l + 1, l + 2].find((d) => d <= 3 && openAt[d - 1] !== null);
    if (child === undefined) {
      tailLevels.push(l);
    } else {
      const at = openAt[child - 1] as number;
      before.set(at, [...(before.get(at) ?? []), l]);
    }
  }

  const plan: StructurePlan = {
    before: [...before.entries()].map(([at, levels]) => ({ at, levels })).sort((a, b) => a.at - b.at),
  };
  if (tailLevels.length) plan.tail = { levels: tailLevels, insertAt: lastHeading + 1 };
  return plan;
}
