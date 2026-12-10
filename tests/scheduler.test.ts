import { describe, expect, it } from 'vitest';
import { isDue, istDate } from '../src/modules/scheduler/scheduler';
import { restatementWindow } from '../src/modules/scheduler/jobs';

const at = (iso: string) => new Date(iso);

describe('isDue', () => {
  const every30 = { everyMinutes: 30 };
  it('interval job: never run → due; recent → not due; after interval → due', () => {
    expect(isDue(every30, null, null, false, at('2026-12-07T10:00:00Z'))).toBe(true);
    expect(isDue(every30, at('2026-12-07T09:50:00Z'), null, false, at('2026-12-07T10:00:00Z'))).toBe(false);
    expect(isDue(every30, at('2026-12-07T09:30:10Z'), null, false, at('2026-12-07T10:00:00Z'))).toBe(true); // within tick slack
  });
  it('failure back-off blocks immediate retry', () => {
    expect(isDue(every30, null, at('2026-12-07T09:55:00Z'), true, at('2026-12-07T10:00:00Z'))).toBe(false);
    expect(isDue(every30, null, at('2026-12-07T09:45:00Z'), true, at('2026-12-07T10:00:00Z'))).toBe(true);
  });
  it('daily job runs once per IST day, only after its hour', () => {
    const d = { daily: { atIstHour: 3 } };
    expect(isDue(d, null, null, false, at('2026-12-06T21:00:00Z'))).toBe(false);           // 02:30 IST on 7 Dec
    expect(isDue(d, null, null, false, at('2026-12-06T21:45:00Z'))).toBe(true);            // 03:15 IST
    expect(isDue(d, at('2026-12-06T21:46:00Z'), null, false, at('2026-12-07T15:00:00Z'))).toBe(false); // already ran today
    expect(isDue(d, at('2026-12-06T21:46:00Z'), null, false, at('2026-12-07T22:00:00Z'))).toBe(true);  // next IST day
  });
});

describe('IST windows', () => {
  it('istDate crosses midnight at 18:30 UTC', () => {
    expect(istDate(at('2026-12-06T18:29:00Z'))).toBe('2026-12-06');
    expect(istDate(at('2026-12-06T18:31:00Z'))).toBe('2026-12-07');
  });
  it('restatement covers the 14 days ending yesterday (IST)', () => {
    expect(restatementWindow(at('2026-12-06T21:45:00Z'))).toEqual({ start: '2026-11-23', end: '2026-12-06' });
  });
});
