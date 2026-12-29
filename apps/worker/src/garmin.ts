import { createEmptyDailyMetrics, type DailyGarminMetrics, type WorkoutSummary } from '@venu4/shared';
import type { VaultKvStore } from './kv.js';

interface CachedBearer {
  token: string;
  expiresAtMs: number;
}

export interface GarminEndpointDiagnostic {
  name: string;
  path: string;
  status: number | null;
  ok: boolean;
  hasData: boolean;
  sampleKeys: string[];
  error?: string;
}

export interface GarminDiagnoseReport {
  ok: boolean;
  checkedDate: string;
  tokenExchanged: boolean;
  tokenSource: 'memory_cache' | 'kv_cache' | 'fresh_exchange' | 'failed';
  tokenError?: string;
  endpoints: GarminEndpointDiagnostic[];
  /** Sanitized parsed field preview for quick real-device Garmin calibration (zero secrets) */
  parsedPreview?: {
    hrvNightMs: number | null;
    restingHr: number | null;
    sleepTotalMinutes: number | null;
    midSleepMinFromMidnight: number | null;
    bodyBatteryCurrent?: number | null;
    bodyBatteryWake: number | null;
    bodyBatteryCharged: number | null;
    stressAvg: number | null;
    stressNightAvg: number | null;
    skinTempDeviationC: number | null;
    totalSteps: number;
    totalKilocalories?: number | null;
    activeKilocalories?: number | null;
    intensityMinutesWeighted?: number;
    weightKg: number | null;
    bodyFatPct?: number | null;
    workoutsCount: number;
  };
}

export interface SleepTimingResult {
  bedtimeMinFromMidnight: number | null;
  waketimeMinFromMidnight: number | null;
  midSleepMinFromMidnight: number | null;
}

export interface GarminRangeFetchResult {
  metrics: DailyGarminMetrics[];
  rawByDate: Record<string, Record<string, unknown>>;
  endpointErrors: string[];
}

const DEFAULT_BASE_URL = 'https://personal.connectapi.garmin.com';
const MAX_STEP_STRESS_WINDOW = 28;
const MAX_SLEEP_BB_WINDOW = 31;
const GARMIN_TOKEN_KV_KEY = 'garmin:bearer_token';

/**
 * Splits a [startDate, endDate] inclusive range into chunks complying with Garmin Personal API limits.
 */
