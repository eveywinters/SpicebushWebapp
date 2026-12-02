export type CampModeOverride = 'auto' | 'on' | 'off' | 'prep';

export interface CampModeSettings {
  override: CampModeOverride;
  startAt: string;
  endAt: string;
  timezone: string;
  promotionsEnabled: boolean;
}

export interface CampModeEvaluation {
  activeForAdmin: boolean;
  prepMode: boolean;
  active: boolean;
  reason:
    | 'forced_on'
    | 'forced_off'
    | 'forced_prep'
    | 'within_window'
    | 'before_window'
    | 'after_window'
    | 'window_missing';
  nowIso: string;
  settings: CampModeSettings;
}

const VALID_OVERRIDES = new Set<CampModeOverride>(['auto', 'on', 'off', 'prep']);

const parseBoolean = (value: unknown, fallback = false): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return fallback;
};

const toString = (value: unknown): string => {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
};

const parseOverride = (value: unknown): CampModeOverride => {
  const raw = toString(value).toLowerCase();
  if (VALID_OVERRIDES.has(raw as CampModeOverride)) {
    return raw as CampModeOverride;
  }
  return 'off';
};

const HAS_EXPLICIT_OFFSET = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

const parseTimestampInTimeZone = (value: string, timeZone: string): number | null => {
  if (!value) return null;
  if (HAS_EXPLICIT_OFFSET.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  // Interpret zone-less YYYY-MM-DD[T ]HH:MM[:SS] in the configured camp_mode_timezone.
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? '0');
  const minute = Number(match[5] ?? '0');
  const second = Number(match[6] ?? '0');

  try {
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(utcGuess));
    const num = (type: string) => Number(parts.find(p => p.type === type)?.value ?? '0');
    const rawH = num('hour');
    const tzWallAsUtc = Date.UTC(
      num('year'),
      num('month') - 1,
      num('day'),
      rawH === 24 ? 0 : rawH,
      num('minute'),
      num('second')
    );
    const offsetMs = tzWallAsUtc - utcGuess;
    return utcGuess - offsetMs;
  } catch {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
};

export const parseCampModeSettings = (settings: Record<string, unknown>): CampModeSettings => {
  const timezone = toString(settings.camp_mode_timezone) || 'America/New_York';
  return {
    override: parseOverride(settings.camp_mode_override),
    startAt: toString(settings.camp_mode_start_at),
    endAt: toString(settings.camp_mode_end_at),
    timezone,
    promotionsEnabled: parseBoolean(settings.camp_promotions_enabled, false)
  };
};

export const evaluateCampMode = (
  modeSettings: CampModeSettings,
  now = new Date()
): CampModeEvaluation => {
  const nowMs = now.getTime();

  if (modeSettings.override === 'on') {
    return {
      activeForAdmin: true,
      prepMode: false,
      active: true,
      reason: 'forced_on',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  if (modeSettings.override === 'off') {
    return {
      activeForAdmin: false,
      prepMode: false,
      active: false,
      reason: 'forced_off',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  if (modeSettings.override === 'prep') {
    return {
      activeForAdmin: true,
      prepMode: true,
      active: false,
      reason: 'forced_prep',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  const startMs = parseTimestampInTimeZone(modeSettings.startAt, modeSettings.timezone);
  const endMs = parseTimestampInTimeZone(modeSettings.endAt, modeSettings.timezone);

  if (startMs === null && endMs === null) {
    return {
      activeForAdmin: false,
      prepMode: false,
      active: false,
      reason: 'window_missing',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  if (startMs !== null && nowMs < startMs) {
    return {
      activeForAdmin: false,
      prepMode: false,
      active: false,
      reason: 'before_window',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  if (endMs !== null && nowMs > endMs) {
    return {
      activeForAdmin: false,
      prepMode: false,
      active: false,
      reason: 'after_window',
      nowIso: now.toISOString(),
      settings: modeSettings
    };
  }

  return {
    activeForAdmin: true,
    prepMode: false,
    active: true,
    reason: 'within_window',
    nowIso: now.toISOString(),
    settings: modeSettings
  };
};
