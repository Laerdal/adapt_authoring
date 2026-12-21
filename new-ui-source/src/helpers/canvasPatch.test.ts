import { describe, expect, it, vi } from 'vitest';
import {
  createAdaptCanvasHost,
  isCanvasPatchEnabled,
  onlyPatchableFieldsChanged,
  patchCanvasAfterSave,
  planCanvasPatch,
} from './canvasPatch';

const component = (over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({
  id: 'k1',
  type: 'Text',
  layout: 'full',
  classes: '',
  isVisible: true,
  showDisplayTitleInPreview: true,
  settings: { title: 'T', description: '<p>b</p>', instruction: '', subtitle: '', properties: { _isOptional: false, instruction: '' }, ...settings },
  ...over,
});

describe('onlyPatchableFieldsChanged', () => {
  it('true when only text fields change', () => {
    const next = component({ showDisplayTitleInPreview: false }, { title: 'New', description: '<p>x</p>', instruction: 'i', properties: { _isOptional: false, instruction: 'i' } });
    expect(onlyPatchableFieldsChanged(component(), next)).toBe(true);
  });

  it.each([
    ['layout', { layout: 'left' }, {}],
    ['classes', { classes: 'x' }, {}],
    ['visibility', { isVisible: false }, {}],
    ['a structural property', {}, { properties: { _isOptional: true, instruction: '' } }],
  ])('false when %s changes (needs a reload)', (_label, topLevel, settings) => {
    expect(onlyPatchableFieldsChanged(component(), component(topLevel, settings))).toBe(false);
  });
});

describe('planCanvasPatch', () => {
  const base = () => ({
    enabled: true,
    savedKeys: ['component:k1'],
    hasStructureDraft: false,
    assetMappingChanges: 0,
    pendingExtensionDisables: 0,
    findPrevious: () => component(),
    findCurrent: () => component({}, { description: '<p>changed</p>' }),
  });

  it('returns the ids to patch for a plain text edit', () => {
    expect(planCanvasPatch(base())).toEqual(['k1']);
  });

  it.each([
    ['kill switch off', { enabled: false }],
    ['a structure draft', { hasStructureDraft: true }],
    ['asset mapping changes', { assetMappingChanges: 2 }],
    ['pending extension disables', { pendingExtensionDisables: 1 }],
    ['a topic was saved (Handlebars view)', { savedKeys: ['topic:p1'] }],
    ['a section was saved', { savedKeys: ['component:k1', 'section:s1'] }],
    ['no saved keys', { savedKeys: [] }],
    ['a node cannot be found', { findCurrent: () => undefined }],
    ['a non-text field changed', { findCurrent: () => component({ layout: 'right' }) }],
  ])('returns null (reload) for %s', (_label, over) => {
    expect(planCanvasPatch({ ...base(), ...over })).toBeNull();
  });
});

function fakeFrame(adapt: unknown) {
  return { contentWindow: { require: () => adapt } } as unknown as HTMLIFrameElement;
}

function fakeAdapt(models: Record<string, { jsx?: boolean; throws?: boolean }>) {
  const sets: Array<[string, Record<string, unknown>]> = [];
  const adapt = {
    data: {
      hasId: (id: string) => id in models,
      findById: (id: string) => ({ set: (attrs: Record<string, unknown>) => sets.push([id, attrs]) }),
      findViewByModelId: (id: string) => {
        if (models[id].throws) throw new Error('no view');
        return models[id].jsx === undefined ? undefined : { isJSX: models[id].jsx };
      },
    },
  };
  return { adapt, sets };
}

const node = (id: string, over: Record<string, unknown> = {}) => ({ _id: id, _type: 'component', _component: 'text', body: '<p>new</p>', title: 'T', _layout: 'full', _isOptional: true, ...over });

describe('createAdaptCanvasHost', () => {
  it('applies ONLY the allowlisted text fields, never structural or runtime ones', () => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: true } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1')])).toBe(true);
    expect(sets).toEqual([['k1', { title: 'T', displayTitle: undefined, body: '<p>new</p>', instruction: undefined, subtitle: undefined }]]);
  });

  it('CLEARS an allowlisted field the server no longer has (old text must not stay on the canvas)', () => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: true } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1', { instruction: undefined })])).toBe(true);
    expect(sets[0][1]).toHaveProperty('instruction', undefined);
    expect(Object.keys(sets[0][1])).toContain('instruction');
  });

  it('refuses a node whose allowlisted field is not plain text (shape differs from what was proven)', () => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: true } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1', { body: { nested: true } })])).toBe(false);
    expect(sets).toHaveLength(0);
  });

  it('applies to a model whose page is not rendered (no view yet)', () => {
    const { adapt, sets } = fakeAdapt({ k1: { throws: true } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1')])).toBe(true);
    expect(sets).toHaveLength(1);
  });

  it('refuses a Handlebars view (it would silently ignore the change)', () => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: false } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1')])).toBe(false);
    expect(sets).toHaveLength(0);
  });

  it.each([
    ['a component type outside the allowlist', node('k1', { _component: 'mcq' })],
    ['a non-component node', node('k1', { _type: 'block' })],
    ['a node the canvas does not know', node('zzz')],
  ])('refuses %s', (_label, n) => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: true } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([n])).toBe(false);
    expect(sets).toHaveLength(0);
  });

  it('is atomic: one refused node means NOTHING is applied', () => {
    const { adapt, sets } = fakeAdapt({ k1: { jsx: true }, k2: { jsx: false } });
    expect(createAdaptCanvasHost(fakeFrame(adapt)).applyNodes([node('k1'), node('k2')])).toBe(false);
    expect(sets).toHaveLength(0);
  });

  it('refuses when the framework is unreachable', () => {
    expect(createAdaptCanvasHost(null).applyNodes([node('k1')])).toBe(false);
    expect(createAdaptCanvasHost(fakeFrame(undefined)).applyNodes([node('k1')])).toBe(false);
    expect(createAdaptCanvasHost(fakeFrame({ data: {} })).applyNodes([node('k1')])).toBe(false);
  });
});

