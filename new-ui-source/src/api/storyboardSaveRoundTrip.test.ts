// @vitest-environment jsdom
// ADAPT-3976 regression: a Matching card's question body must survive
// Save + reload instead of being replaced by its title.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGet = vi.fn();
const mockPut = vi.fn();
const mockPost = vi.fn();
const mockDelete = vi.fn();

vi.mock('./client', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    put: (...a: unknown[]) => mockPut(...a),
    post: (...a: unknown[]) => mockPost(...a),
    delete: (...a: unknown[]) => mockDelete(...a),
  },
}));

import { getCourseStoryboardBlocks } from './adaptAuthoring';

const topic = { _id: 'topic-1', _courseId: 'course-1', _type: 'page', _parentId: 'course-1', title: 'Topic', _sortOrder: 1 };
const section = { _id: 'section-1', _parentId: 'topic-1', title: 'Section', _sortOrder: 1 };

function mockCourse(blocks: unknown[], components: unknown[]) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/componenttype')) return Promise.resolve([{ _id: 'ct-1', component: 'graphic', displayName: 'Graphic' }]);
    if (url.includes('/content/contentobject')) return Promise.resolve([topic]);
    if (url.includes('/content/article')) return Promise.resolve([section]);
    if (url.includes('/content/block')) return Promise.resolve(blocks);
    if (url.includes('/content/component')) return Promise.resolve(components);
    return Promise.resolve([]);
  });
}

beforeEach(() => {
  [mockGet, mockPut, mockPost, mockDelete].forEach((m) => m.mockReset());
  mockPut.mockResolvedValue({});
  mockDelete.mockResolvedValue({});
});

describe('Matching card read-back', () => {
  it('keeps the question body and the title separate after reload', async () => {
    mockCourse(
      [{ _id: 'g1', _parentId: 'section-1', title: 'G1', _sortOrder: 1 }],
      [{
        _id: 'm1',
        _parentId: 'g1',
        _component: 'matching',
        title: 'Match the ABCDE letters',
        displayTitle: 'Match the ABCDE letters',
        body: '<p>Match each letter to its meaning.</p>',
        properties: { _items: [{ text: 'A stands for', _options: [{ text: 'Airway', _isCorrect: true }] }] },
      }]
    );
    const blocks = (await getCourseStoryboardBlocks('course-1')) as Array<{ type: string; props: { title?: string; data?: string } }>;
    const card = blocks.find((b) => b.type === 'sbAssessment');
    expect(card).toBeDefined();
    expect(JSON.parse(card!.props.data!).question).toBe('<p>Match each letter to its meaning.</p>');
    expect(card!.props.title).toBe('Match the ABCDE letters');
  });
});
