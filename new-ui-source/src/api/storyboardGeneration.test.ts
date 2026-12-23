import { describe, it, expect } from 'vitest';
import {
  enforceMaxComponentsPerBlock,
  isEmptyMediaCard,
  MAX_COMPONENTS_PER_BLOCK,
  pruneEmptyContainers,
  validateStoryboardHierarchy,
  type GenTopic,
  type GenComponent,
  type ContentNode,
} from './storyboardGeneration';

function makeComponent(n: number): GenComponent {
  return { componentKey: 'text', title: `Comp ${n}`, body: '' };
}

function makeTreeWithOverflow(componentCount: number, sectionExistingId = 'section-1', groupExistingId = 'group-1'): GenTopic[] {
  return [
    {
      title: 'Topic',
      sections: [
        {
          existingId: sectionExistingId,
          title: 'Section',
          groups: [
            {
              existingId: groupExistingId,
              title: 'Group',
              components: Array.from({ length: componentCount }, (_, i) => makeComponent(i + 1)),
            },
          ],
        },
      ],
    },
  ];
}

describe('enforceMaxComponentsPerBlock', () => {
  it('leaves a group with <=2 components untouched (two sit side by side)', () => {
    for (const n of [1, 2]) {
      const tree = makeTreeWithOverflow(n);
      enforceMaxComponentsPerBlock(tree);
      expect(tree[0].sections[0].groups.length).toBe(1);
      expect(tree[0].sections[0].groups[0].components.length).toBe(n);
    }
  });

  it('allows exactly two components per block', () => {
    expect(MAX_COMPONENTS_PER_BLOCK).toBe(2);
  });

  it('splits overflow into continuation groups with no existingId when no matching prior block exists (fresh create — unchanged behavior)', () => {
    const tree = makeTreeWithOverflow(5);
    enforceMaxComponentsPerBlock(tree, []);
    const groups = tree[0].sections[0].groups;
    expect(groups.map((g) => g.components.length)).toEqual([2, 2, 1]); // two per block
    expect(groups[0].existingId).toBe('group-1');
    expect(groups[1].existingId).toBeUndefined();
    expect(groups[2].existingId).toBeUndefined();
  });

  it('reuses a previous run\'s continuation block instead of creating a new one (the duplicate-block fix)', () => {
    const tree = makeTreeWithOverflow(5);
    const existingBlocks: ContentNode[] = [
      { _id: 'group-1', _parentId: 'section-1', title: 'Group', _sortOrder: 1 },
      { _id: 'continuation-A', _parentId: 'section-1', title: 'Group', _sortOrder: 2 },
      { _id: 'continuation-B', _parentId: 'section-1', title: 'Group', _sortOrder: 3 },
    ];
    enforceMaxComponentsPerBlock(tree, existingBlocks);
    const groups = tree[0].sections[0].groups;
    expect(groups.length).toBe(3);
    expect(groups[0].existingId).toBe('group-1');
    expect(groups[1].existingId).toBe('continuation-A');
    expect(groups[2].existingId).toBe('continuation-B');
  });

  it('only reuses as many continuations as exist, creating fresh ones for any additional overflow', () => {
    const tree = makeTreeWithOverflow(7); // needs 4 groups total (2+2+2+1)
    const existingBlocks: ContentNode[] = [
      { _id: 'group-1', _parentId: 'section-1', title: 'Group', _sortOrder: 1 },
      { _id: 'continuation-A', _parentId: 'section-1', title: 'Group', _sortOrder: 2 },
    ];
    enforceMaxComponentsPerBlock(tree, existingBlocks);
    const groups = tree[0].sections[0].groups;
    expect(groups.length).toBe(4);
    expect(groups[1].existingId).toBe('continuation-A');
    expect(groups[2].existingId).toBeUndefined(); // no 3rd candidate available — fresh create
    expect(groups[3].existingId).toBeUndefined();
  });

  it('never matches a continuation block from a different parent section (title collision across sections)', () => {
    const tree = makeTreeWithOverflow(3); // 2 + 1 -> one continuation block
    const existingBlocks: ContentNode[] = [
      { _id: 'group-1', _parentId: 'section-1', title: 'Group', _sortOrder: 1 },
      { _id: 'unrelated', _parentId: 'some-other-section', title: 'Group', _sortOrder: 2 },
    ];
    enforceMaxComponentsPerBlock(tree, existingBlocks);
    const groups = tree[0].sections[0].groups;
    expect(groups[1].existingId).toBeUndefined();
  });
});

