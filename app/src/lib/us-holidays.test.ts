import { describe, expect, it } from 'vitest';
import { getUpcomingUsHolidays, getUsFederalHolidays } from './us-holidays';

describe('us-holidays', () => {
  it('computes accurate floating US federal holidays for 2026', () => {
    const holidays = getUsFederalHolidays(2026);
    const byName = Object.fromEntries(holidays.map(h => [h.name, h.date]));

    expect(byName["New Year's Day"]).toBe('2026-01-01');
    expect(byName['Martin Luther King Jr. Day']).toBe('2026-01-19');
    expect(byName['Presidents Day']).toBe('2026-02-16');
    expect(byName['Memorial Day']).toBe('2026-05-25');
    expect(byName['Juneteenth']).toBe('2026-06-19');
    expect(byName['Independence Day']).toBe('2026-07-04');
    expect(byName['Labor Day']).toBe('2026-09-07');
    expect(byName['Veterans Day']).toBe('2026-11-11');
    expect(byName['Thanksgiving Day']).toBe('2026-11-26');
    expect(byName['Christmas Day']).toBe('2026-12-25');
  });

  it('handles year-boundary date windows cleanly', () => {
    const upcoming = getUpcomingUsHolidays('2026-12-24', '2027-01-02');
    expect(upcoming).toEqual([
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2027-01-01', name: "New Year's Day" }
    ]);
  });
});
