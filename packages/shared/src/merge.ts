import type {
  DailyGarminMetrics,
  DailyVaultRecord,
  HealthConnectDailyPayload,
  HealthDataSource,
  WorkoutSummary,
} from './types.js';

/**
 * Returns today's YYYY-MM-DD calendar date in the user's IANA timezone (default Asia/Taipei).
 */
export function getTodayInTimezone(timezone = 'Asia/Taipei', now = new Date()): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = fmt.formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC if invalid timezone identifier
  }
  return now.toISOString().slice(0, 10);
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const dt = new Date(isoDate + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

/**
 * Effective night validity honoring decoupled user/agent dayFlags first.
 */
export function isEffectiveValidNight(rec: DailyVaultRecord): boolean {
  if (rec.dayFlags?.unworn) return false;
  return rec.garmin.dataQuality.validNight;
}

/**
 * Effective 60d SWC baseline exclusion honoring decoupled user/agent dayFlags first.
 */
export function isEffectiveBaselineExcluded(rec: DailyVaultRecord): boolean {
  if (rec.dayFlags?.unworn || rec.dayFlags?.baselineExcluded) return true;
  return rec.garmin.dataQuality.baselineExcluded;
}

export function createEmptyDailyMetrics(date: string, syncedAt = ''): DailyGarminMetrics {
  return {
    date,
    syncedAt,
    dataQuality: {
      validNight: false,
      sleepHours: null,
      hrvCoveragePct: 0,
      baselineExcluded: false,
    },
    hrvNightMs: null,
    restingHr: null,
    sleep: {
      totalMinutes: null,
      deepMinutes: null,
      remMinutes: null,
      lightMinutes: null,
      awakeMinutes: null,
      napMinutes: null,
      score: null,
      bedtimeMinFromMidnight: null,
      waketimeMinFromMidnight: null,
      midSleepMinFromMidnight: null,
    },
    heartRateRange: {
      min: null,
      max: null,
    },
    stress: {
      avg: null,
      nightAvg: null,
      highMinutes: null,
      restMinutes: null,
    },
    bodyBattery: {
      current: null,
      currentAt: null,
      wake: null,
      high: null,
      low: null,
      charged: null,
      drained: null,
    },
    respirationNightBrpm: null,
    skinTempDeviationC: null,
    spo2NightAvg: null,
    steps: {
      total: 0,
      workoutSteps: 0,
      neatSteps: 0,
      distanceMeters: null,
      floorsAscended: null,
    },
    calories: {
      total: null,
      active: null,
      bmr: null,
    },
    intensityMinutes: {
      moderate: 0,
      vigorous: 0,
      totalWeighted: 0,
    },
    weightKg: null,
    workouts: [],
  };
}

export function createEmptyDailyRecord(date: string): DailyVaultRecord {
  return {
    date,
    garmin: createEmptyDailyMetrics(date),
    sources: [],
    workoutContexts: [],
    behaviors: [],
  };
}

function preferNonNull<T>(incoming: T | null | undefined, existing: T | null | undefined): T | null {
  if (incoming !== null && incoming !== undefined) return incoming;
  return existing ?? null;
}

function mergeSingleWorkout(existing: WorkoutSummary | undefined, incoming: WorkoutSummary): WorkoutSummary {
  if (!existing) return incoming;
  const merged: WorkoutSummary = { ...existing };
  for (const [k, v] of Object.entries(incoming) as Array<[keyof WorkoutSummary, unknown]>) {
    if (v !== undefined) {
      (merged as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return merged;
}

export function mergeWorkouts(existing: WorkoutSummary[], incoming: WorkoutSummary[]): WorkoutSummary[] {
  const byId = new Map<string, WorkoutSummary>();
  for (const w of existing) byId.set(w.id, w);
  for (const w of incoming) byId.set(w.id, mergeSingleWorkout(byId.get(w.id), w));
  return [...byId.values()].sort((a, b) => {
    const tA = a.startTimeLocal ?? a.date;
    const tB = b.startTimeLocal ?? b.date;
    return tA.localeCompare(tB);
  });
}

/**
 * Safely merges activity-only Garmin sync results into a day's vault record:
 * - On existing days: ONLY merges workouts (upgrading new fields by ID while keeping `hc-*` workouts)
 *   and updates `steps.workoutSteps` / `neatSteps` without touching HRV, sleep, stress, BB, dayFlags, or contexts.
 * - On brand-new historical days: marks `validNight: false` and `baselineExcluded: true` so 60d HRV/sleep baselines
 *   and 14d NEAT averages are NEVER polluted by activity-only historical shells.
 */
export function mergeWorkoutsOnlyIntoRecord(
  existingRec: DailyVaultRecord | undefined,
  date: string,
  incomingWorkouts: WorkoutSummary[],
  syncedAt = new Date().toISOString()
): DailyVaultRecord {
  const rec = existingRec ? structuredClone(existingRec) : createEmptyDailyRecord(date);
  const workouts = mergeWorkouts(rec.garmin.workouts, incomingWorkouts);
  rec.garmin.workouts = workouts;

  const workoutSteps = workouts.reduce((s, w) => s + (w.steps ?? 0), 0);
  if (existingRec) {
    const total = Math.max(rec.garmin.steps.total, workoutSteps);
    rec.garmin.steps = {
      ...rec.garmin.steps,
      total,
      workoutSteps,
      neatSteps: Math.max(0, total - workoutSteps),
    };
  } else {
    rec.garmin.syncedAt = syncedAt;
    rec.garmin.dataQuality = {
      validNight: false,
      sleepHours: null,
      hrvCoveragePct: 0,
      baselineExcluded: true,
      exclusionReason: '僅運動紀錄（未含夜間生理資料）',
    };
    rec.garmin.steps = {
      ...rec.garmin.steps,
      total: workoutSteps,
      workoutSteps,
      neatSteps: 0,
    };
  }

  const srcs = new Set<HealthDataSource>(rec.sources ?? []);
  srcs.add('garmin');
  rec.sources = [...srcs];
  return rec;
}

function recomputeSteps(
  existingSteps: DailyGarminMetrics['steps'],
  incomingSteps: DailyGarminMetrics['steps'],
  workouts: WorkoutSummary[]
): DailyGarminMetrics['steps'] {
  const workoutSteps = workouts.reduce((s, w) => s + (w.steps ?? 0), 0);
  const total =
    incomingSteps.total > 0
      ? Math.max(incomingSteps.total, workoutSteps)
      : Math.max(existingSteps.total, workoutSteps);
  return {
    total,
    workoutSteps,
    neatSteps: Math.max(0, total - workoutSteps),
    distanceMeters: preferNonNull(incomingSteps.distanceMeters, existingSteps.distanceMeters),
    floorsAscended: preferNonNull(incomingSteps.floorsAscended, existingSteps.floorsAscended),
  };
}

/**
 * Non-null merging upsert for Garmin metrics:
 * - A transient 429/5xx returning null fields NEVER overwrites previously synced good metrics.
 * - Preserves non-Garmin workouts (e.g. Health Connect `hc-*`).
 * - Never touches decoupled `dayFlags`.
 */
export function mergeGarminMetrics(
  existing: DailyGarminMetrics | undefined,
  incoming: DailyGarminMetrics
): DailyGarminMetrics {
  if (!existing) return incoming;

  const workouts = mergeWorkouts(existing.workouts, incoming.workouts);
  const hrvNightMs = preferNonNull(incoming.hrvNightMs, existing.hrvNightMs);
  const restingHr = preferNonNull(incoming.restingHr, existing.restingHr);
  const sleepTotal = preferNonNull(incoming.sleep.totalMinutes, existing.sleep.totalMinutes);
  const validNight = (sleepTotal !== null && sleepTotal >= 180) || hrvNightMs !== null;

  const modMin = Math.max(
    incoming.intensityMinutes?.moderate ?? 0,
    existing.intensityMinutes?.moderate ?? 0
  );
  const vigMin = Math.max(
    incoming.intensityMinutes?.vigorous ?? 0,
    existing.intensityMinutes?.vigorous ?? 0
  );

  return {
    date: incoming.date,
    syncedAt: incoming.syncedAt || existing.syncedAt,
    dataQuality: {
      validNight,
      sleepHours: sleepTotal !== null ? Math.round((sleepTotal / 60) * 10) / 10 : null,
      hrvCoveragePct: hrvNightMs !== null ? Math.max(incoming.dataQuality.hrvCoveragePct ?? 0, existing.dataQuality.hrvCoveragePct ?? 90) : 0,
      baselineExcluded: !validNight,
      exclusionReason: !validNight ? '未配戴或有效睡眠不足 3 小時' : undefined,
    },
    hrvNightMs,
    restingHr,
    sleep: {
      totalMinutes: sleepTotal,
      deepMinutes: preferNonNull(incoming.sleep.deepMinutes, existing.sleep.deepMinutes),
      remMinutes: preferNonNull(incoming.sleep.remMinutes, existing.sleep.remMinutes),
      lightMinutes: preferNonNull(incoming.sleep.lightMinutes, existing.sleep.lightMinutes),
      awakeMinutes: preferNonNull(incoming.sleep.awakeMinutes, existing.sleep.awakeMinutes),
      napMinutes: preferNonNull(incoming.sleep.napMinutes, existing.sleep.napMinutes),
      daytimeRestRecharge: preferNonNull(
        incoming.sleep.daytimeRestRecharge,
        existing.sleep.daytimeRestRecharge
      ),
      score: preferNonNull(incoming.sleep.score, existing.sleep.score),
      bedtimeMinFromMidnight: preferNonNull(
        incoming.sleep.bedtimeMinFromMidnight,
        existing.sleep.bedtimeMinFromMidnight
      ),
      waketimeMinFromMidnight: preferNonNull(
        incoming.sleep.waketimeMinFromMidnight,
        existing.sleep.waketimeMinFromMidnight
      ),
      midSleepMinFromMidnight: preferNonNull(
        incoming.sleep.midSleepMinFromMidnight,
        existing.sleep.midSleepMinFromMidnight
      ),
    },
    heartRateRange: {
      min: preferNonNull(incoming.heartRateRange?.min, existing.heartRateRange?.min),
      max: preferNonNull(incoming.heartRateRange?.max, existing.heartRateRange?.max),
    },
    stress: {
      avg: preferNonNull(incoming.stress.avg, existing.stress.avg),
      nightAvg: preferNonNull(incoming.stress.nightAvg, existing.stress.nightAvg),
      highMinutes: preferNonNull(incoming.stress.highMinutes, existing.stress.highMinutes),
      restMinutes: preferNonNull(incoming.stress.restMinutes, existing.stress.restMinutes),
    },
    bodyBattery: {
      current: preferNonNull(incoming.bodyBattery.current, existing.bodyBattery.current),
      currentAt: preferNonNull(incoming.bodyBattery.currentAt, existing.bodyBattery.currentAt),
      wake: preferNonNull(incoming.bodyBattery.wake, existing.bodyBattery.wake),
      high: preferNonNull(incoming.bodyBattery.high, existing.bodyBattery.high),
      low: preferNonNull(incoming.bodyBattery.low, existing.bodyBattery.low),
      charged: preferNonNull(incoming.bodyBattery.charged, existing.bodyBattery.charged),
      drained: preferNonNull(incoming.bodyBattery.drained, existing.bodyBattery.drained),
    },
    respirationNightBrpm: preferNonNull(incoming.respirationNightBrpm, existing.respirationNightBrpm),
    skinTempDeviationC: preferNonNull(incoming.skinTempDeviationC, existing.skinTempDeviationC),
    spo2NightAvg: preferNonNull(incoming.spo2NightAvg, existing.spo2NightAvg),
    steps: recomputeSteps(existing.steps, incoming.steps, workouts),
    calories: {
      total: preferNonNull(incoming.calories?.total, existing.calories?.total),
      active: preferNonNull(incoming.calories?.active, existing.calories?.active),
      bmr: preferNonNull(incoming.calories?.bmr, existing.calories?.bmr),
    },
    intensityMinutes: {
      moderate: modMin,
      vigorous: vigMin,
      totalWeighted: modMin + vigMin * 2,
    },
    weightKg: preferNonNull(incoming.weightKg, existing.weightKg),
    bodyFatPct: preferNonNull(incoming.bodyFatPct, existing.bodyFatPct),
    bodyComposition:
      incoming.bodyComposition || existing.bodyComposition
        ? {
            bmi: preferNonNull(incoming.bodyComposition?.bmi, existing.bodyComposition?.bmi),
            muscleMassKg: preferNonNull(
              incoming.bodyComposition?.muscleMassKg,
              existing.bodyComposition?.muscleMassKg
            ),
            bodyWaterPct: preferNonNull(
              incoming.bodyComposition?.bodyWaterPct,
              existing.bodyComposition?.bodyWaterPct
            ),
            boneMassKg: preferNonNull(
              incoming.bodyComposition?.boneMassKg,
              existing.bodyComposition?.boneMassKg
            ),
            visceralFat: preferNonNull(
              incoming.bodyComposition?.visceralFat,
              existing.bodyComposition?.visceralFat
            ),
            metabolicAge: preferNonNull(
              incoming.bodyComposition?.metabolicAge,
              existing.bodyComposition?.metabolicAge
            ),
          }
        : undefined,
    workouts,
  };
}

function addSource(list: HealthDataSource[] | undefined, src: HealthDataSource): HealthDataSource[] {
  const next = new Set<HealthDataSource>(list ?? []);
  next.add(src);
  return [...next];
}

/**
 * Multi-source priority merge for Android Health Connect data:
 * - Garmin Venu 4 stays primary for overnight HRV, RHR, Sleep, Stress, Body Battery; Health Connect fills nulls.
 * - Weight & Body Fat from smart scales (Health Connect) seamlessly update body composition.
 * - Third-party workouts (Hevy/Strava/etc.) merge under `hc-` IDs without duplicating Garmin workouts.
 */
export function mergeHealthConnectPayload(
  existingRec: DailyVaultRecord | undefined,
  hc: HealthConnectDailyPayload,
  nowIso = new Date().toISOString()
): DailyVaultRecord {
  const rec = existingRec ? structuredClone(existingRec) : createEmptyDailyRecord(hc.date);
  const g = rec.garmin;

  // Fill Garmin gaps without overwriting existing Garmin overnight metrics
  if (g.hrvNightMs === null && hc.hrvRmssdMs != null && hc.hrvRmssdMs > 0) {
    g.hrvNightMs = Math.round(hc.hrvRmssdMs);
  }
  if (g.restingHr === null && hc.restingHr != null && hc.restingHr > 0) {
    g.restingHr = Math.round(hc.restingHr);
  }
  if (g.sleep.totalMinutes === null && hc.sleepTotalMinutes != null && hc.sleepTotalMinutes > 0) {
    g.sleep.totalMinutes = Math.round(hc.sleepTotalMinutes);
    if (hc.sleepDeepMinutes != null) g.sleep.deepMinutes = Math.round(hc.sleepDeepMinutes);
    if (hc.sleepRemMinutes != null) g.sleep.remMinutes = Math.round(hc.sleepRemMinutes);
    if (hc.sleepLightMinutes != null) g.sleep.lightMinutes = Math.round(hc.sleepLightMinutes);
    if (hc.sleepAwakeMinutes != null) g.sleep.awakeMinutes = Math.round(hc.sleepAwakeMinutes);
  }
  if (g.spo2NightAvg == null && hc.spo2Avg != null) g.spo2NightAvg = hc.spo2Avg;
  if (g.respirationNightBrpm == null && hc.respirationBrpm != null) {
    g.respirationNightBrpm = hc.respirationBrpm;
  }

  // Smart scale weight & body fat from Health Connect
  if (hc.weightKg != null && hc.weightKg > 20) {
    g.weightKg = Math.round(hc.weightKg * 10) / 10;
  }
  if (hc.bodyFatPct != null && hc.bodyFatPct > 2 && hc.bodyFatPct < 70) {
    const roundedBf = Math.round(hc.bodyFatPct * 10) / 10;
    if (g.bodyFatPct == null) {
      g.bodyFatPct = roundedBf;
    }
    rec.bodyPulse = {
      ...(rec.bodyPulse ?? { date: hc.date, writtenBy: 'health_connect', updatedAt: nowIso }),
      bodyFatPct: roundedBf,
      writtenBy: rec.bodyPulse?.writtenBy ?? 'health_connect',
      updatedAt: nowIso,
    };
  }

  // Merge non-duplicate Health Connect workouts
  if (hc.workouts && hc.workouts.length > 0) {
    for (const hw of hc.workouts) {
      const hcId = hw.id.startsWith('hc-') ? hw.id : `hc-${hw.id}`;
      const alreadyExists = g.workouts.some(
        (w) =>
          w.id === hcId ||
          (w.type === hw.type && Math.abs(w.durationMinutes - hw.durationMinutes) <= 5)
      );
      if (!alreadyExists) {
        const pace =
          hw.distanceMeters && hw.distanceMeters > 100 && hw.durationMinutes > 0
            ? Math.round((hw.durationMinutes * 60) / (hw.distanceMeters / 1000))
            : undefined;
        g.workouts.push({
          id: hcId,
          date: hc.date,
          name: hw.name,
          type: hw.type,
          isAerobicEndurance: hw.type === 'running' || hw.type === 'cycling' || hw.type === 'swimming',
          durationMinutes: Math.round(hw.durationMinutes),
          distanceMeters: hw.distanceMeters,
          avgPaceSecPerKm: pace,
          avgHr: hw.avgHr,
          maxHr: hw.maxHr,
          activeCalories: hw.activeCalories,
          steps: hw.steps,
          totalSets: hw.totalSets,
          totalReps: hw.totalReps,
        });
      }
    }
  }

  // Steps: use max of Garmin vs Health Connect
  const workoutSteps = g.workouts.reduce((s, w) => s + (w.steps ?? 0), 0);
  const totalSteps = Math.max(g.steps.total, hc.stepsTotal ?? 0, workoutSteps);
  g.steps = {
    total: totalSteps,
    workoutSteps,
    neatSteps: Math.max(0, totalSteps - workoutSteps),
  };

  // Recompute dataQuality validity after merge
  const validNight = (g.sleep.totalMinutes !== null && g.sleep.totalMinutes >= 180) || g.hrvNightMs !== null;
  g.dataQuality.validNight = validNight;
  g.dataQuality.sleepHours =
    g.sleep.totalMinutes !== null ? Math.round((g.sleep.totalMinutes / 60) * 10) / 10 : null;
  if (validNight && g.dataQuality.baselineExcluded && !rec.dayFlags?.baselineExcluded) {
    g.dataQuality.baselineExcluded = false;
    g.dataQuality.exclusionReason = undefined;
  }
  g.syncedAt = nowIso;
  rec.sources = addSource(rec.sources, 'health_connect');
  return rec;
}
