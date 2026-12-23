import { describe, expect, it } from 'vitest';
import { planMissingStructure } from './storyboardStructure';

const h = (level: number) => ({ type: 'heading', props: { level } });
const card = { type: 'sbComponent', props: {} };

describe('planMissingStructure', () => {
  it('creates the whole Topic > Section > Content Group when there is nothing above', () => {
    expect(planMissingStructure([{ type: 'paragraph' }], 0)).toEqual({ before: [], tail: { levels: [1, 2, 3], insertAt: 0 } });
    expect(planMissingStructure([], 0)).toEqual({ before: [], tail: { levels: [1, 2, 3], insertAt: 0 } });
  });

  it('creates only the Content Group under an existing Topic and Section', () => {
    expect(planMissingStructure([h(1), h(2)], 1)).toEqual({ before: [], tail: { levels: [3], insertAt: 2 } });
  });

  it('creates Section and Content Group under a bare Topic', () => {
    expect(planMissingStructure([h(1), card], 1)).toEqual({ before: [], tail: { levels: [2, 3], insertAt: 1 } });
  });

  it('needs nothing when all three levels are open', () => {
    expect(planMissingStructure([h(1), h(2), h(3), card], 3)).toBeNull();
  });

  it('a new Section closes the previous Content Group', () => {
    expect(planMissingStructure([h(1), h(2), h(3), card, h(2)], 4)).toEqual({ before: [], tail: { levels: [3], insertAt: 5 } });
  });

  it('puts the headings before loose content between the last heading and the anchor', () => {
    expect(planMissingStructure([h(1), h(2), card, card], 3)).toEqual({ before: [], tail: { levels: [3], insertAt: 2 } });
  });

  it('ignores H4 component titles', () => {
    expect(planMissingStructure([h(1), h(2), h(4)], 2)).toEqual({ before: [], tail: { levels: [3], insertAt: 2 } });
  });

  // Review: H1 Topic followed directly by an H3 Group used to produce
  // H1 > H3 > H2 > H3 — the original H3 stayed without a Section.
  it('inserts the missing Section BEFORE an existing Content Group and reuses that group', () => {
    expect(planMissingStructure([h(1), h(3), card], 2)).toEqual({ before: [{ levels: [2], at: 1 }] });
  });

  it('inserts a missing Topic and Section before a lone Content Group', () => {
    expect(planMissingStructure([h(3), card], 1)).toEqual({ before: [{ levels: [1, 2], at: 0 }] });
  });

  it('inserts a missing Topic before an existing Section', () => {
    expect(planMissingStructure([h(2), h(3), card], 2)).toEqual({ before: [{ levels: [1], at: 0 }] });
  });

  it('combines a missing parent and a missing tail', () => {
    expect(planMissingStructure([h(2), card], 1)).toEqual({
      before: [{ levels: [1], at: 0 }],
      tail: { levels: [3], insertAt: 1 },
    });
  });
});
