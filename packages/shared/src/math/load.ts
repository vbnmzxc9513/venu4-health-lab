import type {
  DailyVaultRecord,
  ExerciseSetSummary,
  PhysiologyProfile,
  WorkoutSummary,
} from '../types.js';
import { shiftIsoDate } from '../merge.js';
import { mean, sampleSd } from './hrv.js';

export interface SrpeLoadDay {
  date: string;
  dailyAu: number;
  weeklyTotalAu: number;
  weeklyChangePct: number | null;
  acuteEwma7d: number;
  /** Uncoupled chronic baseline excludes the last 7 days to eliminate mathematical coupling bias */
  chronicUncoupled28d: number | null;
  uncoupledAcwr: number | null;
  acwrGuardedReason: string | null;
  monotony: number | null;
  strain: number | null;
}

export interface AerobicPmcDay {
  date: string;
  dailyHrTss: number;
  ctl42d: number;
  atl7d: number;
  tsb: number;
  rampRateWeekly: number | null;
}

export interface AerobicZoneSummary {
  totalAerobicMinutes: number;
  weeklyAvgHours: number;
  zone12Pct: number;
  zone3Pct: number;
  zone45Pct: number;
  distributionModel: 'polarized' | 'pyramidal' | 'threshold_heavy' | 'insufficient_data';
  junkMilesWarning: boolean;
  note: string;
}

/**
 * Generates an inclusive dense YYYY-MM-DD calendar sequence from startIso to endIso.
 * Capped safely to avoid accidental infinite loops on malformed dates.
 */
function buildDenseDateSequence(startIso: string, endIso: string, maxDays = 4000): string[] {
  if (!startIso || !endIso || startIso > endIso) return [];
  const dates: string[] = [];
  let cursor = startIso;
  for (let i = 0; i < maxDays; i++) {
    dates.push(cursor);
    if (cursor >= endIso) break;
    cursor = shiftIsoDate(cursor, 1);
  }
  return dates;
}

function diffCalendarDays(earlierIso: string, laterIso: string): number {
  const a = new Date(earlierIso + 'T00:00:00Z').getTime();
  const b = new Date(laterIso + 'T00:00:00Z').getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Automatically estimates session RPE (1-10) from watch telemetry (Training Effect, avg HR, or sport type)
 * so Track A whole-body internal load works zero-friction without forcing manual entry.
 * Returns 0 for accidental micro-sessions (< 3 min).
 */
export function estimateAutoWorkoutSrpe(w: WorkoutSummary): number {
  if (w.durationMinutes < 3) return 0;

  const maxTe = Math.max(w.aerobicTe ?? 0, w.anaerobicTe ?? 0);
  if (maxTe > 0) {
    if (maxTe >= 4.0) return 9;
    if (maxTe >= 3.2) return 8;
    if (maxTe >= 2.5) return 7;
    if (maxTe >= 1.8) return 6;
    if (maxTe >= 1.0) return 5;
    return 4;
  }

  if (w.avgHr && w.avgHr > 0) {
    if (w.avgHr >= 165) return 8;
    if (w.avgHr >= 150) return 7;
    if (w.avgHr >= 135) return 6;
    if (w.avgHr >= 115) return 5;
    return 4;
  }

  switch (w.type) {
    case 'hiit':
      return 8;
    case 'badminton':
      return 7;
    case 'running':
    case 'cycling':
    case 'swimming':
    case 'strength':
      return 6;
    case 'walking':
      return 3;
    default:
      return 5;
  }
}

/**
 * Track A: Whole-body Internal Load (Foster sRPE x duration_min in AU).
 * Strictly isolated from hrTSS / TRIMP.
 * Iterates over dense calendar days so sparse historical activity-only days still decay accurately!
 */
export function computeSrpeLoadTrack(records: DailyVaultRecord[]): SrpeLoadDay[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];

  const loadByDate = new Map<string, number>();
  for (const rec of sorted) {
    const manualAu = rec.workoutContexts.reduce(
      (sum, wc) => sum + Math.max(0, wc.srpe) * Math.max(0, wc.durationMinutes),
      0
    );
    const matchedIds = new Set(rec.workoutContexts.map((wc) => wc.activityId));
    const autoAu = rec.garmin.workouts.reduce((sum, w) => {
      if (matchedIds.has(w.id) || w.durationMinutes < 3) return sum;
      return sum + estimateAutoWorkoutSrpe(w) * w.durationMinutes;
    }, 0);
    loadByDate.set(rec.date, manualAu + autoAu);
  }

  const denseDates = buildDenseDateSequence(sorted[0]!.date, sorted[sorted.length - 1]!.date);
  const denseLoads = denseDates.map((d) => loadByDate.get(d) ?? 0);

  const alpha7 = 2 / (7 + 1);
  const byDateResult = new Map<string, SrpeLoadDay>();
  let ewma7 = 0;

  for (let i = 0; i < denseDates.length; i++) {
    const date = denseDates[i]!;
    const load = denseLoads[i]!;
    ewma7 = i === 0 ? load : load * alpha7 + ewma7 * (1 - alpha7);

    const w7Slice = denseLoads.slice(Math.max(0, i - 6), i + 1);
    const weeklyTotalAu = w7Slice.reduce((a, b) => a + b, 0);

    const prevW7Slice = i >= 13 ? denseLoads.slice(i - 13, i - 6) : [];
    const prevWeeklyTotal = prevW7Slice.reduce((a, b) => a + b, 0);
    const weeklyChangePct =
      prevW7Slice.length === 7 && prevWeeklyTotal >= 200
        ? ((weeklyTotalAu - prevWeeklyTotal) / prevWeeklyTotal) * 100
        : null;

    // Uncoupled chronic baseline: days [i-27 .. i-7] (21 calendar days prior to acute 7d window)
    let chronicUncoupled: number | null = null;
    let uncoupledAcwr: number | null = null;
    let acwrGuardedReason: string | null = null;

    if (i < 27) {
      acwrGuardedReason = `冷啟動保護中（需 28 天歷史，目前第 ${i + 1} 天）`;
    } else {
      const priorWindow = denseLoads.slice(i - 27, i - 6); // 21 days
      chronicUncoupled = mean(priorWindow);
      if (chronicUncoupled < 35) {
        acwrGuardedReason = '低慢性負荷護欄啟動（日均 < 35 AU，暫停 ACWR 紅燈以免分母過小失真）';
      } else {
        uncoupledAcwr = ewma7 / chronicUncoupled;
      }
    }

    const sd7 = w7Slice.length === 7 ? sampleSd(w7Slice) : 0;
    const mean7 = w7Slice.length === 7 ? mean(w7Slice) : 0;
    const monotony = w7Slice.length === 7 && sd7 > 0 && mean7 > 0 ? mean7 / sd7 : null;
    const strain = monotony !== null ? weeklyTotalAu * monotony : null;

    byDateResult.set(date, {
      date,
      dailyAu: load,
      weeklyTotalAu,
      weeklyChangePct,
      acuteEwma7d: ewma7,
      chronicUncoupled28d: chronicUncoupled,
      uncoupledAcwr,
      acwrGuardedReason,
      monotony,
      strain,
    });
  }

  return sorted.map((rec) => byDateResult.get(rec.date)!).filter(Boolean);
}

/**
 * Compute normalized hrTSS for a single aerobic endurance workout (60 min @ LTHR = 100 TSS).
 */
export function computeWorkoutHrTss(workout: WorkoutSummary, profile: PhysiologyProfile): number {
  if (!workout.isAerobicEndurance || workout.durationMinutes <= 0) return 0;
  if (profile.betaBlockerActive) return 0;

  // Prefer calibrated zone-weighted estimation if zone seconds exist
  if (workout.hrZoneSeconds) {
    const [z1, z2, z3, z4, z5] = workout.hrZoneSeconds;
    const totalSec = z1 + z2 + z3 + z4 + z5;
    if (totalSec > 0) {
      // Normalized TSS/hour weights aligned to 60 min @ Z4 threshold ≈ 100 TSS
      const weightedHours = (z1 * 45 + z2 * 65 + z3 * 82 + z4 * 100 + z5 * 125) / 3600;
      return Math.round(weightedHours * 10) / 10;
    }
  }

  if (workout.avgHr && profile.lthr > profile.hrRestBaseline) {
    const denom =
      profile.zoneMethod === 'hrr'
        ? Math.max(1, profile.hrMax - profile.hrRestBaseline)
        : Math.max(1, profile.lthr - profile.hrRestBaseline);
    const intensityFactor = Math.max(
      0.4,
      Math.min(1.25, (workout.avgHr - profile.hrRestBaseline) / denom)
    );
    const hours = workout.durationMinutes / 60;
    return Math.round(hours * intensityFactor * intensityFactor * 100 * 10) / 10;
  }

  return 0;
}

/**
 * Track B: Aerobic Cardiovascular Banister PMC (CTL 42d / ATL 7d / TSB) using hrTSS ONLY.
 * Uses dense calendar days so sparse historical activity records decay realistically.
 */
export function computeAerobicPmcTrack(
  records: DailyVaultRecord[],
  profile: PhysiologyProfile
): AerobicPmcDay[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];

  const tssByDate = new Map<string, number>();
  for (const rec of sorted) {
    const dailyHrTss = rec.garmin.workouts
      .filter((w) => w.isAerobicEndurance)
      .reduce((sum, w) => sum + computeWorkoutHrTss(w, profile), 0);
    tssByDate.set(rec.date, dailyHrTss);
  }

  const denseDates = buildDenseDateSequence(sorted[0]!.date, sorted[sorted.length - 1]!.date);
  const decayCtl = Math.exp(-1 / 42);
  const decayAtl = Math.exp(-1 / 7);

  let ctl = 0;
  let atl = 0;
  const denseCtlHistory: number[] = [];
  const byDateResult = new Map<string, AerobicPmcDay>();

  for (let i = 0; i < denseDates.length; i++) {
    const date = denseDates[i]!;
    const dailyHrTss = tssByDate.get(date) ?? 0;

    const tsb = ctl - atl; // Pre-workout form for today
    ctl = ctl * decayCtl + dailyHrTss * (1 - decayCtl);
    atl = atl * decayAtl + dailyHrTss * (1 - decayAtl);
    const ctlRounded = Math.round(ctl * 10) / 10;
    denseCtlHistory.push(ctlRounded);

    const rampRateWeekly = i >= 7 ? ctlRounded - denseCtlHistory[i - 7]! : null;

    byDateResult.set(date, {
      date,
      dailyHrTss,
      ctl42d: ctlRounded,
      atl7d: Math.round(atl * 10) / 10,
      tsb: Math.round(tsb * 10) / 10,
      rampRateWeekly: rampRateWeekly !== null ? Math.round(rampRateWeekly * 10) / 10 : null,
    });
  }

  return sorted.map((rec) => byDateResult.get(rec.date)!).filter(Boolean);
}

/**
 * Aerobic-only 3-Zone Intensity Distribution (Seiler model).
 * Uses calendar-date cutoff and strictly filters out strength training.
 */
export function computeAerobicZoneDistribution(
  records: DailyVaultRecord[],
  windowDays = 28
): AerobicZoneSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = sorted[sorted.length - 1]?.date;
  const cutoff = latestDate ? shiftIsoDate(latestDate, -(windowDays - 1)) : '';
  const slice = latestDate ? sorted.filter((r) => r.date >= cutoff) : [];

  let z12 = 0,
    z3 = 0,
    z45 = 0;

  for (const rec of slice) {
    for (const w of rec.garmin.workouts) {
      if (!w.isAerobicEndurance || !w.hrZoneSeconds) continue;
      z12 += w.hrZoneSeconds[0] + w.hrZoneSeconds[1];
      z3 += w.hrZoneSeconds[2];
      z45 += w.hrZoneSeconds[3] + w.hrZoneSeconds[4];
    }
  }

  const totalSec = z12 + z3 + z45;
  const totalMinutes = totalSec / 60;
  const effectiveSpanDays =
    slice.length > 0 && latestDate
      ? Math.min(windowDays, Math.max(1, diffCalendarDays(slice[0]!.date, latestDate) + 1))
      : 7;
  const weeks = Math.max(1, effectiveSpanDays / 7);
  const weeklyAvgHours = totalMinutes / 60 / weeks;

  if (totalMinutes < 30) {
    return {
      totalAerobicMinutes: Math.round(totalMinutes),
      weeklyAvgHours: Math.round(weeklyAvgHours * 10) / 10,
      zone12Pct: 0,
      zone3Pct: 0,
      zone45Pct: 0,
      distributionModel: 'insufficient_data',
      junkMilesWarning: false,
      note: '近期耐力有氧紀錄不足 30 分鐘，暫不判定強度分佈。',
    };
  }

  const zone12Pct = Math.round((z12 / totalSec) * 100);
  const zone3Pct = Math.round((z3 / totalSec) * 100);
  const zone45Pct = 100 - zone12Pct - zone3Pct;

  let distributionModel: AerobicZoneSummary['distributionModel'] = 'pyramidal';
  if (zone12Pct >= 75 && zone45Pct >= zone3Pct) {
    distributionModel = 'polarized';
  } else if (zone3Pct >= 35) {
    distributionModel = 'threshold_heavy';
  }

  // Only flag Junk Miles if weekly aerobic volume >= 5h AND Zone 3 exceeds 30%
  const junkMilesWarning = weeklyAvgHours >= 5 && zone3Pct > 30;
  const note = junkMilesWarning
    ? `週均耐力有氧達 ${weeklyAvgHours.toFixed(1)} 小時且 Zone 3 達 ${zone3Pct}%，建議依 %LTHR 校準並將輕鬆跑降回純 Zone 2。`
    : weeklyAvgHours < 5 && zone3Pct > 25
      ? `週均有氧 ${weeklyAvgHours.toFixed(1)} 小時（<5h），適量 Zone 3 屬高時間效率金字塔分佈，非無效垃圾跑量。`
      : `目前呈現${distributionModel === 'polarized' ? '極化' : '金字塔'}分佈（僅計入耐力有氧，已排除重訓）。`;

  return {
    totalAerobicMinutes: Math.round(totalMinutes),
    weeklyAvgHours: Math.round(weeklyAvgHours * 10) / 10,
    zone12Pct,
    zone3Pct,
    zone45Pct,
    distributionModel,
    junkMilesWarning,
    note,
  };
}

