export interface UsHoliday {
  date: string; // YYYY-MM-DD
  name: string;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

const toIsoDate = (year: number, month: number, day: number): string =>
  `${year}-${pad2(month)}-${pad2(day)}`;

/** Return the Nth weekday (1-indexed, weekday 0=Sun..6=Sat) of a given year/month (1-12). */
const nthWeekdayOfMonth = (year: number, month: number, weekday: number, nth: number): number => {
  const firstDayOfWeek = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDayOfWeek + 7) % 7;
  return 1 + offset + (nth - 1) * 7;
};

/** Return the last weekday (0=Sun..6=Sat) of a given year/month (1-12). */
const lastWeekdayOfMonth = (year: number, month: number, weekday: number): number => {
  const lastDate = new Date(Date.UTC(year, month, 0));
  const lastDay = lastDate.getUTCDate();
  const lastDayOfWeek = lastDate.getUTCDay();
  const offset = (lastDayOfWeek - weekday + 7) % 7;
  return lastDay - offset;
};

/**
 * Compute official US federal holidays for a calendar year.
 * Pure, deterministic, and server-side — avoids runtime third-party API calls.
 */
export function getUsFederalHolidays(year: number): UsHoliday[] {
  return [
    { date: toIsoDate(year, 1, 1), name: "New Year's Day" },
    {
      date: toIsoDate(year, 1, nthWeekdayOfMonth(year, 1, 1, 3)),
      name: 'Martin Luther King Jr. Day'
    },
    { date: toIsoDate(year, 2, nthWeekdayOfMonth(year, 2, 1, 3)), name: 'Presidents Day' },
    { date: toIsoDate(year, 5, lastWeekdayOfMonth(year, 5, 1)), name: 'Memorial Day' },
    { date: toIsoDate(year, 6, 19), name: 'Juneteenth' },
    { date: toIsoDate(year, 7, 4), name: 'Independence Day' },
    { date: toIsoDate(year, 9, nthWeekdayOfMonth(year, 9, 1, 1)), name: 'Labor Day' },
    {
      date: toIsoDate(year, 10, nthWeekdayOfMonth(year, 10, 1, 2)),
      name: 'Indigenous Peoples / Columbus Day'
    },
    { date: toIsoDate(year, 11, 11), name: 'Veterans Day' },
    { date: toIsoDate(year, 11, nthWeekdayOfMonth(year, 11, 4, 4)), name: 'Thanksgiving Day' },
    { date: toIsoDate(year, 12, 25), name: 'Christmas Day' }
  ];
}

/** Return US federal holidays whose YYYY-MM-DD falls inclusively between startDate and endDate. */
export function getUpcomingUsHolidays(startDate: string, endDate: string): UsHoliday[] {
  const startYear = Number.parseInt(startDate.slice(0, 4), 10);
  const endYear = Number.parseInt(endDate.slice(0, 4), 10);
  if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) {
    return [];
  }

  const holidays: UsHoliday[] = [];
  for (let year = startYear; year <= endYear; year += 1) {
    holidays.push(...getUsFederalHolidays(year));
  }

  return holidays.filter(h => h.date >= startDate && h.date <= endDate);
}
