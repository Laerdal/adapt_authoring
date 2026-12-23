import { describe, expect, it } from 'vitest';
import { planMissingStructure } from './storyboardStructure';

const h = (level: number) => ({ type: 'heading', props: { level } });
const card = { type: 'sbComponent', props: {} };

describe('planMissingStructure', () => {
  it('creates the whole Topic > Section > Content Group when there is nothing above', () => {
    expect(planMissingStructure([{ type: 'paragraph' }], 0)).toEqual({ levels: [1, 2, 3], insertAt: 0 });
    expect(planMissingStructure([], 0)).toEqual({ levels: [1, 2, 3], insertAt: 0 });
  });

  it('creates only the Content Group under an existing Topic and Section', () => {
    expect(planMissingStructure([h(1), h(2)], 1)).toEqual({ levels: [3], insertAt: 2 });
  });

  it('creates Section and Content Group under a bare Topic', () => {
    expect(planMissingStructure([h(1), card], 1)).toEqual({ levels: [2, 3], insertAt: 1 });
  });

  it('needs nothing when all three levels are open', () => {
    expect(planMissingStructure([h(1), h(2), h(3), card], 3)).toBeNull();
  });

  it('a new Section closes the previous Content Group', () => {
    expect(planMissingStructure([h(1), h(2), h(3), card, h(2)], 4)).toEqual({ levels: [3], insertAt: 5 });
  });

  it('puts the headings before loose content between the last heading and the anchor', () => {
    expect(planMissingStructure([h(1), h(2), card, card], 3)).toEqual({ levels: [3], insertAt: 2 });
  });

  it('ignores H4 component titles', () => {
    expect(planMissingStructure([h(1), h(2), h(4)], 2)).toEqual({ levels: [3], insertAt: 2 });
  });
});
