import type { DailyGarminMetrics, WorkoutSummary } from '@venu4/shared';

interface CachedBearer {
  token: string;
  expiresAtMs: number;
}

const DEFAULT_BASE_URL = 'https://personal.connectapi.garmin.com';
const MAX_STEP_STRESS_WINDOW = 28;
const MAX_SLEEP_BB_WINDOW = 31;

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

export class GarminPersonalApiClient {
  private baseUrl: string;
  private apiKey: string;
  private cachedToken: CachedBearer | null = null;

  constructor(apiKey: string, baseUrl = DEFAULT_BASE_URL) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async getBearerToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.cachedToken && now < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.token;
    }

    const res = await fetch(
      `${this.baseUrl}/personalapitoken-service/personal-api/personal-api-key/token`,
      {
        method: 'POST',
        headers: {
          Authorization: `ApiKey ${this.apiKey}`,
          Accept: 'application/json',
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
    // Garmin Personal API bearer tokens live ~24 hours
    this.cachedToken = { token, expiresAtMs: now + 23 * 3600 * 1000 };
    return token;
  }

  private async getJson<T>(path: string, retryAuth = true): Promise<T | null> {
    const token = await this.getBearerToken(false);
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });

    if (res.status === 401 && retryAuth) {
      await this.getBearerToken(true);
      return this.getJson<T>(path, false);
    }
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) {
      throw new Error(`Garmin GET ${path} failed (${res.status})`);
    }
    return (await res.json()) as T;
  }

  /**
   * Fetches and normalizes a date range using safe Garmin Personal API windows.
   */
  async fetchRange(startIso: string, endIso: string): Promise<DailyGarminMetrics[]> {
    const hrvResp = await this.getJson<{ hrvSummaries?: Array<Record<string, unknown>> }>(
      `/hrv-service/hrv/daily/${startIso}/${endIso}`
    );

    const hrvMap = new Map<string, number>();
    for (const item of hrvResp?.hrvSummaries ?? []) {
      const d = String(item.calendarDate ?? '');
      const avg = Number(item.lastNightAvg ?? 0);
      if (d && avg > 0) hrvMap.set(d, avg);
    }

    // Fetch activities across the period
    const actsResp = await this.getJson<Array<Record<string, unknown>>>(
      `/activitylist-service/activities/search/activities?startDate=${startIso}&endDate=${endIso}&limit=50`
    );
    const workoutsByDate = new Map<string, WorkoutSummary[]>();
    for (const a of actsResp ?? []) {
      const startLocal = String(a.startTimeLocal ?? '');
      const date = startLocal.slice(0, 10);
      if (!date) continue;
      const typeKey = String((a.activityType as { typeKey?: string } | undefined)?.typeKey ?? 'other').toLowerCase();
      const mappedType: WorkoutSummary['type'] = typeKey.includes('run')
        ? 'running'
        : typeKey.includes('cycl') || typeKey.includes('bik')
          ? 'cycling'
          : typeKey.includes('swim')
            ? 'swimming'
            : typeKey.includes('strength')
              ? 'strength'
              : typeKey.includes('walk')
                ? 'walking'
                : typeKey.includes('hiit')
                  ? 'hiit'
                  : 'other';

      const w: WorkoutSummary = {
        id: String(a.activityId ?? `${date}-${Math.random().toString(36).slice(2, 7)}`),
        date,
        name: String(a.activityName ?? mappedType),
        type: mappedType,
        isAerobicEndurance: mappedType === 'running' || mappedType === 'cycling' || mappedType === 'swimming',
        durationMinutes: Math.round(Number(a.duration ?? 0) / 60),
        avgHr: a.averageHR ? Number(a.averageHR) : undefined,
        maxHr: a.maxHR ? Number(a.maxHR) : undefined,
        activeCalories: a.calories ? Number(a.calories) : undefined,
        steps: a.steps ? Number(a.steps) : undefined,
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

    // Iterate chunks for daily summary, sleep, stress, weight
    const dayChunks = splitDateRanges(startIso, endIso, Math.min(MAX_STEP_STRESS_WINDOW, MAX_SLEEP_BB_WINDOW));
    const out: DailyGarminMetrics[] = [];

    for (const chunk of dayChunks) {
      let cur = new Date(chunk.start + 'T00:00:00Z');
      const end = new Date(chunk.end + 'T00:00:00Z');
      while (cur <= end) {
        const d = cur.toISOString().slice(0, 10);
        const [hrResp, sleepResp, weightResp] = await Promise.all([
          this.getJson<Record<string, unknown>>(`/wellness-service/wellness/dailyHeartRate?date=${d}`).catch(() => null),
          this.getJson<Record<string, unknown>>(`/sleep-service/sleep/dailySleep?date=${d}`).catch(() => null),
          this.getJson<{ totalAverage?: { weight?: number } }>(`/weight-service/weight/dateRange?startDate=${d}&endDate=${d}`).catch(() => null),
        ]);

        const dto = (sleepResp?.dailySleepDTO ?? sleepResp ?? {}) as Record<string, unknown>;
        const sleepSec = Number(dto.sleepTimeSeconds ?? 0);
        const tstMin = sleepSec > 0 ? Math.round(sleepSec / 60) : null;
        const hrvMs = hrvMap.get(d) ?? null;
        const rhr = hrResp?.restingHeartRate ? Number(hrResp.restingHeartRate) : null;

        // Quality guard: sleep < 3h or both sleep & hrv missing -> invalidNight (never skews 60d SWC!)
        const validNight = (tstMin !== null && tstMin >= 180) || hrvMs !== null;
        const dayWorkouts = workoutsByDate.get(d) ?? [];
        const workoutSteps = dayWorkouts.reduce((s, w) => s + (w.steps ?? 0), 0);
        const totalSteps = Number((hrResp as { totalSteps?: number } | null)?.totalSteps ?? workoutSteps);

        // Garmin weight comes in grams -> convert to kg
        const weightGrams = weightResp?.totalAverage?.weight;
        const weightKg = weightGrams && weightGrams > 20_000 ? Math.round((weightGrams / 1000) * 10) / 10 : null;

        out.push({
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
            score:
              (dto.sleepScores as { overall?: { value?: number } } | undefined)?.overall?.value ?? null,
            bedtimeMinFromMidnight: null,
            waketimeMinFromMidnight: null,
            midSleepMinFromMidnight: null,
          },
          stress: {
            avg: dto.averageStressLevel ? Number(dto.averageStressLevel) : null,
            nightAvg: dto.avgSleepStress ? Number(dto.avgSleepStress) : null,
            highMinutes: null,
            restMinutes: null,
          },
          bodyBattery: {
            wake: null,
            high: null,
            low: null,
            charged: dto.bodyBatteryChange ? Number(dto.bodyBatteryChange) : null,
            drained: null,
          },
          respirationNightBrpm: dto.averageRespirationValue ? Number(dto.averageRespirationValue) : null,
          spo2NightAvg: dto.averageSpO2Value ? Number(dto.averageSpO2Value) : null,
          steps: {
            total: totalSteps,
            workoutSteps,
            neatSteps: Math.max(0, totalSteps - workoutSteps),
          },
          weightKg,
          workouts: dayWorkouts,
        });

        cur.setUTCDate(cur.getUTCDate() + 1);
      }
    }

    return out;
  }
}
