import { describe, expect, it } from 'vitest';
import { chooseSegments, classifyGrain, replaces, type Segment } from '../src/modules/retail/retail-segments';

describe('classifyGrain', () => {
  it('uses Amazon labels when the dates fit them', () => {
    expect(classifyGrain('Month', '2026-08-01', '2026-08-31')).toBe('month');
    expect(classifyGrain('Month', '2026-12-01', '2026-12-05')).toBe('month'); // month to date
    expect(classifyGrain('Quarter', '2026-07-01', '2026-09-30')).toBe('quarter');
    expect(classifyGrain('Week', '2026-11-29', '2026-12-05')).toBe('week');
    expect(classifyGrain('Day', '2026-12-05', '2026-12-05')).toBe('day');
    expect(classifyGrain('Year', '2026-01-01', '2026-12-05')).toBe('year');
  });
  it('lets the dates decide for Custom exports', () => {
    expect(classifyGrain('Custom', '2026-11-01', '2026-11-30')).toBe('month');
    expect(classifyGrain('Custom', '2026-01-01', '2026-12-05')).toBe('custom');
    expect(classifyGrain('Custom', '2026-01-01', '2026-12-31')).toBe('year');
    expect(classifyGrain('Custom', '2026-04-01', '2026-06-30')).toBe('quarter');
    expect(classifyGrain(undefined, '2026-02-01', '2026-02-28')).toBe('month');
  });
  it('ignores a label the dates contradict', () => {
    expect(classifyGrain('Month', '2026-08-15', '2026-09-14')).toBe('custom');
  });
});

describe('replaces', () => {
  const s = (grain: Segment['grain'], from: string, to: string) => ({ grain, from, to });
  it('only replaces the same report type', () => {
    expect(replaces(s('month', '2026-08-01', '2026-08-31'), s('custom', '2026-01-01', '2026-12-05'))).toBe(false);
    expect(replaces(s('month', '2026-08-01', '2026-08-31'), s('quarter', '2026-07-01', '2026-09-30'))).toBe(false);
    expect(replaces(s('month', '2026-12-01', '2026-12-31'), s('month', '2026-12-01', '2026-12-05'))).toBe(true);
  });
  it('custom only replaces custom with the same start', () => {
    expect(replaces(s('custom', '2026-01-01', '2026-12-20'), s('custom', '2026-01-01', '2026-12-05'))).toBe(true);
    expect(replaces(s('custom', '2026-12-02', '2026-12-05'), s('custom', '2026-01-01', '2026-12-05'))).toBe(false);
  });
});

describe('chooseSegments', () => {
  const seg = (id: number, grain: Segment['grain'], from: string, to: string): Segment => ({ id, grain, from, to });
  it('never picks overlapping files', () => {
    const picked = chooseSegments([seg(1, 'month', '2026-08-01', '2026-08-31'), seg(2, 'quarter', '2026-07-01', '2026-09-30')]);
    expect(picked.map(p => p.id)).toEqual([2]); // the quarter covers more days
  });
  it('prefers the fewest files when coverage ties (Amazon’s own total)', () => {
    const months = [seg(1, 'month', '2026-07-01', '2026-07-31'), seg(2, 'month', '2026-08-01', '2026-08-31'), seg(3, 'month', '2026-09-01', '2026-09-30')];
    expect(chooseSegments([...months, seg(4, 'quarter', '2026-07-01', '2026-09-30')]).map(p => p.id)).toEqual([4]);
  });
  it('combines files to maximise covered days', () => {
    const picked = chooseSegments([
      seg(1, 'month', '2026-08-01', '2026-08-31'), seg(2, 'day', '2026-09-01', '2026-09-01'),
      seg(3, 'week', '2026-08-30', '2026-09-05'), seg(4, 'month', '2026-07-01', '2026-07-31')
    ]);
    expect(picked.map(p => p.id).sort()).toEqual([1, 2, 4]);
  });
  it('handles no candidates', () => expect(chooseSegments([])).toEqual([]));
});