describe('pruneEmptyContainers', () => {
  it('removes a Topic whose only Section has an empty Content Group (heading-only doc, no real content)', () => {
    const tree: GenTopic[] = [
      { title: 'Topic', sections: [{ title: 'Section', groups: [{ title: 'Group', components: [] }] }] },
    ];
    pruneEmptyContainers(tree);
    expect(tree.length).toBe(0);
  });

  it('removes only the empty Section, keeping a sibling Section with real content', () => {
    const tree: GenTopic[] = [
      {
        title: 'Topic',
        sections: [
          { title: 'Empty Section', groups: [{ title: 'Group', components: [] }] },
          { title: 'Real Section', groups: [{ title: 'Group', components: [makeComponent(1)] }] },
        ],
      },
    ];
    pruneEmptyContainers(tree);
    expect(tree.length).toBe(1);
    expect(tree[0].sections.length).toBe(1);
    expect(tree[0].sections[0].title).toBe('Real Section');
  });

  it('leaves a fully-populated tree untouched', () => {
    const tree = makeTreeWithOverflow(1);
    pruneEmptyContainers(tree);
    expect(tree.length).toBe(1);
    expect(tree[0].sections[0].groups[0].components.length).toBe(1);
  });
});

describe('validateStoryboardHierarchy', () => {
  it('accepts a valid Topic → Section → Content Group → Component flow', () => {
    const doc = [
      { id: 't1', type: 'heading', props: { level: 1 }, content: [{ text: 'Topic' }] },
      { id: 's1', type: 'heading', props: { level: 2 }, content: [{ text: 'Section' }] },
      { id: 'g1', type: 'heading', props: { level: 3 }, content: [{ text: 'Group' }] },
      { id: 'c1', type: 'heading', props: { level: 4 }, content: [{ text: 'Component' }] },
    ];

    expect(validateStoryboardHierarchy(doc)).toEqual([]);
  });

  it('reports invalid jumps and missing parents in the hierarchy', () => {
    const doc = [
      { id: 's1', type: 'heading', props: { level: 2 }, content: [{ text: 'Section without Topic' }] },
      { id: 'g1', type: 'heading', props: { level: 3 }, content: [{ text: 'Group without Section' }] },
      { id: 'c1', type: 'heading', props: { level: 4 }, content: [{ text: 'Component without Group' }] },
    ];

    const issues = validateStoryboardHierarchy(doc);
    expect(issues.some((issue) => issue.includes('H2'))).toBe(true);
    expect(issues.some((issue) => issue.includes('H3'))).toBe(true);
    expect(issues.some((issue) => issue.includes('H4'))).toBe(true);
  });
});

describe('isEmptyMediaCard (keep Page Editor defaults for untouched new media cards)', () => {
  it('is empty for an image/video/audio card with nothing chosen', () => {
    expect(isEmptyMediaCard({ pendingKind: 'image', pendingImage: { link: '', alt: '' } })).toBe(true);
    expect(isEmptyMediaCard({ pendingKind: 'video' })).toBe(true);
  });
  it('is not empty once a picture, video, poster or transcript is set', () => {
    expect(isEmptyMediaCard({ pendingKind: 'image', pendingImage: { link: 'course/assets/a.png', alt: '' } })).toBe(false);
    expect(isEmptyMediaCard({ pendingKind: 'video', pendingMedia: { asset: { link: 'x.mp4' } } as never })).toBe(false);
    expect(isEmptyMediaCard({ pendingKind: 'video', pendingMedia: { transcriptText: 'hi' } as never })).toBe(false);
  });
  it('never applies to other kinds', () => {
    expect(isEmptyMediaCard({ pendingKind: 'groupedContent' })).toBe(false);
  });
});