describe('patchCanvasAfterSave', () => {
  const host = (result = true) => ({ applyNodes: vi.fn(() => result) });

  it('fetches fresh nodes and applies them', async () => {
    const h = host();
    const fetchNodes = vi.fn(async () => [node('k1')]);
    expect(await patchCanvasAfterSave({ ids: ['k1'], host: h, fetchNodes })).toBe(true);
    expect(fetchNodes).toHaveBeenCalledWith(['k1']);
    expect(h.applyNodes).toHaveBeenCalledOnce();
  });

  it('falls back (false) when the fetch fails', async () => {
    const h = host();
    expect(await patchCanvasAfterSave({ ids: ['k1'], host: h, fetchNodes: async () => { throw new Error('500'); } })).toBe(false);
    expect(h.applyNodes).not.toHaveBeenCalled();
  });

  it('falls back when a requested node is missing from the response', async () => {
    const h = host();
    expect(await patchCanvasAfterSave({ ids: ['k1', 'k2'], host: h, fetchNodes: async () => [node('k1')] })).toBe(false);
    expect(h.applyNodes).not.toHaveBeenCalled();
  });

  it('falls back when there is no host or nothing to patch', async () => {
    expect(await patchCanvasAfterSave({ ids: ['k1'], host: null, fetchNodes: async () => [] })).toBe(false);
    expect(await patchCanvasAfterSave({ ids: [], host: host(), fetchNodes: async () => [] })).toBe(false);
  });

  it('reports the host refusal so the caller reloads', async () => {
    expect(await patchCanvasAfterSave({ ids: ['k1'], host: host(false), fetchNodes: async () => [node('k1')] })).toBe(false);
  });

  it('an older in-flight patch never overwrites a newer one', async () => {
    const h = host();
    let release!: (n: Array<Record<string, unknown>>) => void;
    const slow = patchCanvasAfterSave({ ids: ['k1'], host: h, fetchNodes: () => new Promise((resolve) => { release = resolve; }) });
    const fast = await patchCanvasAfterSave({ ids: ['k1'], host: h, fetchNodes: async () => [node('k1', { body: 'newer' })] });
    release([node('k1', { body: 'older' })]);
    expect(fast).toBe(true);
    expect(await slow).toBe(false);
    expect(h.applyNodes).toHaveBeenCalledTimes(1);
  });
});

describe('isCanvasPatchEnabled (kill switch)', () => {
  it('is on by default and off only when explicitly set to "off"', () => {
    expect(isCanvasPatchEnabled({ getItem: () => null })).toBe(true);
    expect(isCanvasPatchEnabled({ getItem: () => 'on' })).toBe(true);
    expect(isCanvasPatchEnabled({ getItem: () => 'off' })).toBe(false);
    expect(isCanvasPatchEnabled({ getItem: () => { throw new Error('blocked'); } })).toBe(true);
  });
});