export interface PendingSrpeWorkout {
  date: string;
  activityId: string;
  type: WorkoutSummary['type'];
  name: string;
  durationMinutes: number;
}

export type SportAccent = 'blue' | 'orange' | 'green' | 'cyan' | 'teal' | 'purple' | 'rose';

export type SportFamily =
  | 'running'
  | 'racket'
  | 'strength'
  | 'snow'
  | 'cycling'
  | 'swimming'
  | 'mobility'
  | 'hiking'
  | 'walking'
  | 'cardio'
  | 'team'
  | 'other';

export type SportTimeWindow = 7 | 30 | 180 | 365 | 'all';

export type SportGranularity = 'session' | 'week' | 'month';

export type SportTrendMetric =
  | 'au'
  | 'duration'
  | 'movingDuration'
  | 'distance'
  | 'pace'
  | 'swimPace'
  | 'speed'
  | 'maxSpeed'
  | 'hr'
  | 'maxHr'
  | 'ef'
  | 'calories'
  | 'aerobicTe'
  | 'anaerobicTe'
  | 'garminLoad'
  | 'z45'
  | 'z45Pct'
  | 'elevationGain'
  | 'elevationLoss'
  | 'cadence'
  | 'power'
  | 'sets'
  | 'reps'
  | 'rir'
  | 'volumeLoad'
  | 'bodyBatteryDelta'
  | 'hrTss'
  | 'laps';

export type MetricAggregation =
  | 'sum'
  | 'duration_weighted_avg'
  | 'distance_weighted_avg'
  | 'set_weighted_avg'
  | 'max'
  | 'ratio_from_sums';

export interface MetricSemantics {
  id: SportTrendMetric;
  label: string;
  shortLabel: string;
  unit: string;
  aggregation: MetricAggregation;
  invertYAxis: boolean;
  betterDirection: 'higher' | 'lower' | 'target_range' | 'context';
}

