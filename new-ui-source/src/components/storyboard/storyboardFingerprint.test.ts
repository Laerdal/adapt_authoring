import { describe, it, expect } from 'vitest';
import { structureFingerprint, chooseBootstrapSource } from './storyboardFingerprint';

const h = (id: string, level: number) => ({ id, type: 'heading', props: { level } });
const c = (id: string) => ({ id, type: 'sbComponent', props: {} });
const p = (id: string) => ({ id, type: 'paragraph', props: {} });

describe('structureFingerprint', () => {
  const base = [h('t', 1), h('s', 2), h('g', 3), c('c1'), c('c2')];
  it('is stable and ignores non-structural blocks', () => {
    expect(structureFingerprint(base)).toBe(structureFingerprint([...base, p('x')]));
  });
  it('detects a reorder with identical ids', () => {
    const moved = [h('t', 1), h('s', 2), h('g', 3), c('c2'), c('c1')];
    expect(structureFingerprint(moved)).not.toBe(structureFingerprint(base));
  });
  it('detects a re-level with identical ids', () => {
    const relevel = [h('t', 1), h('s', 2), h('g', 2), c('c1'), c('c2')];
    expect(structureFingerprint(relevel)).not.toBe(structureFingerprint(base));
  });
  it('detects add and delete', () => {
    expect(structureFingerprint([...base, c('c3')])).not.toBe(structureFingerprint(base));
    expect(structureFingerprint(base.slice(0, -1))).not.toBe(structureFingerprint(base));
  });
  it('walks nested children', () => {
    const nested = [{ ...h('t', 1), children: [c('c1')] }];
    expect(structureFingerprint(nested)).toBe(structureFingerprint([h('t', 1), c('c1')]));
  });
});

describe('chooseBootstrapSource', () => {
  it('uses the course when there is no saved draft or baseline', () => {
    expect(chooseBootstrapSource('a', null, 'a').choice).toBe('course');
    expect(chooseBootstrapSource('a', 'b', '').choice).toBe('course');
  });
  it('uses the course when the saved draft equals the baseline (e.g. after Generate)', () => {
    expect(chooseBootstrapSource('a', 'a', 'a')).toEqual({ choice: 'course', draftDiscarded: false });
  });
  it('keeps a pending draft while the course is still at the baseline', () => {
    expect(chooseBootstrapSource('a', 'b', 'a')).toEqual({ choice: 'saved', draftDiscarded: false });
  });
  it('lets the course win, and reports it, when the course moved since the draft', () => {
    expect(chooseBootstrapSource('c', 'b', 'a')).toEqual({ choice: 'course', draftDiscarded: true });
  });
  it('an unchanged snapshot never beats a course changed in the Editor', () => {
    expect(chooseBootstrapSource('c', 'a', 'a').choice).toBe('course');
  });
});