export function splitDateRanges(
  startIso: string,
  endIso: string,
  maxDays: number
): Array<{ start: string; end: string }> {
  const ranges: Array<{ start: string; end: string }> = [];
  let cursor = new Date(startIso + 'T00:00:00Z');
  const end = new Date(endIso + 'T00:00:00Z');

  while (cursor <= end) {
    const chunkEnd = new Date(cursor);
    chunkEnd.setUTCDate(chunkEnd.getUTCDate() + maxDays - 1);
    const actualEnd = chunkEnd <= end ? chunkEnd : end;
    ranges.push({
      start: cursor.toISOString().slice(0, 10),
      end: actualEnd.toISOString().slice(0, 10),
    });
    cursor = new Date(actualEnd);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return ranges;
}

function parseClockMinutes(ts: number | string | null | undefined): number | null {
  if (ts === null || ts === undefined || ts === '') return null;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    const ms = ts < 1e11 ? ts * 1000 : ts;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
  if (typeof ts === 'string') {
    const match = ts.match(/[T ](\d{2}):(\d{2})/);
    if (match) {
      const hh = Number(match[1]);
      const mm = Number(match[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return hh * 60 + mm;
      }
    }
    const numeric = Number(ts);
    if (Number.isFinite(numeric) && numeric > 0) {
      return parseClockMinutes(numeric);
    }
  }
  return null;
}

/**
 * Converts local sleep start/end timestamps into minutes relative to midnight with wrap-around safety.
 * Example: 23:30 (-30) -> 07:00 (+420) => midSleep = +195 (03:15).
 */
export function computeSleepTiming(
  startLocal: number | string | null | undefined,
  endLocal: number | string | null | undefined
): SleepTimingResult {
  const startClock = parseClockMinutes(startLocal);
  const endClock = parseClockMinutes(endLocal);
  if (startClock === null || endClock === null) {
    return {
      bedtimeMinFromMidnight: null,
      waketimeMinFromMidnight: null,
      midSleepMinFromMidnight: null,
    };
  }

  const bedtime = startClock >= 18 * 60 ? startClock - 1440 : startClock;
  let waketime = endClock;
  if (waketime < bedtime) {
    waketime += 1440;
  }
  if (waketime - bedtime > 20 * 60) {
    waketime -= 1440;
  }

  const midSleep = Math.round((bedtime + waketime) / 2);
  return {
    bedtimeMinFromMidnight: bedtime,
    waketimeMinFromMidnight: waketime,
    midSleepMinFromMidnight: midSleep,
  };
}

function asNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function secondsToNullableMinutes(val: unknown): number | null {
  const s = asNullableNumber(val);
  if (s === null || s < 0) return null;
  return Math.round(s / 60);
}

export interface BodyBatterySeriesStats {
  latestVal: number | null;
  latestTsMs: number | null;
  maxVal: number | null;
  minVal: number | null;
}

/**
 * Extracts latest, min, and max Body Battery values from Garmin's daily
 * `bodyBatteryValuesArray` (typically `Array<[epochMs, level | null]>`).
 */
export function extractBodyBatterySeriesStats(
  bbDay: Record<string, unknown> | null | undefined
): BodyBatterySeriesStats {
  const empty: BodyBatterySeriesStats = {
    latestVal: null,
    latestTsMs: null,
    maxVal: null,
    minVal: null,
  };
  if (!bbDay) return empty;
  const rawArr = bbDay.bodyBatteryValuesArray;
  if (!Array.isArray(rawArr) || rawArr.length === 0) return empty;

  let latestVal: number | null = null;
  let latestTsMs: number | null = null;
  let maxVal: number | null = null;
  let minVal: number | null = null;

  for (const entry of rawArr) {
    let rawTs: unknown = null;
    let rawLevel: unknown = null;

    if (Array.isArray(entry)) {
      rawTs = entry[0];
      rawLevel = entry[1];
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      rawTs = obj.timestampGMT ?? obj.timestampLocal ?? obj.timestamp ?? null;
      rawLevel = obj.bodyBatteryLevel ?? obj.value ?? obj.level ?? null;
    }

    const levelNum = asNullableNumber(rawLevel);
    if (levelNum === null || levelNum < 0 || levelNum > 100) continue;
    const rounded = Math.round(levelNum);

    if (maxVal === null || rounded > maxVal) maxVal = rounded;
    if (minVal === null || rounded < minVal) minVal = rounded;

    const tsNum = asNullableNumber(rawTs);
    if (tsNum !== null && tsNum > 1e8) {
      const tsMs = tsNum < 1e11 ? Math.round(tsNum * 1000) : Math.round(tsNum);
      if (latestTsMs === null || tsMs >= latestTsMs) {
        latestTsMs = tsMs;
        latestVal = rounded;
      }
    } else if (latestTsMs === null) {
      latestVal = rounded;
    }
  }

  return { latestVal, latestTsMs, maxVal, minVal };
}

export class GarminPersonalApiClient {
  private baseUrl: string;
  private apiKey: string;
  private kv?: VaultKvStore;
  private retryBaseDelayMs: number;
  private cachedToken: CachedBearer | null = null;

  constructor(
    apiKey: string,
    baseUrl = DEFAULT_BASE_URL,
    kv?: VaultKvStore,
    options?: { retryBaseDelayMs?: number }
  ) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.kv = kv;
    this.retryBaseDelayMs = options?.retryBaseDelayMs ?? 300;
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async fetchWithRetry(url: string, init: RequestInit, maxRetries = 2): Promise<Response> {
    let lastRes: Response | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await fetch(url, init);
      lastRes = res;
      if (res.status !== 429 && res.status < 500) {
        return res;
      }
      if (attempt < maxRetries) {
        const retryAfterRaw = res.headers.get('Retry-After');
        const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : Number.NaN;
        const backoff =
          Number.isFinite(retryAfterSec) && retryAfterSec >= 0
            ? Math.min(2500, retryAfterSec * 1000)
            : Math.min(2500, this.retryBaseDelayMs * Math.pow(2, attempt));
        await this.sleep(this.retryBaseDelayMs === 0 ? 0 : backoff);
      }
    }
    return lastRes!;
  }

  async getBearerToken(
    forceRefresh = false
  ): Promise<{ token: string; source: 'memory_cache' | 'kv_cache' | 'fresh_exchange' }> {
    const now = Date.now();
    if (!forceRefresh && this.cachedToken && now < this.cachedToken.expiresAtMs - 60_000) {
      return { token: this.cachedToken.token, source: 'memory_cache' };
    }

    if (!forceRefresh && this.kv) {
      const kvCached = await this.kv.getJson<CachedBearer>(GARMIN_TOKEN_KV_KEY);
      if (kvCached && kvCached.token && now < kvCached.expiresAtMs - 60_000) {
        this.cachedToken = kvCached;
        return { token: kvCached.token, source: 'kv_cache' };
      }
    }

    const cleanKey = this.apiKey.trim().replace(/^ApiKey\s+/i, '');
    const res = await this.fetchWithRetry(
      `${this.baseUrl}/personalapitoken-service/personal-api/personal-api-key/token`,
      {
        method: 'POST',
        headers: {
          Authorization: `ApiKey ${cleanKey}`,
          Accept: '*/*',
        },
      }
    );

    if (!res.ok) {
      throw new Error(`Garmin token exchange failed (${res.status}): check GARMIN_PERSONAL_API_KEY`);
    }

    const contentType = res.headers.get('content-type') ?? '';
    let token = '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as { access_token?: string; token?: string };
      token = json.access_token ?? json.token ?? '';
    } else {
      token = (await res.text()).trim();
    }

    if (!token) throw new Error('Garmin returned an empty bearer token');
    const ttlSeconds = 23 * 3600;
    this.cachedToken = { token, expiresAtMs: now + ttlSeconds * 1000 };
    if (this.kv) {
      await this.kv.putJson(GARMIN_TOKEN_KV_KEY, this.cachedToken, ttlSeconds);
    }
    return { token, source: 'fresh_exchange' };
  }

  private async getJson<T>(path: string, retryAuth = true, accept = 'application/json'): Promise<T | null> {
    const { token } = await this.getBearerToken(false);
    const res = await this.fetchWithRetry(`${this.baseUrl}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
      },
    });

    if (res.status === 406 && accept !== '*/*') {
      return this.getJson<T>(path, retryAuth, '*/*');
    }
    if (res.status === 401 && retryAuth) {
      await this.getBearerToken(true);
      return this.getJson<T>(path, false, accept);
    }
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) {
      throw new Error(`Garmin GET ${path} failed (${res.status})`);
    }
    return (await res.json()) as T;
  }

  private async getJsonCaptured<T>(
    path: string,
    errors: string[],
    label: string
  ): Promise<T | null> {
    try {
      return await this.getJson<T>(path);
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  async diagnose(referenceDate?: string): Promise<GarminDiagnoseReport> {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() - 1);
    const checkedDate = referenceDate ?? dt.toISOString().slice(0, 10);

    let token = '';
    let tokenSource: GarminDiagnoseReport['tokenSource'] = 'failed';
    try {
      const res = await this.getBearerToken(false);
      token = res.token;
      tokenSource = res.source;
    } catch (err) {
      return {
        ok: false,
        checkedDate,
        tokenExchanged: false,
        tokenSource: 'failed',
        tokenError: err instanceof Error ? err.message : String(err),
        endpoints: [],
      };
    }

    const targets = [
      { name: 'HRV Daily', path: `/hrv-service/hrv/daily/${checkedDate}/${checkedDate}` },
      { name: 'Daily Sleep', path: `/sleep-service/sleep/dailySleep?date=${checkedDate}` },
      { name: 'Daily Heart Rate', path: `/wellness-service/wellness/dailyHeartRate?date=${checkedDate}` },
      { name: 'User Summary', path: `/usersummary-service/usersummary/daily?calendarDate=${checkedDate}` },
      {
        name: 'Body Battery Daily',
        path: `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${checkedDate}&endDate=${checkedDate}`,
      },
      { name: 'Daily Stress', path: `/wellness-service/wellness/dailyStress/${checkedDate}` },
      {
        name: 'Weight Range',
        path: `/weight-service/weight/range/${checkedDate}/${checkedDate}?includeAll=true`,
      },
      {
        name: 'Activities List',
        path: `/activitylist-service/activities/search/activities?startDate=${checkedDate}&endDate=${checkedDate}&limit=5`,
      },
    ];

    const endpoints: GarminEndpointDiagnostic[] = await Promise.all(
      targets.map(async (t) => {
        try {
          let res = await this.fetchWithRetry(
            `${this.baseUrl}${t.path}`,
            {
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
              },
            },
            1
          );
          if (res.status === 406) {
            res = await this.fetchWithRetry(
              `${this.baseUrl}${t.path}`,
              {
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: '*/*',
                },
              },
              1
            );
          }
          if (!res.ok) {
            return {
              name: t.name,
              path: t.path,
              status: res.status,
              ok: false,
              hasData: false,
              sampleKeys: [],
              error: `HTTP ${res.status}`,
            };
          }
          const payload = (await res.json().catch(() => null)) as unknown;
          const isArray = Array.isArray(payload);
          const hasData = isArray
            ? payload.length > 0
            : Boolean(payload && typeof payload === 'object' && Object.keys(payload as object).length > 0);
          const sampleObj = isArray
            ? (payload[0] as Record<string, unknown> | undefined)
            : (payload as Record<string, unknown> | null);
          const sampleKeys =
            sampleObj && typeof sampleObj === 'object' ? Object.keys(sampleObj).slice(0, 8) : [];
          return {
            name: t.name,
            path: t.path,
            status: res.status,
            ok: true,
            hasData,
            sampleKeys,
          };
        } catch (err) {
          return {
            name: t.name,
            path: t.path,
            status: null,
            ok: false,
            hasData: false,
            sampleKeys: [],
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );

    const anyOk = endpoints.some((e) => e.ok);
    let parsedPreview: GarminDiagnoseReport['parsedPreview'];
    if (anyOk) {
      try {
        const sample = await this.fetchRangeDetailed(checkedDate, checkedDate);
        const day = sample.metrics[0];
        if (day) {
          parsedPreview = {
            hrvNightMs: day.hrvNightMs,
            restingHr: day.restingHr,
            sleepTotalMinutes: day.sleep.totalMinutes,
            midSleepMinFromMidnight: day.sleep.midSleepMinFromMidnight,
            bodyBatteryCurrent: day.bodyBattery.current ?? null,
            bodyBatteryWake: day.bodyBattery.wake,
            bodyBatteryCharged: day.bodyBattery.charged,
            stressAvg: day.stress.avg,
            stressNightAvg: day.stress.nightAvg,
            skinTempDeviationC: day.skinTempDeviationC ?? null,
            totalSteps: day.steps.total,
            totalKilocalories: day.calories?.total ?? null,
            activeKilocalories: day.calories?.active ?? null,
            intensityMinutesWeighted: day.intensityMinutes?.totalWeighted ?? 0,
            weightKg: day.weightKg ?? null,
            bodyFatPct: day.bodyFatPct ?? null,
            workoutsCount: day.workouts.length,
          };
        }
      } catch {
        // Keep endpoint diagnostics even if preview fails
      }
    }

    return {
      ok: anyOk,
      checkedDate,
      tokenExchanged: true,
      tokenSource,
      endpoints,
      parsedPreview,
    };
  }

  private async fetchAllActivities(
    startIso: string,
    endIso: string,
    errors: string[]
  ): Promise<Array<Record<string, unknown>>> {
    const all: Array<Record<string, unknown>> = [];
    const pageSize = 50;
    for (let page = 0; page < 4; page++) {
      const startOffset = page * pageSize;
      const batch = await this.getJsonCaptured<unknown>(
        `/activitylist-service/activities/search/activities?startDate=${startIso}&endDate=${endIso}&start=${startOffset}&limit=${pageSize}`,
        errors,
        `activities(p${page})`
      );
      const list = Array.isArray(batch)
        ? (batch as Array<Record<string, unknown>>)
        : batch && typeof batch === 'object' && Array.isArray((batch as { activityList?: unknown }).activityList)
          ? ((batch as { activityList: Array<Record<string, unknown>> }).activityList)
          : [];
      if (list.length === 0) break;
      all.push(...list);
      if (list.length < pageSize) break;
    }
    return all;
  }

  /**
   * Fetches a date range with paginated activities, bounded concurrency (3 days at a time),
   * raw payload preservation, and captured endpoint error reporting.
   */
  async fetchRangeDetailed(startIso: string, endIso: string): Promise<GarminRangeFetchResult> {
    const endpointErrors: string[] = [];
    const rawByDate: Record<string, Record<string, unknown>> = {};

    const hrvResp = await this.getJsonCaptured<{ hrvSummaries?: Array<Record<string, unknown>> }>(
      `/hrv-service/hrv/daily/${startIso}/${endIso}`,
      endpointErrors,
      'hrv'
    );

    const hrvMap = new Map<string, number>();
    for (const item of hrvResp?.hrvSummaries ?? []) {
      const d = String(item.calendarDate ?? '');
      const avg = Number(item.lastNightAvg ?? 0);
      if (d && avg > 0) hrvMap.set(d, avg);
      if (d) rawByDate[d] = { ...(rawByDate[d] ?? {}), hrv: item };
    }

    const actsResp = await this.fetchAllActivities(startIso, endIso, endpointErrors);
    const workoutsByDate = new Map<string, WorkoutSummary[]>();
    for (const a of actsResp) {
      const startLocal = String(a.startTimeLocal ?? '');
      const date = startLocal.slice(0, 10);
      if (!date) continue;
      const typeKey = String(
        (a.activityType as { typeKey?: string } | undefined)?.typeKey ?? 'other'
      ).toLowerCase();
      const mappedType: WorkoutSummary['type'] = typeKey.includes('run')
        ? 'running'
        : typeKey.includes('badminton') ||
            typeKey.includes('racket') ||
            typeKey.includes('racquet') ||
            typeKey.includes('tennis') ||
            typeKey.includes('squash')
          ? 'badminton'
          : typeKey.includes('cycl') || typeKey.includes('bik')
            ? 'cycling'
            : typeKey.includes('swim')
              ? 'swimming'
              : typeKey.includes('strength') || typeKey.includes('weight')
                ? 'strength'
                : typeKey.includes('walk')
                  ? 'walking'
                  : typeKey.includes('hiit')
                    ? 'hiit'
                    : 'other';

      const durationSec = Number(a.duration ?? 0);
      const distanceMeters =
        a.distance !== undefined && Number(a.distance) > 0 ? Math.round(Number(a.distance)) : undefined;
      const avgPaceSecPerKm =
        distanceMeters && distanceMeters > 100 && durationSec > 0
          ? Math.round(durationSec / (distanceMeters / 1000))
          : undefined;
      const aerobicTe = asNullableNumber(a.aerobicTrainingEffect) ?? undefined;
      const anaerobicTe = asNullableNumber(a.anaerobicTrainingEffect) ?? undefined;
      const totalSets =
        a.totalSets !== undefined && Number(a.totalSets) > 0 ? Math.round(Number(a.totalSets)) : undefined;
      const totalReps =
        a.totalReps !== undefined && Number(a.totalReps) > 0 ? Math.round(Number(a.totalReps)) : undefined;

      const w: WorkoutSummary = {
        id: String(a.activityId ?? `${date}-${Math.random().toString(36).slice(2, 7)}`),
        date,
        name: String(a.activityName ?? mappedType),
        type: mappedType,
        rawActivityType: typeKey,
        isAerobicEndurance: mappedType === 'running' || mappedType === 'cycling' || mappedType === 'swimming',
        durationMinutes: Math.round(durationSec / 60),
        distanceMeters,
        avgPaceSecPerKm,
        avgHr: a.averageHR ? Number(a.averageHR) : undefined,
        maxHr: a.maxHR ? Number(a.maxHR) : undefined,
        activeCalories: a.calories ? Number(a.calories) : undefined,
        steps: a.steps ? Number(a.steps) : undefined,
        aerobicTe,
        anaerobicTe,
        totalSets,
        totalReps,
        hrZoneSeconds:
          a.hrTimeInZone_1 !== undefined
            ? [
                Number(a.hrTimeInZone_1 ?? 0),
                Number(a.hrTimeInZone_2 ?? 0),
                Number(a.hrTimeInZone_3 ?? 0),
                Number(a.hrTimeInZone_4 ?? 0),
                Number(a.hrTimeInZone_5 ?? 0),
              ]
            : undefined,
      };
      const list = workoutsByDate.get(date) ?? [];
      list.push(w);
      workoutsByDate.set(date, list);
    }

    const dayChunks = splitDateRanges(
      startIso,
      endIso,
      Math.min(MAX_STEP_STRESS_WINDOW, MAX_SLEEP_BB_WINDOW)
    );
    const out: DailyGarminMetrics[] = [];

    interface RawGarminWeightMetric {
      calendarDate?: string | null;
      weight?: number | null;
      bmi?: number | null;
      bodyFat?: number | null;
      bodyWater?: number | null;
      boneMass?: number | null;
      muscleMass?: number | null;
      visceralFat?: number | null;
      metabolicAge?: number | null;
    }
    interface ParsedBodyComp {
      date: string | null;
      weightKg: number | null;
      bodyFatPct: number | null;
      bodyComposition?: DailyGarminMetrics['bodyComposition'];
      raw: RawGarminWeightMetric;
    }
    const gramsOrKgToKg = (val: unknown, minKg: number, maxKg: number): number | null => {
      const n = asNullableNumber(val);
      if (n === null || n <= 0) return null;
      const kg = n > 500 ? n / 1000 : n;
      if (kg < minKg || kg > maxKg) return null;
      return Math.round(kg * 10) / 10;
    };
    const parseWeightMetric = (
      m: RawGarminWeightMetric | null | undefined,
      fallbackDate?: string
    ): ParsedBodyComp | null => {
      if (!m || typeof m !== 'object') return null;
      const weightKg = gramsOrKgToKg(m.weight, 20, 300);
      const bfRaw = asNullableNumber(m.bodyFat);
      const bodyFatPct = bfRaw !== null && bfRaw > 2 && bfRaw < 70 ? Math.round(bfRaw * 10) / 10 : null;
      const bmiRaw = asNullableNumber(m.bmi);
      const bmi = bmiRaw !== null && bmiRaw > 5 && bmiRaw < 80 ? Math.round(bmiRaw * 10) / 10 : null;
      const muscleMassKg = gramsOrKgToKg(m.muscleMass, 5, 150);
      const boneMassKg = gramsOrKgToKg(m.boneMass, 0.5, 20);
      const bwRaw = asNullableNumber(m.bodyWater);
      const bodyWaterPct = bwRaw !== null && bwRaw > 10 && bwRaw < 90 ? Math.round(bwRaw * 10) / 10 : null;
      const vfRaw = asNullableNumber(m.visceralFat);
      const visceralFat = vfRaw !== null && vfRaw > 0 && vfRaw < 60 ? Math.round(vfRaw * 10) / 10 : null;
      const maRaw = asNullableNumber(m.metabolicAge);
      const metabolicAge = maRaw !== null && maRaw >= 10 && maRaw <= 120 ? Math.round(maRaw) : null;

      if (weightKg === null && bodyFatPct === null && bmi === null && muscleMassKg === null) {
        return null;
      }
      const hasExtended =
        bmi !== null ||
        muscleMassKg !== null ||
        bodyWaterPct !== null ||
        boneMassKg !== null ||
        visceralFat !== null ||
        metabolicAge !== null;
      const calDate =
        typeof m.calendarDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.calendarDate)
          ? m.calendarDate
          : fallbackDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate)
            ? fallbackDate
            : null;
      return {
        date: calDate,
        weightKg,
        bodyFatPct,
        bodyComposition: hasExtended
          ? {
              bmi,
              muscleMassKg,
              bodyWaterPct,
              boneMassKg,
              visceralFat,
              metabolicAge,
            }
          : undefined,
        raw: m,
      };
    };

    const historicalWeighIns = new Map<string, ParsedBodyComp>();

    for (const chunk of dayChunks) {
      const [bbResp, weightRangeResp] = await Promise.all([
        this.getJsonCaptured<unknown>(
          `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${chunk.start}&endDate=${chunk.end}`,
          endpointErrors,
          `bodyBattery(${chunk.start})`
        ),
        this.getJsonCaptured<{
          dailyWeightSummaries?: Array<{
            summaryDate?: string | null;
            latestWeight?: RawGarminWeightMetric | null;
            allWeightMetrics?: RawGarminWeightMetric[] | null;
          }> | null;
          previousDateWeight?: RawGarminWeightMetric | null;
        }>(
          `/weight-service/weight/range/${chunk.start}/${chunk.end}?includeAll=true`,
          endpointErrors,
          `weight(${chunk.start})`
        ),
      ]);
      const bbList = Array.isArray(bbResp) ? (bbResp as Array<Record<string, unknown>>) : [];
      const bbByDate = new Map<string, Record<string, unknown>>();
      for (const item of bbList) {
        const key = String(item.date ?? item.calendarDate ?? '');
        if (key) bbByDate.set(key, item);
      }

      const weightByDate = new Map<string, ParsedBodyComp>();
      for (const summary of weightRangeResp?.dailyWeightSummaries ?? []) {
        const fallbackDate = typeof summary.summaryDate === 'string' ? summary.summaryDate : undefined;
        const candidate =
          summary.latestWeight ??
          (Array.isArray(summary.allWeightMetrics) && summary.allWeightMetrics.length > 0
            ? summary.allWeightMetrics[summary.allWeightMetrics.length - 1]
            : null);
        const parsed = parseWeightMetric(candidate, fallbackDate);
        if (parsed?.date) {
          weightByDate.set(parsed.date, parsed);
        }
      }
      const prevWeigh = parseWeightMetric(weightRangeResp?.previousDateWeight);
      if (prevWeigh?.date && !weightByDate.has(prevWeigh.date)) {
        historicalWeighIns.set(prevWeigh.date, prevWeigh);
      }

      // Build list of dates in chunk and fetch in bounded batches of 3 days
      const dates: string[] = [];
      let cur = new Date(chunk.start + 'T00:00:00Z');
      const end = new Date(chunk.end + 'T00:00:00Z');
      while (cur <= end) {
        dates.push(cur.toISOString().slice(0, 10));
        cur.setUTCDate(cur.getUTCDate() + 1);
      }

      for (let i = 0; i < dates.length; i += 3) {
        const batchDates = dates.slice(i, i + 3);
        const batchResults = await Promise.all(
          batchDates.map(async (d) => {
            const [hrResp, sleepResp, summaryResp, stressResp] = await Promise.all([
              this.getJsonCaptured<Record<string, unknown>>(
                `/wellness-service/wellness/dailyHeartRate?date=${d}`,
                endpointErrors,
                `hr(${d})`
              ),
              this.getJsonCaptured<Record<string, unknown>>(
                `/sleep-service/sleep/dailySleep?date=${d}`,
                endpointErrors,
                `sleep(${d})`
              ),
              this.getJsonCaptured<Record<string, unknown>>(
                `/usersummary-service/usersummary/daily?calendarDate=${d}`,
                endpointErrors,
                `summary(${d})`
              ),
              this.getJsonCaptured<Record<string, unknown>>(
                `/wellness-service/wellness/dailyStress/${d}`,
                endpointErrors,
                `stress(${d})`
              ),
            ]);

            const bbDay = bbByDate.get(d);
            const weightDay = weightByDate.get(d) ?? null;
            rawByDate[d] = {
              ...(rawByDate[d] ?? {}),
              hr: hrResp,
              sleep: sleepResp,
              weight: weightDay?.raw ?? null,
              summary: summaryResp,
              stress: stressResp,
              bodyBattery: bbDay ?? null,
            };

            const dto = (sleepResp?.dailySleepDTO ?? sleepResp ?? {}) as Record<string, unknown>;
            const sleepSec = Number(dto.sleepTimeSeconds ?? 0);
            const tstMin = sleepSec > 0 ? Math.round(sleepSec / 60) : null;
            const hrvMs = hrvMap.get(d) ?? null;
            const rhr =
              asNullableNumber(hrResp?.restingHeartRate) ??
              asNullableNumber(summaryResp?.restingHeartRate) ??
              null;

            const timing = computeSleepTiming(
              dto.sleepStartTimestampLocal as number | string | undefined,
              dto.sleepEndTimestampLocal as number | string | undefined
            );

            const validNight = (tstMin !== null && tstMin >= 180) || hrvMs !== null;
            const dayWorkouts = workoutsByDate.get(d) ?? [];
            const workoutSteps = dayWorkouts.reduce((s, w) => s + (w.steps ?? 0), 0);
            const totalSteps =
              asNullableNumber(summaryResp?.totalSteps) ??
              asNullableNumber(hrResp?.totalSteps) ??
              workoutSteps;

            const weightKg = weightDay?.weightKg ?? null;
            const bodyFatPct = weightDay?.bodyFatPct ?? null;
            const bodyComposition = weightDay?.bodyComposition;

            const bbSeries = extractBodyBatterySeriesStats(bbDay);
            const bbCurrentRaw =
              asNullableNumber(summaryResp?.bodyBatteryMostRecentValue) ??
              asNullableNumber(bbDay?.mostRecentValue) ??
              bbSeries.latestVal ??
              null;
            const bbCurrent = bbCurrentRaw !== null ? Math.round(bbCurrentRaw) : null;
            const bbCurrentAt =
              bbSeries.latestTsMs !== null
                ? new Date(bbSeries.latestTsMs).toISOString()
                : null;
            const bbWakeRaw =
              asNullableNumber(summaryResp?.bodyBatteryAtWakeTime) ??
              asNullableNumber(bbDay?.bodyBatteryAtWakeTime) ??
              asNullableNumber(dto.bodyBatteryAtWake) ??
              null;
            const bbWake = bbWakeRaw !== null ? Math.round(bbWakeRaw) : null;
            const bbHighRaw =
              asNullableNumber(summaryResp?.bodyBatteryHighestValue) ??
              asNullableNumber(bbDay?.highestValue) ??
              bbSeries.maxVal ??
              null;
            const bbHigh = bbHighRaw !== null ? Math.round(bbHighRaw) : null;
            const bbLowRaw =
              asNullableNumber(summaryResp?.bodyBatteryLowestValue) ??
              asNullableNumber(bbDay?.lowestValue) ??
              bbSeries.minVal ??
              null;
            const bbLow = bbLowRaw !== null ? Math.round(bbLowRaw) : null;
            const bbChargedRaw =
              asNullableNumber(bbDay?.charged) ??
              asNullableNumber(summaryResp?.bodyBatteryChargedValue) ??
              asNullableNumber(dto.bodyBatteryChange) ??
              null;
            const bbCharged = bbChargedRaw !== null ? Math.round(bbChargedRaw) : null;
            const bbDrainedRaw =
              asNullableNumber(bbDay?.drained) ??
              asNullableNumber(summaryResp?.bodyBatteryDrainedValue) ??
              null;
            const bbDrained = bbDrainedRaw !== null ? Math.round(bbDrainedRaw) : null;

            const skinTemp =
              asNullableNumber(dto.avgSkinTempDeviationC) ??
              asNullableNumber(dto.skinTempDeviationC) ??
              asNullableNumber(sleepResp?.avgSkinTempDeviationC) ??
              asNullableNumber(
                (sleepResp?.skinTempData as { avgDeviationC?: number } | undefined)?.avgDeviationC
              ) ??
              null;

            const totalKcal = asNullableNumber(summaryResp?.totalKilocalories);
            const activeKcal = asNullableNumber(summaryResp?.activeKilocalories);
            const bmrKcal = asNullableNumber(summaryResp?.bmrKilocalories);
            const moderateIm = Math.max(
              0,
              Math.round(asNullableNumber(summaryResp?.moderateIntensityMinutes) ?? 0)
            );
            const vigorousIm = Math.max(
              0,
              Math.round(asNullableNumber(summaryResp?.vigorousIntensityMinutes) ?? 0)
            );

            const minHr =
              asNullableNumber(hrResp?.minHeartRate) ??
              asNullableNumber(summaryResp?.minHeartRate);
            const maxHr =
              asNullableNumber(hrResp?.maxHeartRate) ??
              asNullableNumber(summaryResp?.maxHeartRate);
            const totalDistanceM = asNullableNumber(summaryResp?.totalDistanceMeters);
            const floorsAscended = asNullableNumber(summaryResp?.floorsAscended);
            const napMinutes =
              secondsToNullableMinutes(dto.napTimeSeconds) ??
              secondsToNullableMinutes(sleepResp?.napTimeSeconds);

            const metric: DailyGarminMetrics = {
              date: d,
              syncedAt: new Date().toISOString(),
              dataQuality: {
                validNight,
                sleepHours: tstMin !== null ? Math.round((tstMin / 60) * 10) / 10 : null,
                hrvCoveragePct: hrvMs !== null ? 90 : 0,
                baselineExcluded: !validNight,
                exclusionReason: !validNight ? '未配戴或有效睡眠不足 3 小時' : undefined,
              },
              hrvNightMs: hrvMs,
              restingHr: rhr,
              sleep: {
                totalMinutes: tstMin,
                deepMinutes: dto.deepSleepSeconds ? Math.round(Number(dto.deepSleepSeconds) / 60) : null,
                remMinutes: dto.remSleepSeconds ? Math.round(Number(dto.remSleepSeconds) / 60) : null,
                lightMinutes: dto.lightSleepSeconds ? Math.round(Number(dto.lightSleepSeconds) / 60) : null,
                awakeMinutes: dto.awakeSleepSeconds ? Math.round(Number(dto.awakeSleepSeconds) / 60) : null,
                napMinutes,
                score:
                  (dto.sleepScores as { overall?: { value?: number } } | undefined)?.overall?.value ?? null,
                bedtimeMinFromMidnight: timing.bedtimeMinFromMidnight,
                waketimeMinFromMidnight: timing.waketimeMinFromMidnight,
                midSleepMinFromMidnight: timing.midSleepMinFromMidnight,
              },
              heartRateRange: {
                min: minHr !== null ? Math.round(minHr) : null,
                max: maxHr !== null ? Math.round(maxHr) : null,
              },
              stress: {
                avg: (() => {
                  const v =
                    asNullableNumber(summaryResp?.averageStressLevel) ??
                    asNullableNumber(stressResp?.overallStressLevel) ??
                    asNullableNumber(dto.averageStressLevel);
                  return v !== null && v >= 0 ? v : null;
                })(),
                nightAvg: (() => {
                  const v = asNullableNumber(dto.avgSleepStress);
                  return v !== null && v >= 0 ? v : null;
                })(),
                highMinutes:
                  secondsToNullableMinutes(summaryResp?.highStressDuration) ??
                  secondsToNullableMinutes(stressResp?.highStressDuration),
                restMinutes:
                  secondsToNullableMinutes(summaryResp?.restStressDuration) ??
                  secondsToNullableMinutes(stressResp?.restStressDuration),
              },
              bodyBattery: {
                current: bbCurrent,
                currentAt: bbCurrentAt,
                wake: bbWake,
                high: bbHigh,
                low: bbLow,
                charged: bbCharged,
                drained: bbDrained,
              },
              respirationNightBrpm: asNullableNumber(dto.averageRespirationValue),
              skinTempDeviationC: skinTemp,
              spo2NightAvg: asNullableNumber(dto.averageSpO2Value),
              steps: {
                total: totalSteps,
                workoutSteps,
                neatSteps: Math.max(0, totalSteps - workoutSteps),
                distanceMeters: totalDistanceM !== null ? Math.round(totalDistanceM) : null,
                floorsAscended: floorsAscended !== null ? Math.round(floorsAscended) : null,
              },
              calories: {
                total: totalKcal !== null ? Math.round(totalKcal) : null,
                active: activeKcal !== null ? Math.round(activeKcal) : null,
                bmr: bmrKcal !== null ? Math.round(bmrKcal) : null,
              },
              intensityMinutes: {
                moderate: moderateIm,
                vigorous: vigorousIm,
                totalWeighted: moderateIm + vigorousIm * 2,
              },
              weightKg,
              bodyFatPct,
              bodyComposition,
              workouts: dayWorkouts,
            };
            return metric;
          })
        );
        out.push(...batchResults);
      }
    }

    // Preserve most recent weigh-in before the requested sync window (e.g. weekly/monthly smart scale)
    // as a non-destructive body-composition-only patch on its true calendarDate
    const includedDates = new Set(out.map((m) => m.date));
    for (const [histDate, histWeigh] of historicalWeighIns.entries()) {
      if (includedDates.has(histDate)) continue;
      const patch = createEmptyDailyMetrics(histDate, new Date().toISOString());
      patch.weightKg = histWeigh.weightKg;
      patch.bodyFatPct = histWeigh.bodyFatPct;
      patch.bodyComposition = histWeigh.bodyComposition;
      out.push(patch);
    }

    return { metrics: out, rawByDate, endpointErrors };
  }

  async fetchRange(startIso: string, endIso: string): Promise<DailyGarminMetrics[]> {
    const res = await this.fetchRangeDetailed(startIso, endIso);
    return res.metrics;
  }
}