export const METRIC_SEMANTICS: Record<SportTrendMetric, MetricSemantics> = {
  au: {
    id: 'au',
    label: '內部負荷 AU',
    shortLabel: '負荷 AU',
    unit: 'AU',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  duration: {
    id: 'duration',
    label: '運動時長',
    shortLabel: '時長',
    unit: '分',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  movingDuration: {
    id: 'movingDuration',
    label: '實際移動時間',
    shortLabel: '移動時長',
    unit: '分',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  distance: {
    id: 'distance',
    label: '運動距離',
    shortLabel: '距離',
    unit: 'km',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  pace: {
    id: 'pace',
    label: '平均配速',
    shortLabel: '配速',
    unit: '/km',
    aggregation: 'distance_weighted_avg',
    invertYAxis: true,
    betterDirection: 'lower',
  },
  swimPace: {
    id: 'swimPace',
    label: '百米配速',
    shortLabel: '配速/100m',
    unit: '/100m',
    aggregation: 'distance_weighted_avg',
    invertYAxis: true,
    betterDirection: 'lower',
  },
  speed: {
    id: 'speed',
    label: '平均時速',
    shortLabel: '均速',
    unit: 'km/h',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  maxSpeed: {
    id: 'maxSpeed',
    label: '最高時速',
    shortLabel: '極速',
    unit: 'km/h',
    aggregation: 'max',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  hr: {
    id: 'hr',
    label: '平均心率',
    shortLabel: '均心率',
    unit: 'bpm',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'context',
  },
  maxHr: {
    id: 'maxHr',
    label: '峰值心率',
    shortLabel: '峰值心率',
    unit: 'bpm',
    aggregation: 'max',
    invertYAxis: false,
    betterDirection: 'context',
  },
  ef: {
    id: 'ef',
    label: '有氧效率 EF',
    shortLabel: '有氧 EF',
    unit: '',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  calories: {
    id: 'calories',
    label: '消耗熱量',
    shortLabel: '熱量',
    unit: 'kcal',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  aerobicTe: {
    id: 'aerobicTe',
    label: '有氧訓練效果',
    shortLabel: '有氧 TE',
    unit: '',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'context',
  },
  anaerobicTe: {
    id: 'anaerobicTe',
    label: '無氧訓練效果',
    shortLabel: '無氧 TE',
    unit: '',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'context',
  },
  garminLoad: {
    id: 'garminLoad',
    label: 'Garmin EPOC 負荷',
    shortLabel: 'Garmin 負荷',
    unit: '',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  z45: {
    id: 'z45',
    label: 'Z4–Z5 高強度',
    shortLabel: 'Z4–5 高強度',
    unit: '分',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  z45Pct: {
    id: 'z45Pct',
    label: 'Z4–Z5 佔比',
    shortLabel: '高強度 %',
    unit: '%',
    aggregation: 'ratio_from_sums',
    invertYAxis: false,
    betterDirection: 'context',
  },
  elevationGain: {
    id: 'elevationGain',
    label: '累計爬升',
    shortLabel: '爬升',
    unit: 'm',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  elevationLoss: {
    id: 'elevationLoss',
    label: '累計滑降落差',
    shortLabel: '滑降落差',
    unit: 'm',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  cadence: {
    id: 'cadence',
    label: '平均步頻／踏頻',
    shortLabel: '步頻',
    unit: 'spm',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'context',
  },
  power: {
    id: 'power',
    label: '平均功率',
    shortLabel: '功率',
    unit: 'W',
    aggregation: 'duration_weighted_avg',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  sets: {
    id: 'sets',
    label: '有效組數',
    shortLabel: '組數',
    unit: '組',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'target_range',
  },
  reps: {
    id: 'reps',
    label: '總次數 Reps',
    shortLabel: '總次數',
    unit: '次',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  rir: {
    id: 'rir',
    label: '保留次數 RIR',
    shortLabel: 'RIR',
    unit: '',
    aggregation: 'set_weighted_avg',
    invertYAxis: false,
    betterDirection: 'target_range',
  },
  volumeLoad: {
    id: 'volumeLoad',
    label: '訓練總噸數',
    shortLabel: '總噸數',
    unit: 'kg',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'higher',
  },
  bodyBatteryDelta: {
    id: 'bodyBatteryDelta',
    label: '單次耗電量 (BB)',
    shortLabel: '電量消耗',
    unit: '格',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  hrTss: {
    id: 'hrTss',
    label: '有氧 hrTSS',
    shortLabel: 'hrTSS',
    unit: 'TSS',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'context',
  },
  laps: {
    id: 'laps',
    label: '滑行／分段趟數',
    shortLabel: '趟數',
    unit: '趟',
    aggregation: 'sum',
    invertYAxis: false,
    betterDirection: 'higher',
  },
};

export interface SportMeta {
  key: string;
  rawTypeKey?: string;
  label: string;
  icon: string;
  accent: SportAccent;
  family: SportFamily;
  isDistanceSport: boolean;
  lowerBodyLoad: 'high' | 'moderate' | 'low' | 'none' | 'context';
  loadTrack: 'A_and_B' | 'A_only' | 'recovery';
}

export interface SportSessionPoint {
  id: string;
  date: string;
  startTimeLocal?: string;
  name: string;
  type: WorkoutSummary['type'];
  rawActivityType?: string;
  sportKey: string;
  sportLabel: string;
  sportIcon: string;
  sportAccent: SportAccent;
  sportFamily: SportFamily;
  durationMinutes: number;
  movingDurationMinutes: number | null;
  distanceKm: number | null;
  avgPaceSecPerKm: number | null;
  swimPaceSecPer100m: number | null;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  elevationGainM: number | null;
  elevationLossM: number | null;
  maxElevationM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  activeCalories: number | null;
  steps: number | null;
  avgCadence: number | null;
  cadenceUnit?: 'spm' | 'rpm' | 'strokes';
  avgStrideLengthCm: number | null;
  avgPowerW: number | null;
  avgGroundContactTimeMs: number | null;
  avgVerticalOscillationCm: number | null;
  activityTrainingLoad: number | null;
  bodyBatteryDelta: number | null;
  vo2MaxValue: number | null;
  aerobicTe: number | null;
  anaerobicTe: number | null;
  trainingEffectLabel?: string;
  lapCount: number | null;
  waterEstimatedMl: number | null;
  locationName?: string;
  efficiencyFactor: number | null;
  hrTss: number | null;
  z45Minutes: number | null;
  z45Pct: number | null;
  au: number;
  srpe: number;
  isManualSrpe: boolean;
  hrZoneSeconds?: [number, number, number, number, number];
  totalSets?: number;
  totalReps?: number;
  volumeLoadKg?: number;
  rir?: number;
  muscleGroups?: string[];
  exerciseSetsSummary?: ExerciseSetSummary[];
  painFlag?: { location: string; severity: number };
}

export interface SportPeriodComparison {
  prevSessions: number;
  sessionsDelta: number;
  durationPct: number | null;
  loadPct: number | null;
  distancePct: number | null;
  caloriesPct: number | null;
  hrDelta: number | null;
  paceDeltaSec: number | null;
}

export interface SportCategoryAnalytics {
  key: string;
  rawTypeKey?: string;
  label: string;
  icon: string;
  accent: SportAccent;
  family: SportFamily;
  isDistanceSport: boolean;
  lowerBodyLoad: SportMeta['lowerBodyLoad'];
  loadTrack: SportMeta['loadTrack'];
  sessions: number;
  sessions28d: number;
  lastDate: string;
  totalMinutes: number;
  totalMovingMinutes: number;
  avgMinutes: number;
  longestMinutes: number;
  totalDistanceKm: number;
  totalCalories: number;
  totalElevationGainM: number;
  totalElevationLossM: number;
  totalLaps: number;
  totalGarminLoad: number;
  totalHrTss: number;
  totalBbDrain: number;
  avgHr: number | null;
  peakHr: number | null;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  avgCadence: number | null;
  cadenceUnit?: 'spm' | 'rpm' | 'strokes';
  avgStrideLengthCm: number | null;
  avgPowerW: number | null;
  avgAerobicTe: number | null;
  avgAnaerobicTe: number | null;
  highIntensityZ45Minutes: number;
  z45Pct: number | null;
  avgPaceSecPerKm: number | null;
  swimPaceSecPer100m: number | null;
  efficiencyFactor: number | null;
  efTrendPct: number | null;
  totalSets: number;
  totalReps: number;
  totalVolumeLoadKg: number;
  weeklySets: number;
  avgRir: number | null;
  recentMuscleGroups72h: string[];
  topExercises: Array<{ category: string; sets: number; reps: number }>;
  locations: string[];
  srpeTotalAu: number;
  avgAuPerSession: number;
  /** % change between earlier half and recent half of sessions (requires >= 2 sessions) */
  loadTrendPct: number | null;
  /** bpm change between earlier half and recent half avg HR (requires >= 2 sessions with HR) */
  hrTrendDelta: number | null;
  /** % change in session duration between earlier and recent half */
  durationTrendPct: number | null;
  /** Period-over-period delta against previous equal-length window (when window !== 'all') */
  periodComparison: SportPeriodComparison | null;
  /** Cumulative seconds spent in HR zones Z1..Z5 across sessions of this sport */
  hrZoneTotalsSec: [number, number, number, number, number];
  /** Sport-specific plain-Chinese coaching insights */
  insights: string[];
  /** Chronological session timeline for trend charts & full history */
  points: SportSessionPoint[];
}

export interface SportWindowAnalytics {
  window: SportTimeWindow;
  startDate: string | null;
  endDate: string | null;
  earliestVaultDate: string | null;
  vaultSpanDays: number;
  totalSessions: number;
  totalMinutes: number;
  totalDistanceKm: number;
  totalCalories: number;
  totalAu: number;
  periodComparison: SportPeriodComparison | null;
  categories: SportCategoryAnalytics[];
  sessions: SportSessionPoint[];
}

export interface SportSeriesBucket {
  key: string;
  label: string;
  dateRangeLabel: string;
  value: number;
  sessionCount: number;
  avgHr: number | null;
  totalMinutes: number;
  samplePoint?: SportSessionPoint;
}

export interface SportBreakdownSummary {
  windowDays: number;
  running: {
    sessions: number;
    totalDistanceKm: number;
    totalMinutes: number;
    avgPaceSecPerKm: number | null;
    avgHr: number | null;
    avgAerobicTe: number | null;
    /** Aerobic Efficiency Factor = speed (m/min) / avgHr; higher indicates better aerobic efficiency */
    efficiencyFactor: number | null;
    /** % change from earlier half of window to recent half (>= 4 runs with EF required) */
    efTrendPct: number | null;
    srpeTotalAu: number;
  };
  badminton: {
    sessions: number;
    totalMinutes: number;
    avgHr: number | null;
    peakHr: number | null;
    highIntensityZ45Minutes: number;
    avgAnaerobicTe: number | null;
    srpeTotalAu: number;
  };
  strength: {
    sessions: number;
    totalMinutes: number;
    weeklySets: number;
    avgRir: number | null;
    srpeTotalAu: number;
    recentMuscleGroups72h: string[];
  };
  /** Dynamic granular analytics across ALL sports recorded */
  categories?: SportCategoryAnalytics[];
  /** Daily energy expenditure (kcal) & WHO weekly intensity minutes (target 150m/wk) */
  dailyEnergy?: {
    latestTotalKcal: number | null;
    latestActiveKcal: number | null;
    latestBmrKcal: number | null;
    avgTotalKcal7d: number | null;
    avgActiveKcal7d: number | null;
    avgBmrKcal7d: number | null;
    weeklyIntensityMinutes: number;
    weeklyIntensityGoal: number;
  };
  /** Workouts in the last 3 days missing an Activity-Bound sRPE entry */
  pendingSrpeWorkouts: PendingSrpeWorkout[];
  /** Warns when lower-body strength overlaps with high lower-body impact sports within 72h */
  lowerBodyOverlapWarning: string | null;
}

type CatalogEntry = Omit<SportMeta, 'key' | 'rawTypeKey'>;

/**
 * Granular Garmin rawActivityType catalog (preserving distinct sub-types like
 * treadmill_running vs running, resort_snowboarding vs backcountry_snowboarding, badminton vs tennis).
 */
const RAW_SPORT_CATALOG: Record<string, CatalogEntry> = {
  // Running sub-types
  running: {
    label: '戶外跑步',
    icon: '🏃',
    accent: 'blue',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_and_B',
  },
  street_running: {
    label: '公路路跑',
    icon: '🏃',
    accent: 'blue',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_and_B',
  },
  treadmill_running: {
    label: '跑步機',
    icon: '🏃',
    accent: 'cyan',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_and_B',
  },
  indoor_running: {
    label: '室內跑步',
    icon: '🏃',
    accent: 'cyan',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_and_B',
  },
  trail_running: {
    label: '越野跑',
    icon: '🏔️',
    accent: 'green',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_and_B',
  },
  track_running: {
    label: '田徑場跑步',
    icon: '🏟️',
    accent: 'blue',
    family: 'running',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_and_B',
  },

  // Snow sports sub-types
  resort_snowboarding: {
    label: '雪場單板滑雪',
    icon: '🏂',
    accent: 'cyan',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  backcountry_snowboarding: {
    label: '野雪單板滑雪',
    icon: '🏂',
    accent: 'blue',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  snowboarding: {
    label: '單板滑雪',
    icon: '🏂',
    accent: 'cyan',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  resort_skiing: {
    label: '雪場雙板滑雪',
    icon: '⛷️',
    accent: 'cyan',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  backcountry_skiing: {
    label: '野雪雙板滑雪',
    icon: '⛷️',
    accent: 'blue',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  alpine_skiing: {
    label: '高山雙板滑雪',
    icon: '⛷️',
    accent: 'cyan',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  cross_country_skiing: {
    label: '越野滑雪',
    icon: '⛷️',
    accent: 'blue',
    family: 'snow',
    isDistanceSport: true,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_and_B',
  },

  // Racket sub-types
  badminton: {
    label: '羽球',
    icon: '🏸',
    accent: 'orange',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  tennis: {
    label: '網球',
    icon: '🎾',
    accent: 'orange',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  table_tennis: {
    label: '桌球',
    icon: '🏓',
    accent: 'orange',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'low',
    loadTrack: 'A_only',
  },
  pickleball: {
    label: '匹克球',
    icon: '🏓',
    accent: 'orange',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  squash: {
    label: '壁球',
    icon: '🎾',
    accent: 'rose',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  racket_sports: {
    label: '持拍球類',
    icon: '🎾',
    accent: 'orange',
    family: 'racket',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },

  // Strength & Cardio sub-types
  strength_training: {
    label: '肌力訓練',
    icon: '🏋️',
    accent: 'green',
    family: 'strength',
    isDistanceSport: false,
    lowerBodyLoad: 'context',
    loadTrack: 'A_only',
  },
  functional_strength: {
    label: '功能性肌力',
    icon: '🏋️',
    accent: 'green',
    family: 'strength',
    isDistanceSport: false,
    lowerBodyLoad: 'context',
    loadTrack: 'A_only',
  },
  weight_training: {
    label: '重量訓練',
    icon: '🏋️',
    accent: 'green',
    family: 'strength',
    isDistanceSport: false,
    lowerBodyLoad: 'context',
    loadTrack: 'A_only',
  },
  hiit: {
    label: 'HIIT 高強度間歇',
    icon: '🔥',
    accent: 'rose',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  indoor_cardio: {
    label: '室內有氧',
    icon: '🔥',
    accent: 'rose',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  cardio_training: {
    label: '心肺有氧',
    icon: '🔥',
    accent: 'rose',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  elliptical: {
    label: '滑步機',
    icon: '🔥',
    accent: 'orange',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'low',
    loadTrack: 'A_only',
  },
  stair_climbing: {
    label: '登階機',
    icon: '🪜',
    accent: 'orange',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  jump_rope: {
    label: '跳繩',
    icon: '🪢',
    accent: 'rose',
    family: 'cardio',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },

  // Mobility & Recovery
  mobility: {
    label: '活動度訓練',
    icon: '🧘',
    accent: 'teal',
    family: 'mobility',
    isDistanceSport: false,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  stretching: {
    label: '伸展放鬆',
    icon: '🧘',
    accent: 'teal',
    family: 'mobility',
    isDistanceSport: false,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  yoga: {
    label: '瑜珈',
    icon: '🧘',
    accent: 'purple',
    family: 'mobility',
    isDistanceSport: false,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  pilates: {
    label: '皮拉提斯',
    icon: '🤸',
    accent: 'purple',
    family: 'mobility',
    isDistanceSport: false,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  breathwork: {
    label: '呼吸放鬆',
    icon: '🌬️',
    accent: 'teal',
    family: 'mobility',
    isDistanceSport: false,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },

  // Cycling sub-types
  cycling: {
    label: '戶外單車',
    icon: '🚴',
    accent: 'blue',
    family: 'cycling',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  road_biking: {
    label: '公路車',
    icon: '🚴',
    accent: 'blue',
    family: 'cycling',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  indoor_cycling: {
    label: '室內飛輪／訓練台',
    icon: '🚴',
    accent: 'cyan',
    family: 'cycling',
    isDistanceSport: false,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  virtual_ride: {
    label: '虛擬騎乘',
    icon: '🚴',
    accent: 'cyan',
    family: 'cycling',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  mountain_biking: {
    label: '登山車',
    icon: '🚵',
    accent: 'green',
    family: 'cycling',
    isDistanceSport: true,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_and_B',
  },
  gravel_cycling: {
    label: '礫石公路車',
    icon: '🚴',
    accent: 'green',
    family: 'cycling',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },

  // Swimming sub-types
  lap_swimming: {
    label: '泳池游泳',
    icon: '🏊',
    accent: 'cyan',
    family: 'swimming',
    isDistanceSport: true,
    lowerBodyLoad: 'none',
    loadTrack: 'A_and_B',
  },
  open_water_swimming: {
    label: '開放水域游泳',
    icon: '🏊',
    accent: 'blue',
    family: 'swimming',
    isDistanceSport: true,
    lowerBodyLoad: 'none',
    loadTrack: 'A_and_B',
  },
  swimming: {
    label: '游泳',
    icon: '🏊',
    accent: 'cyan',
    family: 'swimming',
    isDistanceSport: true,
    lowerBodyLoad: 'none',
    loadTrack: 'A_and_B',
  },

  // Hiking, Walking, Climbing, Rowing, Team
  hiking: {
    label: '登山健行',
    icon: '🥾',
    accent: 'green',
    family: 'hiking',
    isDistanceSport: true,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  mountaineering: {
    label: '高山攀登',
    icon: '🏔️',
    accent: 'green',
    family: 'hiking',
    isDistanceSport: true,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  walking: {
    label: '步行健走',
    icon: '🚶',
    accent: 'teal',
    family: 'walking',
    isDistanceSport: true,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  casual_walking: {
    label: '輕鬆散步',
    icon: '🚶',
    accent: 'teal',
    family: 'walking',
    isDistanceSport: true,
    lowerBodyLoad: 'none',
    loadTrack: 'recovery',
  },
  speed_walking: {
    label: '快走',
    icon: '🚶',
    accent: 'teal',
    family: 'walking',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'recovery',
  },
  bouldering: {
    label: '抱石',
    icon: '🧗',
    accent: 'orange',
    family: 'other',
    isDistanceSport: false,
    lowerBodyLoad: 'low',
    loadTrack: 'A_only',
  },
  indoor_climbing: {
    label: '室內攀岩',
    icon: '🧗',
    accent: 'orange',
    family: 'other',
    isDistanceSport: false,
    lowerBodyLoad: 'low',
    loadTrack: 'A_only',
  },
  indoor_rowing: {
    label: '划船機',
    icon: '🚣',
    accent: 'cyan',
    family: 'cardio',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  rowing: {
    label: '划船',
    icon: '🚣',
    accent: 'cyan',
    family: 'cardio',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_and_B',
  },
  basketball: {
    label: '籃球',
    icon: '🏀',
    accent: 'orange',
    family: 'team',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  soccer: {
    label: '足球',
    icon: '⚽',
    accent: 'green',
    family: 'team',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  volleyball: {
    label: '排球',
    icon: '🏐',
    accent: 'orange',
    family: 'team',
    isDistanceSport: false,
    lowerBodyLoad: 'high',
    loadTrack: 'A_only',
  },
  baseball: {
    label: '棒球',
    icon: '⚾',
    accent: 'orange',
    family: 'team',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  surfing: {
    label: '衝浪',
    icon: '🏄',
    accent: 'cyan',
    family: 'other',
    isDistanceSport: false,
    lowerBodyLoad: 'moderate',
    loadTrack: 'A_only',
  },
  stand_up_paddleboarding: {
    label: '立槳 SUP',
    icon: '🏄',
    accent: 'cyan',
    family: 'other',
    isDistanceSport: true,
    lowerBodyLoad: 'low',
    loadTrack: 'A_only',
  },
};

function humanizeRawKey(rawKey: string): string {
  return rawKey
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Granular sport classifier:
 * 1. Primary key = normalized Garmin `rawActivityType` (strips `_v2` firmware suffix so same sport doesn't split,
 *    while preserving true sub-types such as `treadmill_running` vs `running` or `badminton` vs `tennis`).
 * 2. Fallback for legacy / Health Connect / manual records without `rawActivityType`: aligns to canonical keys
 *    (e.g. strength -> `strength_training`) so records unify cleanly.
 */
export function classifyWorkoutSport(
  w: Pick<WorkoutSummary, 'type' | 'name' | 'rawActivityType'> & { distanceMeters?: number }
): SportMeta {
  const rawNormalized = (w.rawActivityType ?? '')
    .trim()
    .toLowerCase()
    .replace(/_v\d+$/, '');
  const name = (w.name ?? '').trim();
  const nameLower = name.toLowerCase();

  // 1. Exact granular match from Garmin rawActivityType
  if (rawNormalized && rawNormalized !== 'other') {
    const exact = RAW_SPORT_CATALOG[rawNormalized];
    if (exact) {
      return { key: rawNormalized, rawTypeKey: rawNormalized, ...exact };
    }
    // Partial prefix/family inference for unseen Garmin raw typeKeys (still keeps its own distinct key!)
    const family: SportFamily = /run/.test(rawNormalized)
      ? 'running'
      : /snowboard|ski/.test(rawNormalized)
        ? 'snow'
        : /badminton|tennis|squash|pickleball|racket|racquet/.test(rawNormalized)
          ? 'racket'
          : /strength|weight/.test(rawNormalized)
            ? 'strength'
            : /cycl|bik|ride|spin/.test(rawNormalized)
              ? 'cycling'
              : /swim/.test(rawNormalized)
                ? 'swimming'
                : /mobility|stretch|yoga|pilates|breath/.test(rawNormalized)
                  ? 'mobility'
                  : /hik|mountain/.test(rawNormalized)
                    ? 'hiking'
                    : /walk/.test(rawNormalized)
                      ? 'walking'
                      : /hiit|cardio|row|elliptical|stair|jump/.test(rawNormalized)
                        ? 'cardio'
                        : /basketball|soccer|football|volleyball|baseball/.test(rawNormalized)
                          ? 'team'
                          : 'other';

    const iconByFamily: Record<SportFamily, string> = {
      running: '🏃',
      racket: '🎾',
      strength: '🏋️',
      snow: '🏂',
      cycling: '🚴',
      swimming: '🏊',
      mobility: '🧘',
      hiking: '🥾',
      walking: '🚶',
      cardio: '🔥',
      team: '🏀',
      other: '🏅',
    };
    const accentByFamily: Record<SportFamily, SportAccent> = {
      running: 'blue',
      racket: 'orange',
      strength: 'green',
      snow: 'cyan',
      cycling: 'blue',
      swimming: 'cyan',
      mobility: 'teal',
      hiking: 'green',
      walking: 'teal',
      cardio: 'rose',
      team: 'orange',
      other: 'purple',
    };

    return {
      key: rawNormalized,
      rawTypeKey: rawNormalized,
      label: humanizeRawKey(rawNormalized),
      icon: iconByFamily[family],
      accent: accentByFamily[family],
      family,
      isDistanceSport:
        ['running', 'snow', 'cycling', 'swimming', 'hiking', 'walking'].includes(family) ||
        Boolean(w.distanceMeters && w.distanceMeters > 0),
      lowerBodyLoad: ['running', 'snow', 'racket', 'team'].includes(family)
        ? 'high'
        : family === 'hiking' || family === 'cardio'
          ? 'moderate'
          : family === 'strength'
            ? 'context'
            : 'none',
      loadTrack:
        family === 'running' || family === 'cycling' || family === 'swimming'
          ? 'A_and_B'
          : family === 'mobility' || family === 'walking'
            ? 'recovery'
            : 'A_only',
    };
  }

  // 2. Fallback when rawActivityType is absent or 'other' (legacy records / Health Connect / manual)
  const pick = (catalogKey: string): SportMeta => ({
    key: catalogKey,
    rawTypeKey: catalogKey,
    ...RAW_SPORT_CATALOG[catalogKey]!,
  });

  if (/野雪.*單板|backcountry.*snowboard/.test(nameLower)) return pick('backcountry_snowboarding');
  if (/度假村.*單板|雪場.*單板|resort.*snowboard/.test(nameLower)) return pick('resort_snowboarding');
  if (/snowboard|單板|雪板/.test(nameLower)) return pick('resort_snowboarding');
  if (/野雪.*雙板|backcountry.*ski/.test(nameLower)) return pick('backcountry_skiing');
  if (/ski|雙板|滑雪/.test(nameLower)) return pick('resort_skiing');

  if (/pilates|皮拉提斯/.test(nameLower)) return pick('pilates');
  if (/yoga|瑜珈|瑜伽/.test(nameLower)) return pick('yoga');
  if (/stretch|伸展|放鬆|暖身|滾筒/.test(nameLower)) return pick('stretching');
  if (/mobility|活動度/.test(nameLower)) return pick('mobility');

  if (/table.?tennis|桌球/.test(nameLower)) return pick('table_tennis');
  if (/pickleball|匹克球/.test(nameLower)) return pick('pickleball');
  if (/squash|壁球/.test(nameLower)) return pick('squash');
  if (/tennis|網球/.test(nameLower)) return pick('tennis');
  if (w.type === 'badminton' || /badminton|羽球|羽毛球/.test(nameLower)) return pick('badminton');

  if (w.type === 'running' || /run|跑步|慢跑|越野跑|路跑|跑步機/.test(nameLower)) {
    if (/跑步機|treadmill|室內跑/.test(nameLower)) return pick('treadmill_running');
    if (/越野跑|trail/.test(nameLower)) return pick('trail_running');
    if (/田徑|track/.test(nameLower)) return pick('track_running');
    return pick('running');
  }

  if (w.type === 'strength' || /strength|weight|重訓|肌力|舉重|健身/.test(nameLower)) {
    return pick('strength_training');
  }

  if (w.type === 'cycling' || /cycl|bike|bik|單車|騎車|自行車|飛輪/.test(nameLower)) {
    if (/飛輪|室內|訓練台|indoor|spin/.test(nameLower)) return pick('indoor_cycling');
    if (/登山車|mtb|mountain/.test(nameLower)) return pick('mountain_biking');
    return pick('cycling');
  }

  if (w.type === 'swimming' || /swim|游泳/.test(nameLower)) {
    if (/開放水域|海泳|open.?water/.test(nameLower)) return pick('open_water_swimming');
    return pick('lap_swimming');
  }

  if (/hik|mountain|登山|健行|爬山|百岳/.test(nameLower)) return pick('hiking');
  if (w.type === 'walking' || /walk|步行|散步|健走/.test(nameLower)) return pick('walking');
  if (w.type === 'hiit' || /hiit|tabata|間歇/.test(nameLower)) return pick('hiit');
  if (/cardio|室內有氧/.test(nameLower)) return pick('indoor_cardio');
  if (/boulder|抱石/.test(nameLower)) return pick('bouldering');
  if (/climb|攀岩/.test(nameLower)) return pick('indoor_climbing');
  if (/row|划船/.test(nameLower)) return pick('indoor_rowing');
  if (/basketball|籃球/.test(nameLower)) return pick('basketball');
  if (/soccer|football|足球/.test(nameLower)) return pick('soccer');
  if (/volleyball|排球/.test(nameLower)) return pick('volleyball');
  if (/surf|衝浪/.test(nameLower)) return pick('surfing');

  const fallbackLabel = name || '其他運動';
  return {
    key: `custom:${fallbackLabel.toLowerCase()}`,
    label: fallbackLabel,
    icon: '🏅',
    accent: 'purple',
    family: 'other',
    isDistanceSport: Boolean(w.distanceMeters && w.distanceMeters > 0),
    lowerBodyLoad: 'context',
    loadTrack: 'A_only',
  };
}

export function formatPaceMinSec(secPerKm: number | null): string {
  if (secPerKm === null || !Number.isFinite(secPerKm) || secPerKm <= 0) return '—';
  const rounded = Math.round(secPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} /km`;
}

export function formatSwimPace100m(secPer100m: number | null): string {
  if (secPer100m === null || !Number.isFinite(secPer100m) || secPer100m <= 0) return '—';
  const rounded = Math.round(secPer100m);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} /100m`;
}

function getPointMetricRaw(p: SportSessionPoint, metric: SportTrendMetric): number | null {
  switch (metric) {
    case 'au':
      return p.au > 0 ? p.au : null;
    case 'duration':
      return p.durationMinutes > 0 ? p.durationMinutes : null;
    case 'movingDuration':
      return p.movingDurationMinutes && p.movingDurationMinutes > 0 ? p.movingDurationMinutes : null;
    case 'distance':
      return p.distanceKm && p.distanceKm > 0 ? p.distanceKm : null;
    case 'pace':
      return p.avgPaceSecPerKm && p.avgPaceSecPerKm > 0 ? p.avgPaceSecPerKm : null;
    case 'swimPace':
      return p.swimPaceSecPer100m && p.swimPaceSecPer100m > 0 ? p.swimPaceSecPer100m : null;
    case 'speed':
      return p.avgSpeedKmh && p.avgSpeedKmh > 0 ? p.avgSpeedKmh : null;
    case 'maxSpeed':
      return p.maxSpeedKmh && p.maxSpeedKmh > 0 ? p.maxSpeedKmh : null;
    case 'hr':
      return p.avgHr && p.avgHr > 0 ? p.avgHr : null;
    case 'maxHr':
      return p.maxHr && p.maxHr > 0 ? p.maxHr : null;
    case 'ef':
      return p.efficiencyFactor && p.efficiencyFactor > 0 ? p.efficiencyFactor : null;
    case 'calories':
      return p.activeCalories && p.activeCalories > 0 ? p.activeCalories : null;
    case 'aerobicTe':
      return p.aerobicTe && p.aerobicTe > 0 ? p.aerobicTe : null;
    case 'anaerobicTe':
      return p.anaerobicTe && p.anaerobicTe > 0 ? p.anaerobicTe : null;
    case 'garminLoad':
      return p.activityTrainingLoad && p.activityTrainingLoad > 0 ? p.activityTrainingLoad : null;
    case 'z45':
      return p.z45Minutes !== null && p.z45Minutes > 0 ? p.z45Minutes : null;
    case 'z45Pct':
      return p.z45Pct !== null ? p.z45Pct : null;
    case 'elevationGain':
      return p.elevationGainM && p.elevationGainM > 0 ? p.elevationGainM : null;
    case 'elevationLoss':
      return p.elevationLossM && p.elevationLossM > 0 ? p.elevationLossM : null;
    case 'cadence':
      return p.avgCadence && p.avgCadence > 0 ? p.avgCadence : null;
    case 'power':
      return p.avgPowerW && p.avgPowerW > 0 ? p.avgPowerW : null;
    case 'sets':
      return p.totalSets && p.totalSets > 0 ? p.totalSets : null;
    case 'reps':
      return p.totalReps && p.totalReps > 0 ? p.totalReps : null;
    case 'rir':
      return typeof p.rir === 'number' ? p.rir : null;
    case 'volumeLoad':
      return p.volumeLoadKg && p.volumeLoadKg > 0 ? p.volumeLoadKg : null;
    case 'bodyBatteryDelta':
      return p.bodyBatteryDelta !== null ? Math.abs(p.bodyBatteryDelta) : null;
    case 'hrTss':
      return p.hrTss && p.hrTss > 0 ? p.hrTss : null;
    case 'laps':
      return p.lapCount && p.lapCount > 0 ? p.lapCount : null;
  }
}

/**
 * Returns ordered, physiologically appropriate trend metrics for a sport category,
 * automatically filtered to metrics that actually have non-null data in the selected window.
 */
export function getAvailableMetricsForCategory(cat: SportCategoryAnalytics): MetricSemantics[] {
  const familyOrder: Record<SportFamily, SportTrendMetric[]> = {
    running:
      cat.key === 'trail_running'
        ? [
            'distance',
            'elevationGain',
            'duration',
            'hr',
            'pace',
            'ef',
            'power',
            'cadence',
            'aerobicTe',
            'garminLoad',
            'hrTss',
            'au',
            'calories',
            'bodyBatteryDelta',
          ]
        : [
            'pace',
            'ef',
            'distance',
            'hr',
            'power',
            'cadence',
            'aerobicTe',
            'garminLoad',
            'hrTss',
            'au',
            'elevationGain',
            'duration',
            'calories',
            'bodyBatteryDelta',
          ],
    snow: [
      'elevationLoss',
      'distance',
      'maxSpeed',
      'speed',
      'laps',
      'movingDuration',
      'duration',
      'hr',
      'maxHr',
      'calories',
      'garminLoad',
      'au',
      'bodyBatteryDelta',
      'aerobicTe',
      'anaerobicTe',
    ],
    racket: [
      'z45',
      'anaerobicTe',
      'au',
      'hr',
      'maxHr',
      'z45Pct',
      'garminLoad',
      'duration',
      'calories',
      'distance',
      'bodyBatteryDelta',
      'aerobicTe',
    ],
    strength: [
      'sets',
      'au',
      'reps',
      'volumeLoad',
      'rir',
      'duration',
      'hr',
      'garminLoad',
      'calories',
      'bodyBatteryDelta',
      'aerobicTe',
    ],
    mobility: ['duration', 'hr', 'sets', 'reps', 'calories', 'au', 'bodyBatteryDelta'],
    cycling: [
      'distance',
      'speed',
      'maxSpeed',
      'power',
      'cadence',
      'elevationGain',
      'hr',
      'ef',
      'hrTss',
      'aerobicTe',
      'garminLoad',
      'duration',
      'au',
      'calories',
      'bodyBatteryDelta',
    ],
    swimming: [
      'swimPace',
      'distance',
      'duration',
      'hr',
      'aerobicTe',
      'hrTss',
      'laps',
      'au',
      'calories',
    ],
    hiking: [
      'elevationGain',
      'distance',
      'duration',
      'movingDuration',
      'hr',
      'calories',
      'au',
      'bodyBatteryDelta',
    ],
    walking: ['distance', 'duration', 'hr', 'calories', 'au'],
    cardio: [
      'z45',
      'anaerobicTe',
      'au',
      'garminLoad',
      'hr',
      'maxHr',
      'duration',
      'calories',
      'aerobicTe',
      'bodyBatteryDelta',
    ],
    team: [
      'au',
      'z45',
      'anaerobicTe',
      'hr',
      'maxHr',
      'duration',
      'calories',
      'bodyBatteryDelta',
    ],
    other: [
      'au',
      'duration',
      'distance',
      'hr',
      'maxHr',
      'calories',
      'garminLoad',
      'aerobicTe',
      'anaerobicTe',
      'elevationGain',
      'bodyBatteryDelta',
    ],
  };

  const candidates = familyOrder[cat.family] ?? familyOrder.other;
  const available: MetricSemantics[] = [];
  for (const metricId of candidates) {
    // Prevent pace / swimPace leaking to inappropriate sports
    if (metricId === 'pace' && cat.family !== 'running') continue;
    if (metricId === 'swimPace' && cat.family !== 'swimming') continue;
    if (metricId === 'hrTss' && cat.loadTrack !== 'A_and_B') continue;

    if (cat.points.some((p) => getPointMetricRaw(p, metricId) !== null)) {
      const base = METRIC_SEMANTICS[metricId];
      if (metricId === 'cadence' && cat.cadenceUnit) {
        available.push({
          ...base,
          label: cat.cadenceUnit === 'rpm' ? '平均踏頻' : cat.cadenceUnit === 'strokes' ? '平均划頻' : '平均步頻',
          shortLabel: cat.cadenceUnit === 'rpm' ? '踏頻' : cat.cadenceUnit === 'strokes' ? '划頻' : '步頻',
          unit: cat.cadenceUnit,
        });
      } else {
        available.push(base);
      }
    }
  }

  if (available.length === 0) {
    available.push(METRIC_SEMANTICS.duration);
  }
  return available;
}

export function getDefaultMetricForCategory(cat: SportCategoryAnalytics): SportTrendMetric {
  const available = getAvailableMetricsForCategory(cat);
  return available[0]?.id ?? 'duration';
}

function getIsoWeekKey(isoDate: string): { key: string; label: string; startIso: string } {
  const dt = new Date(isoDate + 'T00:00:00Z');
  const dow = dt.getUTCDay() || 7; // Mon=1..Sun=7
  const monday = new Date(dt);
  monday.setUTCDate(dt.getUTCDate() - (dow - 1));
  const startIso = monday.toISOString().slice(0, 10);
  return {
    key: `w:${startIso}`,
    label: startIso.slice(5),
    startIso,
  };
}

/**
 * Aggregates per-sport session points into session / weekly / monthly buckets using
 * sport-science aggregation semantics (sum, distance_weighted_avg for pace, duration_weighted_avg for HR/EF/speed,
 * set_weighted_avg for RIR, max for peak HR/speed, ratio_from_sums for Z4-5%).
 */
export function aggregateSportMetricSeries(
  points: SportSessionPoint[],
  metric: SportTrendMetric,
  granularity: SportGranularity
): SportSeriesBucket[] {
  const sem = METRIC_SEMANTICS[metric];
  const chronological = [...points].sort((a, b) =>
    (a.startTimeLocal ?? a.date).localeCompare(b.startTimeLocal ?? b.date)
  );

  if (granularity === 'session') {
    const out: SportSeriesBucket[] = [];
    for (const p of chronological) {
      const val = getPointMetricRaw(p, metric);
      if (val === null) continue;
      out.push({
        key: `${p.date}-${p.id}`,
        label: p.date.slice(5),
        dateRangeLabel: p.date,
        value: Math.round(val * 100) / 100,
        sessionCount: 1,
        avgHr: p.avgHr,
        totalMinutes: p.durationMinutes,
        samplePoint: p,
      });
    }
    return out;
  }

  interface GroupAccum {
    key: string;
    label: string;
    startDate: string;
    endDate: string;
    pts: SportSessionPoint[];
  }

  const groups = new Map<string, GroupAccum>();
  for (const p of chronological) {
    let key: string;
    let label: string;
    if (granularity === 'week') {
      const wk = getIsoWeekKey(p.date);
      key = wk.key;
      label = wk.label;
    } else {
      key = `m:${p.date.slice(0, 7)}`;
      label = p.date.slice(2, 7).replace('-', '/'); // e.g. 26/12
    }
    const g = groups.get(key) ?? {
      key,
      label,
      startDate: p.date,
      endDate: p.date,
      pts: [],
    };
    if (p.date < g.startDate) g.startDate = p.date;
    if (p.date > g.endDate) g.endDate = p.date;
    g.pts.push(p);
    groups.set(key, g);
  }

  const buckets: SportSeriesBucket[] = [];
  for (const g of groups.values()) {
    const validPairs = g.pts
      .map((p) => ({ p, val: getPointMetricRaw(p, metric) }))
      .filter((x): x is { p: SportSessionPoint; val: number } => x.val !== null);
    if (validPairs.length === 0) continue;

    let aggVal = 0;
    if (sem.aggregation === 'sum') {
      aggVal = validPairs.reduce((s, x) => s + x.val, 0);
    } else if (sem.aggregation === 'max') {
      aggVal = validPairs.reduce((m, x) => Math.max(m, x.val), validPairs[0]!.val);
    } else if (sem.aggregation === 'distance_weighted_avg') {
      let totalDistKm = 0;
      let totalTimeSec = 0;
      for (const { p, val } of validPairs) {
        if (p.distanceKm && p.distanceKm > 0) {
          totalDistKm += p.distanceKm;
          totalTimeSec +=
            metric === 'swimPace' ? (p.distanceKm * 10) * val : p.distanceKm * val;
        }
      }
      if (totalDistKm > 0) {
        aggVal =
          metric === 'swimPace'
            ? totalTimeSec / (totalDistKm * 10)
            : totalTimeSec / totalDistKm;
      } else {
        aggVal = mean(validPairs.map((x) => x.val));
      }
    } else if (sem.aggregation === 'duration_weighted_avg') {
      let wSum = 0;
      let wTotal = 0;
      for (const { p, val } of validPairs) {
        const w = Math.max(1, p.durationMinutes);
        wSum += val * w;
        wTotal += w;
      }
      aggVal = wTotal > 0 ? wSum / wTotal : mean(validPairs.map((x) => x.val));
    } else if (sem.aggregation === 'set_weighted_avg') {
      let wSum = 0;
      let wTotal = 0;
      for (const { p, val } of validPairs) {
        const w = p.totalSets && p.totalSets > 0 ? p.totalSets : 1;
        wSum += val * w;
        wTotal += w;
      }
      aggVal = wTotal > 0 ? wSum / wTotal : mean(validPairs.map((x) => x.val));
    } else if (sem.aggregation === 'ratio_from_sums') {
      if (metric === 'z45Pct') {
        let z45Sec = 0;
        let totSec = 0;
        for (const { p } of validPairs) {
          if (p.hrZoneSeconds) {
            z45Sec += p.hrZoneSeconds[3] + p.hrZoneSeconds[4];
            totSec += p.hrZoneSeconds.reduce((a, b) => a + b, 0);
          }
        }
        aggVal = totSec > 0 ? (z45Sec / totSec) * 100 : mean(validPairs.map((x) => x.val));
      } else {
        aggVal = mean(validPairs.map((x) => x.val));
      }
    }

    const hrPts = g.pts.filter((p) => p.avgHr !== null);
    const avgHr =
      hrPts.length > 0
        ? Math.round(
            hrPts.reduce((s, p) => s + p.avgHr! * Math.max(1, p.durationMinutes), 0) /
              hrPts.reduce((s, p) => s + Math.max(1, p.durationMinutes), 0)
          )
        : null;
    const totalMinutes = Math.round(g.pts.reduce((s, p) => s + p.durationMinutes, 0));

    buckets.push({
      key: g.key,
      label: g.label,
      dateRangeLabel:
        granularity === 'month'
          ? `${g.startDate.slice(0, 7)}（${g.pts.length} 次）`
          : g.startDate === g.endDate
            ? g.startDate
            : `${g.startDate.slice(5)}–${g.endDate.slice(5)}`,
      value: Math.round(aggVal * 100) / 100,
      sessionCount: g.pts.length,
      avgHr,
      totalMinutes,
      samplePoint: g.pts[g.pts.length - 1],
    });
  }

  return buckets;
}

function buildSessionPointsForRecords(
  records: DailyVaultRecord[],
  profile?: PhysiologyProfile
): SportSessionPoint[] {
  const points: SportSessionPoint[] = [];

  for (const rec of records) {
    const ctxByActivity = new Map(rec.workoutContexts.map((c) => [c.activityId, c]));
    const matchedCtxIds = new Set<string>();

    for (const w of rec.garmin.workouts) {
      if (w.durationMinutes < 3) continue;
      const meta = classifyWorkoutSport(w);
      const ctx = ctxByActivity.get(w.id);
      if (ctx) matchedCtxIds.add(ctx.activityId);

      const srpe = ctx ? ctx.srpe : estimateAutoWorkoutSrpe(w);
      const dur = ctx ? ctx.durationMinutes : w.durationMinutes;
      const au = Math.round(srpe * dur);
      const distKm =
        w.distanceMeters && w.distanceMeters > 0
          ? Math.round((w.distanceMeters / 1000) * 100) / 100
          : null;

      let pointEf: number | null = null;
      if (w.distanceMeters && w.distanceMeters > 0 && w.durationMinutes > 0 && w.avgHr && w.avgHr > 0) {
        pointEf = Math.round((w.distanceMeters / w.durationMinutes / w.avgHr) * 100) / 100;
      } else if (w.avgPaceSecPerKm && w.avgPaceSecPerKm > 0 && w.avgHr && w.avgHr > 0) {
        pointEf = Math.round((1000 / (w.avgPaceSecPerKm / 60) / w.avgHr) * 100) / 100;
      }

      const swimPaceSecPer100m =
        meta.family === 'swimming' && w.distanceMeters && w.distanceMeters >= 50 && w.durationMinutes > 0
          ? Math.round((w.durationMinutes * 60) / (w.distanceMeters / 100))
          : null;

      const avgSpeedKmh =
        w.avgSpeedKmh && w.avgSpeedKmh > 0
          ? w.avgSpeedKmh
          : w.distanceMeters && w.distanceMeters > 100 && w.durationMinutes > 0
            ? Math.round(((w.distanceMeters / 1000) / (w.durationMinutes / 60)) * 10) / 10
            : null;

      let z45Minutes: number | null = null;
      let z45Pct: number | null = null;
      if (w.hrZoneSeconds) {
        const z45Sec = (w.hrZoneSeconds[3] ?? 0) + (w.hrZoneSeconds[4] ?? 0);
        const totSec = w.hrZoneSeconds.reduce((a, b) => a + (b ?? 0), 0);
        if (totSec > 0) {
          z45Minutes = Math.round((z45Sec / 60) * 10) / 10;
          z45Pct = Math.round((z45Sec / totSec) * 100);
        }
      }

      const hrTss =
        profile && w.isAerobicEndurance ? computeWorkoutHrTss(w, profile) || null : null;
      const sets = ctx?.totalSets ?? w.totalSets;

      points.push({
        id: w.id,
        date: rec.date,
        startTimeLocal: w.startTimeLocal,
        name: w.name,
        type: w.type,
        rawActivityType: w.rawActivityType ?? meta.rawTypeKey,
        sportKey: meta.key,
        sportLabel: meta.label,
        sportIcon: meta.icon,
        sportAccent: meta.accent,
        sportFamily: meta.family,
        durationMinutes: w.durationMinutes,
        movingDurationMinutes: w.movingDurationMinutes ?? null,
        distanceKm: distKm,
        avgPaceSecPerKm: w.avgPaceSecPerKm ?? null,
        swimPaceSecPer100m,
        avgSpeedKmh,
        maxSpeedKmh: w.maxSpeedKmh ?? null,
        elevationGainM: w.elevationGainM ?? null,
        elevationLossM: w.elevationLossM ?? null,
        maxElevationM: w.maxElevationM ?? null,
        avgHr: w.avgHr ?? null,
        maxHr: w.maxHr ?? null,
        activeCalories: w.activeCalories ?? null,
        steps: w.steps ?? null,
        avgCadence: w.avgCadence ?? null,
        cadenceUnit: w.cadenceUnit,
        avgStrideLengthCm: w.avgStrideLengthCm ?? null,
        avgPowerW: w.avgPowerW ?? null,
        avgGroundContactTimeMs: w.avgGroundContactTimeMs ?? null,
        avgVerticalOscillationCm: w.avgVerticalOscillationCm ?? null,
        activityTrainingLoad: w.activityTrainingLoad ?? null,
        bodyBatteryDelta: w.bodyBatteryDelta ?? null,
        vo2MaxValue: w.vo2MaxValue ?? null,
        aerobicTe: typeof w.aerobicTe === 'number' ? Math.round(w.aerobicTe * 10) / 10 : null,
        anaerobicTe: typeof w.anaerobicTe === 'number' ? Math.round(w.anaerobicTe * 10) / 10 : null,
        trainingEffectLabel: w.trainingEffectLabel,
        lapCount: w.lapCount ?? null,
        waterEstimatedMl: w.waterEstimatedMl ?? null,
        locationName: w.locationName,
        efficiencyFactor: pointEf,
        hrTss,
        z45Minutes,
        z45Pct,
        au,
        srpe,
        isManualSrpe: Boolean(ctx),
        hrZoneSeconds: w.hrZoneSeconds,
        totalSets: sets && sets > 0 ? sets : undefined,
        totalReps: w.totalReps && w.totalReps > 0 ? w.totalReps : undefined,
        volumeLoadKg: w.volumeLoadKg && w.volumeLoadKg > 0 ? w.volumeLoadKg : undefined,
        rir: ctx?.rir,
        muscleGroups: ctx?.muscleGroups,
        exerciseSetsSummary: w.exerciseSetsSummary,
        painFlag: ctx?.painFlag,
      });
    }

    // Account for manually logged contexts without a matching watch workout
    for (const ctx of rec.workoutContexts) {
      if (matchedCtxIds.has(ctx.activityId) || ctx.durationMinutes < 3) continue;
      const syntheticType: WorkoutSummary['type'] =
        ctx.modality === 'racket'
          ? 'badminton'
          : ctx.modality === 'strength'
            ? 'strength'
            : ctx.modality === 'aerobic'
              ? 'running'
              : 'other';
      const meta = classifyWorkoutSport({
        type: syntheticType,
        name:
          ctx.modality === 'racket'
            ? '羽球'
            : ctx.modality === 'strength'
              ? '肌力訓練'
              : ctx.modality === 'aerobic'
                ? '跑步'
                : '綜合訓練',
      });
      points.push({
        id: ctx.activityId,
        date: rec.date,
        name: meta.label,
        type: syntheticType,
        rawActivityType: meta.rawTypeKey,
        sportKey: meta.key,
        sportLabel: meta.label,
        sportIcon: meta.icon,
        sportAccent: meta.accent,
        sportFamily: meta.family,
        durationMinutes: ctx.durationMinutes,
        movingDurationMinutes: null,
        distanceKm: null,
        avgPaceSecPerKm: null,
        swimPaceSecPer100m: null,
        avgSpeedKmh: null,
        maxSpeedKmh: null,
        elevationGainM: null,
        elevationLossM: null,
        maxElevationM: null,
        avgHr: null,
        maxHr: null,
        activeCalories: null,
        steps: null,
        avgCadence: null,
        avgStrideLengthCm: null,
        avgPowerW: null,
        avgGroundContactTimeMs: null,
        avgVerticalOscillationCm: null,
        activityTrainingLoad: null,
        bodyBatteryDelta: null,
        vo2MaxValue: null,
        aerobicTe: null,
        anaerobicTe: null,
        lapCount: null,
        waterEstimatedMl: null,
        efficiencyFactor: null,
        hrTss: null,
        z45Minutes: null,
        z45Pct: null,
        au: Math.round(ctx.srpe * ctx.durationMinutes),
        srpe: ctx.srpe,
        isManualSrpe: true,
        totalSets: ctx.totalSets,
        rir: ctx.rir,
        muscleGroups: ctx.muscleGroups,
        painFlag: ctx.painFlag,
      });
    }
  }

  return points.sort((a, b) =>
    (a.startTimeLocal ?? a.date).localeCompare(b.startTimeLocal ?? b.date)
  );
}

function matchesSearchQuery(p: SportSessionPoint, queryLower: string): boolean {
  if (!queryLower) return true;
  const haystacks: string[] = [
    p.sportLabel,
    p.sportKey,
    p.rawActivityType ?? '',
    p.name,
    p.locationName ?? '',
    p.date,
    p.trainingEffectLabel ?? '',
    ...(p.muscleGroups ?? []),
    ...(p.exerciseSetsSummary?.map((e) => `${e.category} ${e.subCategory ?? ''}`) ?? []),
  ];
  return haystacks.some((h) => h.toLowerCase().includes(queryLower));
}

function pctChange(curr: number, prev: number): number | null {
  if (prev <= 0) return null;
  return Math.round(((curr - prev) / prev) * 1000) / 10;
}

function computeHalfPctTrend(vals: number[]): number | null {
  if (vals.length < 2) return null;
  const mid = Math.floor(vals.length / 2);
  const earlier = mean(vals.slice(0, mid));
  const recent = mean(vals.slice(mid));
  if (earlier <= 0) return null;
  return Math.round(((recent - earlier) / earlier) * 1000) / 10;
}

function computeHalfDelta(vals: number[]): number | null {
  if (vals.length < 2) return null;
  const mid = Math.floor(vals.length / 2);
  return Math.round((mean(vals.slice(mid)) - mean(vals.slice(0, mid))) * 10) / 10;
}

function aggregatePointsToCategories(
  points: SportSessionPoint[],
  prevPoints: SportSessionPoint[] | null,
  windowWeeks: number,
  recent28Cutoff: string,
  recent72hCutoff: string
): SportCategoryAnalytics[] {
  const byKey = new Map<string, SportSessionPoint[]>();
  for (const p of points) {
    const arr = byKey.get(p.sportKey) ?? [];
    arr.push(p);
    byKey.set(p.sportKey, arr);
  }

  const prevByKey = new Map<string, SportSessionPoint[]>();
  if (prevPoints) {
    for (const p of prevPoints) {
      const arr = prevByKey.get(p.sportKey) ?? [];
      arr.push(p);
      prevByKey.set(p.sportKey, arr);
    }
  }

  const categories: SportCategoryAnalytics[] = [];

  for (const [key, pts] of byKey.entries()) {
    const first = pts[0]!;
    const meta = classifyWorkoutSport({
      type: first.type,
      name: first.name,
      rawActivityType: first.rawActivityType,
      distanceMeters: first.distanceKm ? first.distanceKm * 1000 : undefined,
    });

    const sessions = pts.length;
    const sessions28d = pts.filter((p) => p.date >= recent28Cutoff).length;
    const lastDate = pts[pts.length - 1]?.date ?? '';
    const totalMinutes = Math.round(pts.reduce((s, p) => s + p.durationMinutes, 0));
    const totalMovingMinutes = Math.round(
      pts.reduce((s, p) => s + (p.movingDurationMinutes ?? 0), 0)
    );
    const avgMinutes = sessions > 0 ? Math.round(totalMinutes / sessions) : 0;
    const longestMinutes = pts.reduce((m, p) => Math.max(m, p.durationMinutes), 0);
    const totalDistanceKm = Math.round(pts.reduce((s, p) => s + (p.distanceKm ?? 0), 0) * 10) / 10;
    const totalCalories = Math.round(pts.reduce((s, p) => s + (p.activeCalories ?? 0), 0));
    const totalElevationGainM = Math.round(pts.reduce((s, p) => s + (p.elevationGainM ?? 0), 0));
    const totalElevationLossM = Math.round(pts.reduce((s, p) => s + (p.elevationLossM ?? 0), 0));
    const totalLaps = Math.round(pts.reduce((s, p) => s + (p.lapCount ?? 0), 0));
    const totalGarminLoad =
      Math.round(pts.reduce((s, p) => s + (p.activityTrainingLoad ?? 0), 0) * 10) / 10;
    const totalHrTss = Math.round(pts.reduce((s, p) => s + (p.hrTss ?? 0), 0) * 10) / 10;
    const totalBbDrain = Math.round(
      pts.reduce((s, p) => s + (p.bodyBatteryDelta !== null ? Math.abs(p.bodyBatteryDelta) : 0), 0)
    );

    // Duration-weighted averages for physiological/rate metrics
    const durWeightedAvg = (getter: (p: SportSessionPoint) => number | null): number | null => {
      let sum = 0;
      let wSum = 0;
      for (const p of pts) {
        const v = getter(p);
        if (v !== null && v > 0) {
          const w = Math.max(1, p.durationMinutes);
          sum += v * w;
          wSum += w;
        }
      }
      return wSum > 0 ? sum / wSum : null;
    };

    const avgHrRaw = durWeightedAvg((p) => p.avgHr);
    const avgHr = avgHrRaw !== null ? Math.round(avgHrRaw) : null;
    const peakHr = pts.reduce<number | null>((mx, p) => {
      const v = p.maxHr ?? p.avgHr;
      if (v === null) return mx;
      return mx === null || v > mx ? Math.round(v) : mx;
    }, null);

    const avgSpeedRaw = durWeightedAvg((p) => p.avgSpeedKmh);
    const avgSpeedKmh = avgSpeedRaw !== null ? Math.round(avgSpeedRaw * 10) / 10 : null;
    const maxSpeedKmh = pts.reduce<number | null>((mx, p) => {
      if (p.maxSpeedKmh === null) return mx;
      return mx === null || p.maxSpeedKmh > mx ? Math.round(p.maxSpeedKmh * 10) / 10 : mx;
    }, null);

    const avgCadenceRaw = durWeightedAvg((p) => p.avgCadence);
    const avgCadence = avgCadenceRaw !== null ? Math.round(avgCadenceRaw) : null;
    const cadenceUnit = pts.find((p) => p.cadenceUnit)?.cadenceUnit;
    const avgStrideRaw = durWeightedAvg((p) => p.avgStrideLengthCm);
    const avgStrideLengthCm = avgStrideRaw !== null ? Math.round(avgStrideRaw * 10) / 10 : null;
    const avgPowerRaw = durWeightedAvg((p) => p.avgPowerW);
    const avgPowerW = avgPowerRaw !== null ? Math.round(avgPowerRaw) : null;

    const avgAerobicTeRaw = durWeightedAvg((p) => p.aerobicTe);
    const avgAerobicTe = avgAerobicTeRaw !== null ? Math.round(avgAerobicTeRaw * 10) / 10 : null;
    const avgAnaerobicTeRaw = durWeightedAvg((p) => p.anaerobicTe);
    const avgAnaerobicTe =
      avgAnaerobicTeRaw !== null ? Math.round(avgAnaerobicTeRaw * 10) / 10 : null;

    const hrZoneTotalsSec: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (const p of pts) {
      if (p.hrZoneSeconds) {
        hrZoneTotalsSec[0] += p.hrZoneSeconds[0] ?? 0;
        hrZoneTotalsSec[1] += p.hrZoneSeconds[1] ?? 0;
        hrZoneTotalsSec[2] += p.hrZoneSeconds[2] ?? 0;
        hrZoneTotalsSec[3] += p.hrZoneSeconds[3] ?? 0;
        hrZoneTotalsSec[4] += p.hrZoneSeconds[4] ?? 0;
      }
    }
    const zoneSumSec = hrZoneTotalsSec.reduce((a, b) => a + b, 0);
    const highIntensityZ45Minutes = Math.round((hrZoneTotalsSec[3] + hrZoneTotalsSec[4]) / 60);
    const z45Pct =
      zoneSumSec > 0
        ? Math.round(((hrZoneTotalsSec[3] + hrZoneTotalsSec[4]) / zoneSumSec) * 100)
        : null;

    // Distance-weighted pace
    let paceDistKm = 0;
    let paceTimeSec = 0;
    const fallbackPaces: number[] = [];
    for (const p of pts) {
      if (p.distanceKm && p.distanceKm > 0 && p.durationMinutes > 0) {
        paceDistKm += p.distanceKm;
        paceTimeSec += p.durationMinutes * 60;
      } else if (p.avgPaceSecPerKm && p.avgPaceSecPerKm > 0) {
        fallbackPaces.push(p.avgPaceSecPerKm);
      }
    }
    const avgPaceSecPerKm =
      paceDistKm > 0
        ? Math.round(paceTimeSec / paceDistKm)
        : fallbackPaces.length > 0
          ? Math.round(mean(fallbackPaces))
          : null;

    const swimPaceSecPer100m =
      meta.family === 'swimming' && paceDistKm > 0
        ? Math.round(paceTimeSec / (paceDistKm * 10))
        : null;

    const efs = pts.map((p) => p.efficiencyFactor).filter((v): v is number => v !== null && v > 0);
    const efficiencyFactor = efs.length > 0 ? Math.round(mean(efs) * 100) / 100 : null;
    const efTrendPct = efs.length >= 2 ? computeHalfPctTrend(efs) : null;

    const totalSets = pts.reduce((s, p) => s + (p.totalSets ?? 0), 0);
    const totalReps = pts.reduce((s, p) => s + (p.totalReps ?? 0), 0);
    const totalVolumeLoadKg = Math.round(pts.reduce((s, p) => s + (p.volumeLoadKg ?? 0), 0));
    const weeklySets = Math.round((totalSets / Math.max(1, windowWeeks)) * 10) / 10;

    // Set-weighted RIR
    let rirSum = 0;
    let rirWeight = 0;
    for (const p of pts) {
      if (typeof p.rir === 'number') {
        const w = p.totalSets && p.totalSets > 0 ? p.totalSets : 1;
        rirSum += p.rir * w;
        rirWeight += w;
      }
    }
    const avgRir = rirWeight > 0 ? Math.round((rirSum / rirWeight) * 10) / 10 : null;

    const muscleSet = new Set<string>();
    const locSet = new Set<string>();
    const exerciseMap = new Map<string, { sets: number; reps: number }>();
    for (const p of pts) {
      if (p.date >= recent72hCutoff && p.muscleGroups) {
        for (const mg of p.muscleGroups) {
          if (mg.trim()) muscleSet.add(mg.trim());
        }
      }
      if (p.locationName && p.locationName.trim()) {
        locSet.add(p.locationName.trim());
      }
      if (p.exerciseSetsSummary) {
        for (const ex of p.exerciseSetsSummary) {
          const cur = exerciseMap.get(ex.category) ?? { sets: 0, reps: 0 };
          cur.sets += ex.sets;
          cur.reps += ex.reps;
          exerciseMap.set(ex.category, cur);
        }
      }
    }
    const topExercises = [...exerciseMap.entries()]
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.sets - a.sets)
      .slice(0, 6);

    const srpeTotalAu = Math.round(pts.reduce((s, p) => s + p.au, 0));
    const avgAuPerSession = sessions > 0 ? Math.round(srpeTotalAu / sessions) : 0;
    const loadTrendPct = computeHalfPctTrend(pts.map((p) => p.au));
    const durationTrendPct = computeHalfPctTrend(pts.map((p) => p.durationMinutes));
    const hrs = pts.map((p) => p.avgHr).filter((v): v is number => v !== null && v > 0);
    const hrTrendDelta = computeHalfDelta(hrs);

    // Period-over-period comparison against prior equal-length window
    let periodComparison: SportPeriodComparison | null = null;
    if (prevPoints !== null) {
      const prev = prevByKey.get(key) ?? [];
      const prevMin = prev.reduce((s, p) => s + p.durationMinutes, 0);
      const prevAu = prev.reduce((s, p) => s + p.au, 0);
      const prevDist = prev.reduce((s, p) => s + (p.distanceKm ?? 0), 0);
      const prevCal = prev.reduce((s, p) => s + (p.activeCalories ?? 0), 0);
      const prevHrs = prev.map((p) => p.avgHr).filter((v): v is number => v !== null);
      const prevAvgHr = prevHrs.length > 0 ? Math.round(mean(prevHrs)) : null;
      let prevPaceDist = 0;
      let prevPaceTime = 0;
      for (const p of prev) {
        if (p.distanceKm && p.distanceKm > 0 && p.durationMinutes > 0) {
          prevPaceDist += p.distanceKm;
          prevPaceTime += p.durationMinutes * 60;
        }
      }
      const prevPace = prevPaceDist > 0 ? Math.round(prevPaceTime / prevPaceDist) : null;

      periodComparison = {
        prevSessions: prev.length,
        sessionsDelta: sessions - prev.length,
        durationPct: pctChange(totalMinutes, prevMin),
        loadPct: pctChange(srpeTotalAu, prevAu),
        distancePct: pctChange(totalDistanceKm, prevDist),
        caloriesPct: pctChange(totalCalories, prevCal),
        hrDelta: avgHr !== null && prevAvgHr !== null ? avgHr - prevAvgHr : null,
        paceDeltaSec:
          avgPaceSecPerKm !== null && prevPace !== null ? avgPaceSecPerKm - prevPace : null,
      };
    }

    // Sport-specific plain-Chinese coaching insights
    const insights: string[] = [];
    const hoursStr = totalMinutes >= 120 ? `${(totalMinutes / 60).toFixed(1)} 小時` : `${totalMinutes} 分鐘`;

    if (meta.family === 'snow') {
      const dropPart = totalElevationLossM > 0 ? `、總滑降落差 ${totalElevationLossM.toLocaleString()} m` : '';
      const speedPart = maxSpeedKmh ? `、最高滑速 ${maxSpeedKmh} km/h` : '';
      insights.push(
        `累計 ${sessions} 次滑行 ${totalDistanceKm} km（${hoursStr}${dropPart}${speedPart}），總消耗 ${totalCalories.toLocaleString()} kcal。`
      );
      insights.push(
        `雪地滑行屬長時間下肢離心與核心耐力負荷${avgHr ? `（均心率 ${avgHr} / 峰值 ${peakHr ?? avgHr} bpm）` : ''}，連續多日滑行後建議補充碳水與電解質，並留意隔夜 HRV 與股四頭肌痠痛。`
      );
    } else if (meta.family === 'mobility') {
      insights.push(
        `累計 ${sessions} 次共 ${hoursStr}（平均每次 ${avgMinutes} 分鐘）${avgHr ? `，平均心率 ${avgHr} bpm，維持在低壓副交感恢復區間` : ''}。`
      );
      insights.push(
        `活動度與伸展的核心價值在於規律頻率而非拉高負荷，持續安排能改善關節活動範圍並加速高衝擊運動後的筋膜修復。`
      );
    } else if (meta.family === 'running') {
      const paceStr =
        key === 'trail_running' && totalElevationGainM > 0
          ? `累計爬升 ${totalElevationGainM} m`
          : `平均配速 ${formatPaceMinSec(avgPaceSecPerKm)}`;
      insights.push(
        `累計 ${sessions} 次共 ${totalDistanceKm} km，${paceStr}${efficiencyFactor && key !== 'trail_running' ? `、有氧效率 EF ${efficiencyFactor}` : ''}${avgPowerW ? `、均跑力 ${avgPowerW} W` : ''}。`
      );
      if (key === 'treadmill_running') {
        insights.push(
          `跑步機因錶面距離未校正與無風阻，已與戶外跑步獨立計算，建議以心率區間與時長評估訓練刺激。`
        );
      } else if (efTrendPct !== null && key !== 'trail_running') {
        insights.push(
          efTrendPct >= 0
            ? `近期有氧效率提升 +${efTrendPct}%，代表相同配速下心血管負擔更輕鬆。`
            : `近期有氧效率略降 ${efTrendPct}%，可能受累積疲勞、氣溫或配速偏快影響，可穿插輕鬆 Zone 2 慢跑打底。`
        );
      }
    } else if (meta.family === 'racket') {
      insights.push(
        `累計 ${sessions} 場共 ${hoursStr}，均心率 ${avgHr ?? '—'} / 峰值 ${peakHr ?? '—'} bpm，高強度 Z4–Z5 累計 ${highIntensityZ45Minutes} 分鐘。`
      );
      if (avgAnaerobicTe !== null) {
        insights.push(
          `平均無氧訓練效果 ${avgAnaerobicTe}，多拍急停折返對阿基里斯腱與股四頭衝擊高，隔日宜搭配活動度伸展。`
        );
      }
    } else if (meta.family === 'strength') {
      insights.push(
        `累計 ${sessions} 次重訓共 ${hoursStr}（平均每次 ${avgMinutes} 分鐘${totalSets > 0 ? `、總計 ${totalSets} 組` : ''}${totalReps > 0 ? ` / ${totalReps} 下` : ''}）。`
      );
      if (totalSets > 0 || avgRir !== null) {
        insights.push(
          `區間週均有效組數 ${weeklySets} 組${avgRir !== null ? `、加權平均 RIR ${avgRir}` : ''}${totalVolumeLoadKg > 0 ? `、累計噸數 ${totalVolumeLoadKg.toLocaleString()} kg` : ''}。`
        );
      } else {
        insights.push(`點下方單筆重訓可補充肌群、組數與 RIR，幫助狐狸教練偵測 72 小時下肢負荷重疊。`);
      }
    } else if (meta.family === 'cycling') {
      insights.push(
        `累計 ${sessions} 次騎乘${totalDistanceKm > 0 ? `共 ${totalDistanceKm} km` : `共 ${hoursStr}`}${avgSpeedKmh ? `、均速 ${avgSpeedKmh} km/h` : ''}${avgPowerW ? `、均功率 ${avgPowerW} W` : ''}。`
      );
    } else if (meta.family === 'swimming') {
      insights.push(
        `累計 ${sessions} 次游泳共 ${Math.round(totalDistanceKm * 1000).toLocaleString()} m，平均百米配速 ${formatSwimPace100m(swimPaceSecPer100m)}。`
      );
    } else {
      insights.push(
        `累計 ${sessions} 次共 ${hoursStr}${totalDistanceKm > 0 ? `、總距離 ${totalDistanceKm} km` : ''}${totalCalories > 0 ? `、消耗 ${totalCalories.toLocaleString()} kcal` : ''}。`
      );
    }

    if (meta.loadTrack !== 'recovery' && loadTrendPct !== null && sessions >= 2) {
      if (loadTrendPct >= 15) {
        insights.push(
          `區間內後半段單次平均負荷較前半段上升 +${loadTrendPct}%（均 ${avgAuPerSession} AU），增量明顯，請同步留意隔夜 HRV 與 RHR 恢復節奏。`
        );
      } else if (loadTrendPct <= -15) {
        insights.push(
          `區間內後半段單次平均負荷較前半段下降 ${loadTrendPct}%（均 ${avgAuPerSession} AU），處於減量調整或輕鬆維持期。`
        );
      } else {
        insights.push(
          `單次負荷節奏平穩（前後期變化 ${loadTrendPct >= 0 ? '+' : ''}${loadTrendPct}%，均 ${avgAuPerSession} AU）。`
        );
      }
    }

    categories.push({
      key,
      rawTypeKey: meta.rawTypeKey,
      label: meta.label,
      icon: meta.icon,
      accent: meta.accent,
      family: meta.family,
      isDistanceSport: meta.isDistanceSport || totalDistanceKm > 0,
      lowerBodyLoad: meta.lowerBodyLoad,
      loadTrack: meta.loadTrack,
      sessions,
      sessions28d,
      lastDate,
      totalMinutes,
      totalMovingMinutes,
      avgMinutes,
      longestMinutes,
      totalDistanceKm,
      totalCalories,
      totalElevationGainM,
      totalElevationLossM,
      totalLaps,
      totalGarminLoad,
      totalHrTss,
      totalBbDrain,
      avgHr,
      peakHr,
      avgSpeedKmh,
      maxSpeedKmh,
      avgCadence,
      cadenceUnit,
      avgStrideLengthCm,
      avgPowerW,
      avgAerobicTe,
      avgAnaerobicTe,
      highIntensityZ45Minutes,
      z45Pct,
      avgPaceSecPerKm,
      swimPaceSecPer100m,
      efficiencyFactor,
      efTrendPct,
      totalSets,
      totalReps,
      totalVolumeLoadKg,
      weeklySets,
      avgRir,
      recentMuscleGroups72h: [...muscleSet],
      topExercises,
      locations: [...locSet],
      srpeTotalAu,
      avgAuPerSession,
      loadTrendPct,
      hrTrendDelta,
      durationTrendPct,
      periodComparison,
      hrZoneTotalsSec,
      insights,
      points: pts,
    });
  }

  return categories.sort((a, b) => {
    const dateCmp = b.lastDate.localeCompare(a.lastDate);
    if (dateCmp !== 0) return dateCmp;
    return b.totalMinutes - a.totalMinutes;
  });
}

/**
 * Windowed all-sports analytics engine supporting 7 / 30 / 180 / 365 / 'all' calendar windows,
 * granular raw Garmin activity grouping, keyword search, and period-over-period comparisons.
 */
export function computeSportWindowAnalytics(
  records: DailyVaultRecord[],
  profile: PhysiologyProfile | undefined,
  window: SportTimeWindow,
  options?: { anchorDate?: string; searchQuery?: string }
): SportWindowAnalytics {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const earliestVaultDate = sorted[0]?.date ?? null;
  const latestVaultDate = sorted[sorted.length - 1]?.date ?? null;
  const anchorDate = options?.anchorDate ?? latestVaultDate;
  const vaultSpanDays =
    earliestVaultDate && latestVaultDate
      ? Math.max(1, diffCalendarDays(earliestVaultDate, latestVaultDate) + 1)
      : 0;

  if (!anchorDate || sorted.length === 0) {
    return {
      window,
      startDate: null,
      endDate: null,
      earliestVaultDate,
      vaultSpanDays: 0,
      totalSessions: 0,
      totalMinutes: 0,
      totalDistanceKm: 0,
      totalCalories: 0,
      totalAu: 0,
      periodComparison: null,
      categories: [],
      sessions: [],
    };
  }

  const startDate =
    window === 'all' ? earliestVaultDate! : shiftIsoDate(anchorDate, -(window - 1));
  const endDate = anchorDate;
  const queryLower = (options?.searchQuery ?? '').trim().toLowerCase();

  const currentRecords = sorted.filter((r) => r.date >= startDate && r.date <= endDate);
  const currentPointsAll = buildSessionPointsForRecords(currentRecords, profile);
  const currentPoints = queryLower
    ? currentPointsAll.filter((p) => matchesSearchQuery(p, queryLower))
    : currentPointsAll;

  let prevPoints: SportSessionPoint[] | null = null;
  if (window !== 'all') {
    const prevEnd = shiftIsoDate(startDate, -1);
    const prevStart = shiftIsoDate(prevEnd, -(window - 1));
    const prevRecords = sorted.filter((r) => r.date >= prevStart && r.date <= prevEnd);
    const prevAll = buildSessionPointsForRecords(prevRecords, profile);
    prevPoints = queryLower ? prevAll.filter((p) => matchesSearchQuery(p, queryLower)) : prevAll;
  }

  const effectiveDays =
    window === 'all' ? Math.max(7, vaultSpanDays) : Math.max(7, window);
  const windowWeeks = effectiveDays / 7;
  const recent28Cutoff = shiftIsoDate(endDate, -27);
  const recent72hCutoff = shiftIsoDate(endDate, -2);

  const categories = aggregatePointsToCategories(
    currentPoints,
    prevPoints,
    windowWeeks,
    recent28Cutoff,
    recent72hCutoff
  );

  const totalSessions = currentPoints.length;
  const totalMinutes = Math.round(currentPoints.reduce((s, p) => s + p.durationMinutes, 0));
  const totalDistanceKm =
    Math.round(currentPoints.reduce((s, p) => s + (p.distanceKm ?? 0), 0) * 10) / 10;
  const totalCalories = Math.round(currentPoints.reduce((s, p) => s + (p.activeCalories ?? 0), 0));
  const totalAu = Math.round(currentPoints.reduce((s, p) => s + p.au, 0));

  let periodComparison: SportPeriodComparison | null = null;
  if (prevPoints !== null) {
    const prevMin = prevPoints.reduce((s, p) => s + p.durationMinutes, 0);
    const prevDist = prevPoints.reduce((s, p) => s + (p.distanceKm ?? 0), 0);
    const prevCal = prevPoints.reduce((s, p) => s + (p.activeCalories ?? 0), 0);
    const prevAu = prevPoints.reduce((s, p) => s + p.au, 0);
    const curHrs = currentPoints.map((p) => p.avgHr).filter((v): v is number => v !== null);
    const prvHrs = prevPoints.map((p) => p.avgHr).filter((v): v is number => v !== null);
    periodComparison = {
      prevSessions: prevPoints.length,
      sessionsDelta: totalSessions - prevPoints.length,
      durationPct: pctChange(totalMinutes, prevMin),
      loadPct: pctChange(totalAu, prevAu),
      distancePct: pctChange(totalDistanceKm, prevDist),
      caloriesPct: pctChange(totalCalories, prevCal),
      hrDelta:
        curHrs.length > 0 && prvHrs.length > 0
          ? Math.round(mean(curHrs)) - Math.round(mean(prvHrs))
          : null,
      paceDeltaSec: null,
    };
  }

  return {
    window,
    startDate,
    endDate,
    earliestVaultDate,
    vaultSpanDays,
    totalSessions,
    totalMinutes,
    totalDistanceKm,
    totalCalories,
    totalAu,
    periodComparison,
    categories,
    sessions: currentPoints,
  };
}

/**
 * Legacy-compatible Sport Breakdown Summary (preserves `running` / `badminton` / `strength` summary
 * + `categories` + `dailyEnergy` + `pendingSrpeWorkouts` + expanded 72h `lowerBodyOverlapWarning`).
 */
export function computeSportBreakdown(
  records: DailyVaultRecord[],
  profile?: PhysiologyProfile,
  windowDays = 28
): SportBreakdownSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = sorted[sorted.length - 1]?.date ?? '';
  const cutoffWindow = latestDate ? shiftIsoDate(latestDate, -(windowDays - 1)) : '';
  const cutoff7 = latestDate ? shiftIsoDate(latestDate, -6) : '';
  const cutoff3 = latestDate ? shiftIsoDate(latestDate, -2) : '';

  const slice = latestDate ? sorted.filter((r) => r.date >= cutoffWindow) : [];
  const recent7 = latestDate ? sorted.filter((r) => r.date >= cutoff7) : [];
  const recent3 = latestDate ? sorted.filter((r) => r.date >= cutoff3) : [];
  const effectiveSpanDays =
    slice.length > 0 && latestDate
      ? Math.min(windowDays, Math.max(1, diffCalendarDays(slice[0]!.date, latestDate) + 1))
      : 7;
  const weeks = Math.max(1, effectiveSpanDays / 7);

  // Legacy Tri-Sport accumulators (running / badminton / strength)
  let runSessions = 0;
  let runDistanceM = 0;
  let runMinutes = 0;
  let runDistanceWeightedTimeSec = 0;
  let runDistanceForPaceM = 0;
  const runFallbackPaces: number[] = [];
  const runHrs: number[] = [];
  const runAerobicTes: number[] = [];
  const runEfs: number[] = [];
  let runSrpeAu = 0;

  let badSessions = 0;
  let badMinutes = 0;
  const badHrs: number[] = [];
  let badPeakHr: number | null = null;
  let badZ45Sec = 0;
  const badAnaerobicTes: number[] = [];
  let badSrpeAu = 0;

  let strSessions = 0;
  let strMinutes = 0;
  let strTotalSets = 0;
  const strRirs: number[] = [];
  let strSrpeAu = 0;

  for (const rec of slice) {
    const ctxByActivity = new Map(rec.workoutContexts.map((c) => [c.activityId, c]));
    const matchedCtxIds = new Set<string>();

    for (const w of rec.garmin.workouts) {
      if (w.durationMinutes < 3) continue;
      const ctx = ctxByActivity.get(w.id);
      if (ctx) matchedCtxIds.add(ctx.activityId);
      const effectiveAu = ctx
        ? ctx.srpe * ctx.durationMinutes
        : estimateAutoWorkoutSrpe(w) * w.durationMinutes;

      if (w.type === 'running') {
        runSessions += 1;
        runMinutes += w.durationMinutes;
        runSrpeAu += effectiveAu;
        if (w.avgHr) runHrs.push(w.avgHr);
        if (typeof w.aerobicTe === 'number') runAerobicTes.push(w.aerobicTe);

        if (w.distanceMeters && w.distanceMeters > 0) {
          runDistanceM += w.distanceMeters;
          if (w.durationMinutes > 0) {
            runDistanceForPaceM += w.distanceMeters;
            runDistanceWeightedTimeSec += w.durationMinutes * 60;
            if (w.avgHr && w.avgHr > 0) {
              const speedMPerMin = w.distanceMeters / w.durationMinutes;
              runEfs.push(speedMPerMin / w.avgHr);
            }
          }
        } else if (w.avgPaceSecPerKm && w.avgPaceSecPerKm > 0) {
          runFallbackPaces.push(w.avgPaceSecPerKm);
          if (w.avgHr && w.avgHr > 0) {
            const speedMPerMin = 1000 / (w.avgPaceSecPerKm / 60);
            runEfs.push(speedMPerMin / w.avgHr);
          }
        }
      } else if (w.type === 'badminton') {
        badSessions += 1;
        badMinutes += w.durationMinutes;
        badSrpeAu += effectiveAu;
        if (w.avgHr) badHrs.push(w.avgHr);
        const peak = w.maxHr ?? w.avgHr;
        if (peak && (badPeakHr === null || peak > badPeakHr)) badPeakHr = peak;
        if (w.hrZoneSeconds) {
          badZ45Sec += w.hrZoneSeconds[3] + w.hrZoneSeconds[4];
        }
        if (typeof w.anaerobicTe === 'number') badAnaerobicTes.push(w.anaerobicTe);
      } else if (w.type === 'strength') {
        strSessions += 1;
        strMinutes += w.durationMinutes;
        strSrpeAu += effectiveAu;
        if (ctx && typeof ctx.rir === 'number') strRirs.push(ctx.rir);
        const sets = ctx?.totalSets ?? w.totalSets ?? 0;
        if (sets > 0) strTotalSets += sets;
      }
    }

    for (const ctx of rec.workoutContexts) {
      if (matchedCtxIds.has(ctx.activityId)) continue;
      const ctxAu = ctx.srpe * ctx.durationMinutes;
      if (ctx.modality === 'racket') {
        badSessions += 1;
        badMinutes += ctx.durationMinutes;
        badSrpeAu += ctxAu;
      } else if (ctx.modality === 'strength') {
        strSessions += 1;
        strMinutes += ctx.durationMinutes;
        strSrpeAu += ctxAu;
        if (ctx.totalSets && ctx.totalSets > 0) strTotalSets += ctx.totalSets;
        if (typeof ctx.rir === 'number') strRirs.push(ctx.rir);
      }
    }
  }

  // Last 72h (3 days): pending sRPE check, recent strength muscle groups & expanded lower-body eccentric overlap
  const pendingSrpeWorkouts: PendingSrpeWorkout[] = [];
  const muscleGroupSet = new Set<string>();
  const highImpactSports72h = new Set<string>();

  for (const rec of recent3) {
    const ctxIds = new Set(rec.workoutContexts.map((c) => c.activityId));
    for (const w of rec.garmin.workouts) {
      if (w.durationMinutes < 3) continue;
      if (!ctxIds.has(w.id)) {
        pendingSrpeWorkouts.push({
          date: rec.date,
          activityId: w.id,
          type: w.type,
          name: w.name,
          durationMinutes: w.durationMinutes,
        });
      }
      const meta = classifyWorkoutSport(w);
      if (
        meta.lowerBodyLoad === 'high' ||
        (meta.family === 'hiking' && w.durationMinutes >= 90)
      ) {
        highImpactSports72h.add(meta.label);
      }
      if (meta.family === 'strength' && w.exerciseSetsSummary) {
        for (const ex of w.exerciseSetsSummary) {
          if (/squat|deadlift|lunge|leg_press|leg_curl|leg_extension|calf|hip_thrust|glute/i.test(`${ex.category} ${ex.subCategory ?? ''}`)) {
            muscleGroupSet.add('下肢');
          }
        }
      }
    }
    for (const ctx of rec.workoutContexts) {
      if (ctx.modality === 'strength' && ctx.muscleGroups) {
        for (const mg of ctx.muscleGroups) {
          if (mg.trim()) muscleGroupSet.add(mg.trim());
        }
      }
      if (ctx.modality === 'racket') highImpactSports72h.add('羽球');
    }
  }

  // Last 7 days: daily calories & WHO weekly intensity minutes (moderate + 2*vigorous)
  const totals7d: number[] = [];
  const actives7d: number[] = [];
  const bmrs7d: number[] = [];
  let weeklyIntensityMinutes = 0;

  for (const rec of recent7) {
    const cal = rec.garmin.calories;
    if (cal) {
      if (typeof cal.total === 'number' && cal.total > 0) totals7d.push(cal.total);
      if (typeof cal.active === 'number' && cal.active >= 0) actives7d.push(cal.active);
      if (typeof cal.bmr === 'number' && cal.bmr > 0) bmrs7d.push(cal.bmr);
    }
    const im = rec.garmin.intensityMinutes;
    if (im && typeof im.totalWeighted === 'number' && im.totalWeighted > 0) {
      weeklyIntensityMinutes += im.totalWeighted;
    }
  }

  const latestCalRec = [...recent7]
    .reverse()
    .find((r) => r.garmin.calories && (r.garmin.calories.total ?? 0) > 0);
  const dailyEnergy: NonNullable<SportBreakdownSummary['dailyEnergy']> = {
    latestTotalKcal: latestCalRec?.garmin.calories?.total ?? null,
    latestActiveKcal: latestCalRec?.garmin.calories?.active ?? null,
    latestBmrKcal: latestCalRec?.garmin.calories?.bmr ?? null,
    avgTotalKcal7d: totals7d.length > 0 ? Math.round(mean(totals7d)) : null,
    avgActiveKcal7d: actives7d.length > 0 ? Math.round(mean(actives7d)) : null,
    avgBmrKcal7d: bmrs7d.length > 0 ? Math.round(mean(bmrs7d)) : null,
    weeklyIntensityMinutes: Math.round(weeklyIntensityMinutes),
    weeklyIntensityGoal: 150,
  };

  const recentMuscleGroups72h = [...muscleGroupSet];
  const hasLowerBodyStrength = recentMuscleGroups72h.some((mg) =>
    /下肢|腿|臀|深蹲|硬舉|legs?|lower/i.test(mg)
  );
  const impactSportLabel = [...highImpactSports72h].join('／');
  const lowerBodyOverlapWarning =
    hasLowerBodyStrength && impactSportLabel
      ? `近 72 小時內同時安排「下肢重訓」與「${impactSportLabel}」，股四頭／阿基里斯腱與膝關節離心負荷重疊，建議留意下肢痠痛 (DOMS) 並適度留 2–3 RIR 或調整步伐衝擊。`
      : null;

  const avgPaceSecPerKm =
    runDistanceForPaceM > 0
      ? Math.round(runDistanceWeightedTimeSec / (runDistanceForPaceM / 1000))
      : runFallbackPaces.length > 0
        ? Math.round(mean(runFallbackPaces))
        : null;

  const efficiencyFactor = runEfs.length > 0 ? Math.round(mean(runEfs) * 100) / 100 : null;

  let efTrendPct: number | null = null;
  if (runEfs.length >= 4) {
    const mid = Math.floor(runEfs.length / 2);
    const earlier = mean(runEfs.slice(0, mid));
    const recent = mean(runEfs.slice(mid));
    if (earlier > 0) {
      efTrendPct = Math.round(((recent - earlier) / earlier) * 1000) / 10;
    }
  }

  // All-time granular categories in SportBreakdownSummary (frontend uses computeSportWindowAnalytics for 7/30/180/365/all)
  const allTimeWindow = computeSportWindowAnalytics(sorted, profile, 'all');

  return {
    windowDays,
    running: {
      sessions: runSessions,
      totalDistanceKm: Math.round((runDistanceM / 1000) * 10) / 10,
      totalMinutes: Math.round(runMinutes),
      avgPaceSecPerKm,
      avgHr: runHrs.length > 0 ? Math.round(mean(runHrs)) : null,
      avgAerobicTe:
        runAerobicTes.length > 0 ? Math.round(mean(runAerobicTes) * 10) / 10 : null,
      efficiencyFactor,
      efTrendPct,
      srpeTotalAu: Math.round(runSrpeAu),
    },
    badminton: {
      sessions: badSessions,
      totalMinutes: Math.round(badMinutes),
      avgHr: badHrs.length > 0 ? Math.round(mean(badHrs)) : null,
      peakHr: badPeakHr,
      highIntensityZ45Minutes: Math.round(badZ45Sec / 60),
      avgAnaerobicTe:
        badAnaerobicTes.length > 0 ? Math.round(mean(badAnaerobicTes) * 10) / 10 : null,
      srpeTotalAu: Math.round(badSrpeAu),
    },
    strength: {
      sessions: strSessions,
      totalMinutes: Math.round(strMinutes),
      weeklySets: Math.round((strTotalSets / weeks) * 10) / 10,
      avgRir: strRirs.length > 0 ? Math.round(mean(strRirs) * 10) / 10 : null,
      srpeTotalAu: Math.round(strSrpeAu),
      recentMuscleGroups72h,
    },
    categories: allTimeWindow.categories,
    dailyEnergy,
    pendingSrpeWorkouts,
    lowerBodyOverlapWarning,
  };
}
