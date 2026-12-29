import type { DailyVaultRecord, PhysiologyProfile, WorkoutSummary } from '../types.js';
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
 * Uses manual workoutContexts when present, and automatically falls back to watch-estimated sRPE
 * for valid workouts (>= 3 min) that have not been manually rated.
 */
export function computeSrpeLoadTrack(records: DailyVaultRecord[]): SrpeLoadDay[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const dailyLoads: number[] = sorted.map((rec) => {
    const manualAu = rec.workoutContexts.reduce(
      (sum, wc) => sum + Math.max(0, wc.srpe) * Math.max(0, wc.durationMinutes),
      0
    );
    const matchedIds = new Set(rec.workoutContexts.map((wc) => wc.activityId));
    const autoAu = rec.garmin.workouts.reduce((sum, w) => {
      if (matchedIds.has(w.id) || w.durationMinutes < 3) return sum;
      return sum + estimateAutoWorkoutSrpe(w) * w.durationMinutes;
    }, 0);
    return manualAu + autoAu;
  });

  const alpha7 = 2 / (7 + 1);
  const results: SrpeLoadDay[] = [];
  let ewma7 = 0;

  for (let i = 0; i < sorted.length; i++) {
    const load = dailyLoads[i]!;
    ewma7 = i === 0 ? load : load * alpha7 + ewma7 * (1 - alpha7);

    const w7Slice = dailyLoads.slice(Math.max(0, i - 6), i + 1);
    const weeklyTotalAu = w7Slice.reduce((a, b) => a + b, 0);

    const prevW7Slice = i >= 13 ? dailyLoads.slice(i - 13, i - 6) : [];
    const prevWeeklyTotal = prevW7Slice.reduce((a, b) => a + b, 0);
    const weeklyChangePct =
      prevW7Slice.length === 7 && prevWeeklyTotal >= 200
        ? ((weeklyTotalAu - prevWeeklyTotal) / prevWeeklyTotal) * 100
        : null;

    // Uncoupled chronic baseline: days [i-27 .. i-7] (21 days strictly prior to current 7-day acute window)
    let chronicUncoupled: number | null = null;
    let uncoupledAcwr: number | null = null;
    let acwrGuardedReason: string | null = null;

    if (i < 27) {
      acwrGuardedReason = `冷啟動保護中（需 28 天歷史，目前第 ${i + 1} 天）`;
    } else {
      const priorWindow = dailyLoads.slice(i - 27, i - 6); // 21 days
      chronicUncoupled = mean(priorWindow);
      // Low chronic load floor prevents false-positive ACWR spikes after detraining/vacation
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

    results.push({
      date: sorted[i]!.date,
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

  return results;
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
      const weightedHours =
        (z1 * 45 + z2 * 65 + z3 * 82 + z4 * 100 + z5 * 125) / 3600;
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
 */
export function computeAerobicPmcTrack(
  records: DailyVaultRecord[],
  profile: PhysiologyProfile
): AerobicPmcDay[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const decayCtl = Math.exp(-1 / 42);
  const decayAtl = Math.exp(-1 / 7);

  let ctl = 0;
  let atl = 0;
  const results: AerobicPmcDay[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const rec = sorted[i]!;
    const dailyHrTss = rec.garmin.workouts
      .filter((w) => w.isAerobicEndurance)
      .reduce((sum, w) => sum + computeWorkoutHrTss(w, profile), 0);

    const tsb = ctl - atl; // Pre-workout form for today
    ctl = ctl * decayCtl + dailyHrTss * (1 - decayCtl);
    atl = atl * decayAtl + dailyHrTss * (1 - decayAtl);

    const rampRateWeekly = i >= 7 ? ctl - results[i - 7]!.ctl42d : null;

    results.push({
      date: rec.date,
      dailyHrTss,
      ctl42d: Math.round(ctl * 10) / 10,
      atl7d: Math.round(atl * 10) / 10,
      tsb: Math.round(tsb * 10) / 10,
      rampRateWeekly: rampRateWeekly !== null ? Math.round(rampRateWeekly * 10) / 10 : null,
    });
  }

  return results;
}

/**
 * Aerobic-only 3-Zone Intensity Distribution (Seiler model).
 * Strictly filters out strength training and avoids false "Junk Miles" flags for <5h/wk athletes.
 */
export function computeAerobicZoneDistribution(
  records: DailyVaultRecord[],
  windowDays = 28
): AerobicZoneSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const slice = sorted.slice(-windowDays);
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
  const weeks = Math.max(1, slice.length / 7);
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

export interface SportMeta {
  key: string;
  label: string;
  icon: string;
  accent: SportAccent;
  isDistanceSport: boolean;
}

export interface SportSessionPoint {
  id: string;
  date: string;
  name: string;
  type: WorkoutSummary['type'];
  durationMinutes: number;
  distanceKm: number | null;
  avgPaceSecPerKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  activeCalories: number | null;
  aerobicTe: number | null;
  anaerobicTe: number | null;
  efficiencyFactor: number | null;
  au: number;
  srpe: number;
  isManualSrpe: boolean;
  hrZoneSeconds?: [number, number, number, number, number];
  totalSets?: number;
  rir?: number;
  muscleGroups?: string[];
}

export interface SportCategoryAnalytics {
  key: string;
  label: string;
  icon: string;
  accent: SportAccent;
  isDistanceSport: boolean;
  sessions: number;
  sessions28d: number;
  lastDate: string;
  totalMinutes: number;
  avgMinutes: number;
  longestMinutes: number;
  totalDistanceKm: number;
  totalCalories: number;
  avgHr: number | null;
  peakHr: number | null;
  avgAerobicTe: number | null;
  avgAnaerobicTe: number | null;
  highIntensityZ45Minutes: number;
  avgPaceSecPerKm: number | null;
  efficiencyFactor: number | null;
  efTrendPct: number | null;
  weeklySets: number;
  avgRir: number | null;
  recentMuscleGroups72h: string[];
  srpeTotalAu: number;
  avgAuPerSession: number;
  /** % change between earlier half and recent half of sessions (requires >= 2 sessions) */
  loadTrendPct: number | null;
  /** bpm change between earlier half and recent half avg HR (requires >= 2 sessions with HR) */
  hrTrendDelta: number | null;
  /** % change in session duration between earlier and recent half */
  durationTrendPct: number | null;
  /** Cumulative seconds spent in HR zones Z1..Z5 across sessions of this sport */
  hrZoneTotalsSec: [number, number, number, number, number];
  /** Sport-specific plain-Chinese coaching insights */
  insights: string[];
  /** Chronological session timeline for trend charts & full history */
  points: SportSessionPoint[];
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
  /** Dynamic analytics across ALL sports the user has ever recorded */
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
  /** Warns when lower-body strength overlaps with running/badminton within 72h */
  lowerBodyOverlapWarning: string | null;
}

export function classifyWorkoutSport(
  w: Pick<WorkoutSummary, 'type' | 'name' | 'rawActivityType'>
): SportMeta {
  const raw = (w.rawActivityType ?? '').toLowerCase();
  const name = (w.name ?? '').trim();
  const text = `${raw} ${name.toLowerCase()}`;

  if (/snowboard|單板|雪板/.test(text)) {
    return { key: 'snowboard', label: '單板滑雪', icon: '🏂', accent: 'cyan', isDistanceSport: true };
  }
  if (/ski|雙板|滑雪/.test(text)) {
    return { key: 'skiing', label: '雙板滑雪', icon: '⛷️', accent: 'cyan', isDistanceSport: true };
  }
  if (/mobility|stretch|flexibility|活動度|伸展|放鬆|暖身|滾筒/.test(text)) {
    return { key: 'mobility', label: '活動度／伸展', icon: '🧘', accent: 'teal', isDistanceSport: false };
  }
  if (/yoga|pilates|瑜珈|瑜伽|皮拉提斯/.test(text)) {
    return { key: 'yoga', label: '瑜珈／皮拉提斯', icon: '🧘', accent: 'purple', isDistanceSport: false };
  }
  if (/badminton|羽球|羽毛球/.test(text)) {
    return { key: 'badminton', label: '羽球', icon: '🏸', accent: 'orange', isDistanceSport: false };
  }
  if (/tennis|squash|pickleball|table_tennis|網球|壁球|桌球|匹克球/.test(text)) {
    return { key: 'racket_other', label: '持拍球類', icon: '🎾', accent: 'orange', isDistanceSport: false };
  }
  if (w.type === 'badminton') {
    return { key: 'badminton', label: '羽球', icon: '🏸', accent: 'orange', isDistanceSport: false };
  }
  if (w.type === 'running' || /run|跑步|慢跑|越野跑|路跑|跑步機/.test(text)) {
    return { key: 'running', label: '跑步', icon: '🏃', accent: 'blue', isDistanceSport: true };
  }
  if (w.type === 'strength' || /strength|weight|重訓|肌力|舉重|健身/.test(text)) {
    return { key: 'strength', label: '重訓', icon: '🏋️', accent: 'green', isDistanceSport: false };
  }
  if (w.type === 'cycling' || /cycl|bike|bik|單車|騎車|自行車|飛輪/.test(text)) {
    return { key: 'cycling', label: '單車', icon: '🚴', accent: 'blue', isDistanceSport: true };
  }
  if (w.type === 'swimming' || /swim|游泳/.test(text)) {
    return { key: 'swimming', label: '游泳', icon: '🏊', accent: 'cyan', isDistanceSport: true };
  }
  if (/hik|mountain|登山|健行|爬山|百岳/.test(text)) {
    return { key: 'hiking', label: '登山健行', icon: '🥾', accent: 'green', isDistanceSport: true };
  }
  if (w.type === 'walking' || /walk|步行|散步|健走/.test(text)) {
    return { key: 'walking', label: '步行', icon: '🚶', accent: 'teal', isDistanceSport: true };
  }
  if (w.type === 'hiit' || /hiit|cardio|tabata|間歇|有氧/.test(text)) {
    return { key: 'hiit', label: 'HIIT／有氧', icon: '🔥', accent: 'rose', isDistanceSport: false };
  }
  if (/climb|boulder|攀岩|抱石/.test(text)) {
    return { key: 'climbing', label: '攀岩／抱石', icon: '🧗', accent: 'orange', isDistanceSport: false };
  }
  if (/row|划船/.test(text)) {
    return { key: 'rowing', label: '划船', icon: '🚣', accent: 'cyan', isDistanceSport: true };
  }
  if (/basketball|soccer|football|volleyball|baseball|籃球|足球|排球|棒球/.test(text)) {
    return { key: 'team_sport', label: '球類運動', icon: '🏀', accent: 'orange', isDistanceSport: false };
  }

  const fallbackLabel = name || (w.rawActivityType ? w.rawActivityType.replace(/_/g, ' ') : '其他運動');
  return {
    key: `custom:${fallbackLabel.toLowerCase()}`,
    label: fallbackLabel,
    icon: '🏅',
    accent: 'purple',
    isDistanceSport: false,
  };
}

export function formatPaceMinSec(secPerKm: number | null): string {
  if (secPerKm === null || !Number.isFinite(secPerKm) || secPerKm <= 0) return '—';
  const rounded = Math.round(secPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')} /km`;
}

/**
 * Tri-Sport Specialty Breakdown (Running / Badminton / Strength Training).
 * Preserves Track A (sRPE-TL) vs Track B (aerobic hrTSS) separation while surfacing
 * modality-specific physiology: Running EF & pace, Badminton Z4-5 & anaerobic TE,
 * Strength working sets / RIR / 72h muscle-group overlap, and daily energy metrics.
 */
export function computeSportBreakdown(
  records: DailyVaultRecord[],
  _profile?: PhysiologyProfile,
  windowDays = 28
): SportBreakdownSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const slice = sorted.slice(-windowDays);
  const recent7 = sorted.slice(-7);
  const recent3 = sorted.slice(-3);
  const weeks = Math.max(1, slice.length / 7);

  // Running accumulators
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

  // Badminton accumulators
  let badSessions = 0;
  let badMinutes = 0;
  const badHrs: number[] = [];
  let badPeakHr: number | null = null;
  let badZ45Sec = 0;
  const badAnaerobicTes: number[] = [];
  let badSrpeAu = 0;

  // Strength accumulators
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

    // Account for manually logged contexts without a matching watch activity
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

  // Last 72h (3 days): pending sRPE check, recent strength muscle groups & lower-body overlap
  const pendingSrpeWorkouts: PendingSrpeWorkout[] = [];
  const muscleGroupSet = new Set<string>();
  let recentLowerBodyImpactSport: string | null = null;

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
      if (w.type === 'badminton') recentLowerBodyImpactSport = '羽球';
      else if (w.type === 'running' && !recentLowerBodyImpactSport) recentLowerBodyImpactSport = '跑步';
    }
    for (const ctx of rec.workoutContexts) {
      if (ctx.modality === 'strength' && ctx.muscleGroups) {
        for (const mg of ctx.muscleGroups) {
          if (mg.trim()) muscleGroupSet.add(mg.trim());
        }
      }
      if (ctx.modality === 'racket') recentLowerBodyImpactSport = '羽球';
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
  const lowerBodyOverlapWarning =
    hasLowerBodyStrength && recentLowerBodyImpactSport
      ? `近 72 小時內同時安排「下肢重訓」與「${recentLowerBodyImpactSport}」，股四頭／阿基里斯腱與膝關節離心負荷重疊，建議留意下肢痠痛 (DOMS) 並適度留 2–3 RIR 或調整步伐衝擊。`
      : null;

  const avgPaceSecPerKm =
    runDistanceForPaceM > 0
      ? Math.round(runDistanceWeightedTimeSec / (runDistanceForPaceM / 1000))
      : runFallbackPaces.length > 0
        ? Math.round(mean(runFallbackPaces))
        : null;

  const efficiencyFactor =
    runEfs.length > 0 ? Math.round(mean(runEfs) * 100) / 100 : null;

  let efTrendPct: number | null = null;
  if (runEfs.length >= 4) {
    const mid = Math.floor(runEfs.length / 2);
    const earlier = mean(runEfs.slice(0, mid));
    const recent = mean(runEfs.slice(mid));
    if (earlier > 0) {
      efTrendPct = Math.round(((recent - earlier) / earlier) * 1000) / 10;
    }
  }

  // Dynamic All-Sports Analytics across ALL records in Vault
  const sliceDateSet = new Set(slice.map((r) => r.date));
  const recent3DateSet = new Set(recent3.map((r) => r.date));

  interface CategoryBucket {
    meta: SportMeta;
    points: SportSessionPoint[];
    sessions28d: number;
    distanceM: number;
    paceDistanceM: number;
    paceTimeSec: number;
    fallbackPaces: number[];
    calories: number;
    hrs: number[];
    peakHr: number | null;
    aerobicTes: number[];
    anaerobicTes: number[];
    efs: number[];
    hrZones: [number, number, number, number, number];
    totalSets28d: number;
    rirs: number[];
    muscles72h: Set<string>;
  }

  const buckets = new Map<string, CategoryBucket>();
  const ensureBucket = (meta: SportMeta): CategoryBucket => {
    let b = buckets.get(meta.key);
    if (!b) {
      b = {
        meta,
        points: [],
        sessions28d: 0,
        distanceM: 0,
        paceDistanceM: 0,
        paceTimeSec: 0,
        fallbackPaces: [],
        calories: 0,
        hrs: [],
        peakHr: null,
        aerobicTes: [],
        anaerobicTes: [],
        efs: [],
        hrZones: [0, 0, 0, 0, 0],
        totalSets28d: 0,
        rirs: [],
        muscles72h: new Set<string>(),
      };
      buckets.set(meta.key, b);
    }
    return b;
  };

  for (const rec of sorted) {
    const in28d = sliceDateSet.has(rec.date);
    const in72h = recent3DateSet.has(rec.date);
    const ctxByActivity = new Map(rec.workoutContexts.map((c) => [c.activityId, c]));
    const matchedCtxIds = new Set<string>();

    for (const w of rec.garmin.workouts) {
      if (w.durationMinutes < 3) continue;
      const meta = classifyWorkoutSport(w);
      const b = ensureBucket(meta);
      const ctx = ctxByActivity.get(w.id);
      if (ctx) matchedCtxIds.add(ctx.activityId);

      const srpe = ctx ? ctx.srpe : estimateAutoWorkoutSrpe(w);
      const dur = ctx ? ctx.durationMinutes : w.durationMinutes;
      const au = Math.round(srpe * dur);
      const distKm = w.distanceMeters && w.distanceMeters > 0 ? Math.round((w.distanceMeters / 1000) * 100) / 100 : null;

      let pointEf: number | null = null;
      if (w.distanceMeters && w.distanceMeters > 0) {
        b.distanceM += w.distanceMeters;
        if (w.durationMinutes > 0) {
          b.paceDistanceM += w.distanceMeters;
          b.paceTimeSec += w.durationMinutes * 60;
          if (w.avgHr && w.avgHr > 0) {
            pointEf = Math.round(((w.distanceMeters / w.durationMinutes) / w.avgHr) * 100) / 100;
            b.efs.push(pointEf);
          }
        }
      } else if (w.avgPaceSecPerKm && w.avgPaceSecPerKm > 0) {
        b.fallbackPaces.push(w.avgPaceSecPerKm);
        if (w.avgHr && w.avgHr > 0) {
          pointEf = Math.round(((1000 / (w.avgPaceSecPerKm / 60)) / w.avgHr) * 100) / 100;
          b.efs.push(pointEf);
        }
      }

      if (in28d) b.sessions28d += 1;
      if (w.activeCalories && w.activeCalories > 0) b.calories += w.activeCalories;
      if (w.avgHr && w.avgHr > 0) b.hrs.push(w.avgHr);
      const peak = w.maxHr ?? w.avgHr ?? null;
      if (peak !== null && (b.peakHr === null || peak > b.peakHr)) b.peakHr = peak;
      if (typeof w.aerobicTe === 'number' && w.aerobicTe > 0) b.aerobicTes.push(w.aerobicTe);
      if (typeof w.anaerobicTe === 'number' && w.anaerobicTe > 0) b.anaerobicTes.push(w.anaerobicTe);
      if (w.hrZoneSeconds) {
        b.hrZones[0] += w.hrZoneSeconds[0] ?? 0;
        b.hrZones[1] += w.hrZoneSeconds[1] ?? 0;
        b.hrZones[2] += w.hrZoneSeconds[2] ?? 0;
        b.hrZones[3] += w.hrZoneSeconds[3] ?? 0;
        b.hrZones[4] += w.hrZoneSeconds[4] ?? 0;
      }
      const sets = ctx?.totalSets ?? w.totalSets ?? 0;
      if (sets > 0 && in28d) b.totalSets28d += sets;
      if (ctx && typeof ctx.rir === 'number') b.rirs.push(ctx.rir);
      if (in72h && ctx?.muscleGroups) {
        for (const mg of ctx.muscleGroups) {
          if (mg.trim()) b.muscles72h.add(mg.trim());
        }
      }

      b.points.push({
        id: w.id,
        date: rec.date,
        name: w.name,
        type: w.type,
        durationMinutes: w.durationMinutes,
        distanceKm: distKm,
        avgPaceSecPerKm: w.avgPaceSecPerKm ?? null,
        avgHr: w.avgHr ?? null,
        maxHr: w.maxHr ?? null,
        activeCalories: w.activeCalories ?? null,
        aerobicTe: typeof w.aerobicTe === 'number' ? Math.round(w.aerobicTe * 10) / 10 : null,
        anaerobicTe: typeof w.anaerobicTe === 'number' ? Math.round(w.anaerobicTe * 10) / 10 : null,
        efficiencyFactor: pointEf,
        au,
        srpe,
        isManualSrpe: Boolean(ctx),
        hrZoneSeconds: w.hrZoneSeconds,
        totalSets: sets > 0 ? sets : undefined,
        rir: ctx?.rir,
        muscleGroups: ctx?.muscleGroups,
      });
    }

    for (const ctx of rec.workoutContexts) {
      if (matchedCtxIds.has(ctx.activityId) || ctx.durationMinutes < 3) continue;
      const meta: SportMeta =
        ctx.modality === 'racket'
          ? { key: 'badminton', label: '羽球', icon: '🏸', accent: 'orange', isDistanceSport: false }
          : ctx.modality === 'strength'
            ? { key: 'strength', label: '重訓', icon: '🏋️', accent: 'green', isDistanceSport: false }
            : ctx.modality === 'aerobic'
              ? { key: 'running', label: '跑步', icon: '🏃', accent: 'blue', isDistanceSport: true }
              : { key: 'mixed', label: '綜合訓練', icon: '⚡', accent: 'purple', isDistanceSport: false };
      const b = ensureBucket(meta);
      if (in28d) b.sessions28d += 1;
      if (ctx.totalSets && ctx.totalSets > 0 && in28d) b.totalSets28d += ctx.totalSets;
      if (typeof ctx.rir === 'number') b.rirs.push(ctx.rir);
      if (in72h && ctx.muscleGroups) {
        for (const mg of ctx.muscleGroups) {
          if (mg.trim()) b.muscles72h.add(mg.trim());
        }
      }
      b.points.push({
        id: ctx.activityId,
        date: rec.date,
        name: meta.label,
        type: ctx.modality === 'racket' ? 'badminton' : ctx.modality === 'strength' ? 'strength' : 'other',
        durationMinutes: ctx.durationMinutes,
        distanceKm: null,
        avgPaceSecPerKm: null,
        avgHr: null,
        maxHr: null,
        activeCalories: null,
        aerobicTe: null,
        anaerobicTe: null,
        efficiencyFactor: null,
        au: Math.round(ctx.srpe * ctx.durationMinutes),
        srpe: ctx.srpe,
        isManualSrpe: true,
        totalSets: ctx.totalSets,
        rir: ctx.rir,
        muscleGroups: ctx.muscleGroups,
      });
    }
  }

  const computeHalfPctTrend = (vals: number[]): number | null => {
    if (vals.length < 2) return null;
    const mid = Math.floor(vals.length / 2);
    const earlier = mean(vals.slice(0, mid));
    const recent = mean(vals.slice(mid));
    if (earlier <= 0) return null;
    return Math.round(((recent - earlier) / earlier) * 1000) / 10;
  };

  const computeHalfDelta = (vals: number[]): number | null => {
    if (vals.length < 2) return null;
    const mid = Math.floor(vals.length / 2);
    return Math.round((mean(vals.slice(mid)) - mean(vals.slice(0, mid))) * 10) / 10;
  };

  const categories: SportCategoryAnalytics[] = [...buckets.values()]
    .map((b): SportCategoryAnalytics => {
      const sessions = b.points.length;
      const totalMinutes = Math.round(b.points.reduce((s, p) => s + p.durationMinutes, 0));
      const avgMinutes = sessions > 0 ? Math.round(totalMinutes / sessions) : 0;
      const longestMinutes = b.points.reduce((m, p) => Math.max(m, p.durationMinutes), 0);
      const totalDistanceKm = Math.round((b.distanceM / 1000) * 10) / 10;
      const totalCalories = Math.round(b.calories);
      const avgHr = b.hrs.length > 0 ? Math.round(mean(b.hrs)) : null;
      const avgAerobicTe = b.aerobicTes.length > 0 ? Math.round(mean(b.aerobicTes) * 10) / 10 : null;
      const avgAnaerobicTe = b.anaerobicTes.length > 0 ? Math.round(mean(b.anaerobicTes) * 10) / 10 : null;
      const highIntensityZ45Minutes = Math.round((b.hrZones[3] + b.hrZones[4]) / 60);
      const catAvgPace =
        b.paceDistanceM > 0
          ? Math.round(b.paceTimeSec / (b.paceDistanceM / 1000))
          : b.fallbackPaces.length > 0
            ? Math.round(mean(b.fallbackPaces))
            : null;
      const catEf = b.efs.length > 0 ? Math.round(mean(b.efs) * 100) / 100 : null;
      const catEfTrend = b.efs.length >= 2 ? computeHalfPctTrend(b.efs) : null;
      const srpeTotalAu = Math.round(b.points.reduce((s, p) => s + p.au, 0));
      const avgAuPerSession = sessions > 0 ? Math.round(srpeTotalAu / sessions) : 0;
      const loadTrendPct = computeHalfPctTrend(b.points.map((p) => p.au));
      const durationTrendPct = computeHalfPctTrend(b.points.map((p) => p.durationMinutes));
      const hrTrendDelta = computeHalfDelta(b.hrs);
      const lastDate = b.points[b.points.length - 1]?.date ?? '';

      // Sport-specific plain-Chinese coaching insights
      const insights: string[] = [];
      const hoursStr = totalMinutes >= 120 ? `${(totalMinutes / 60).toFixed(1)} 小時` : `${totalMinutes} 分鐘`;

      if (b.meta.key === 'snowboard' || b.meta.key === 'skiing') {
        insights.push(
          `累計 ${sessions} 趟共滑行 ${totalDistanceKm} km（${hoursStr}），單次最長 ${longestMinutes} 分鐘、總消耗 ${totalCalories.toLocaleString()} kcal。`
        );
        insights.push(
          `雪板屬長時間下肢離心與核心耐力負荷${avgHr ? `（均心率 ${avgHr} / 峰值 ${b.peakHr ?? avgHr} bpm）` : ''}，連續多日滑行後建議補充碳水與電解質，並觀察隔夜 HRV 與股四頭痠痛。`
        );
      } else if (b.meta.key === 'mobility' || b.meta.key === 'yoga') {
        insights.push(
          `累計 ${sessions} 次共 ${hoursStr}（平均每次 ${avgMinutes} 分鐘）${avgHr ? `，平均心率 ${avgHr} bpm，維持在低壓恢復區間` : ''}。`
        );
        insights.push(
          `規律安排活動度與伸展能有效改善關節活動範圍、加速重訓或高衝擊運動後的筋膜放鬆。`
        );
      } else if (b.meta.key === 'running') {
        insights.push(
          `累計 ${sessions} 次共 ${totalDistanceKm} km，平均配速 ${formatPaceMinSec(catAvgPace)}${catEf ? `、有氧效率 EF ${catEf}` : ''}。`
        );
        if (catEfTrend !== null) {
          insights.push(
            catEfTrend >= 0
              ? `近期有氧效率提升 ${catEfTrend > 0 ? '+' : ''}${catEfTrend}%，代表同配速下心血管負擔更輕鬆。`
              : `近期有氧效率略降 ${catEfTrend}%，可能受疲勞、氣溫或配速偏快影響，可穿插輕鬆 Zone 2 慢跑打底。`
          );
        }
      } else if (b.meta.key === 'badminton' || b.meta.key === 'racket_other') {
        insights.push(
          `累計 ${sessions} 場共 ${hoursStr}，均心率 ${avgHr ?? '—'} / 峰值 ${b.peakHr ?? '—'} bpm，高強度 Z4–Z5 累計 ${highIntensityZ45Minutes} 分鐘。`
        );
        if (avgAnaerobicTe !== null) {
          insights.push(
            `平均無氧訓練效果 ${avgAnaerobicTe}，多拍急停折返對下肢爆發力與阿基里斯腱負荷高，隔日宜搭配活動度伸展。`
          );
        }
      } else if (b.meta.key === 'strength') {
        insights.push(
          `累計 ${sessions} 次重訓共 ${hoursStr}（平均每次 ${avgMinutes} 分鐘、均心率 ${avgHr ?? '—'} bpm）。`
        );
        if (b.totalSets28d > 0 || b.rirs.length > 0) {
          insights.push(
            `近 28 天週均有效組數 ${Math.round((b.totalSets28d / weeks) * 10) / 10} 組${b.rirs.length > 0 ? `、平均 RIR ${Math.round(mean(b.rirs) * 10) / 10}` : ''}；點下方各筆紀錄可補充肌群與組數。`
          );
        } else {
          insights.push(
            `點下方單筆重訓可快速記錄肌群、組數與 RIR，幫助狐狸教練自動偵測下肢負荷重疊。`
          );
        }
      } else {
        insights.push(
          `累計 ${sessions} 次共 ${hoursStr}${totalDistanceKm > 0 ? `、總距離 ${totalDistanceKm} km` : ''}${totalCalories > 0 ? `、消耗 ${totalCalories.toLocaleString()} kcal` : ''}。`
        );
      }

      if (loadTrendPct !== null && sessions >= 2) {
        if (loadTrendPct >= 15) {
          insights.push(`近期單次平均負荷較前期上升 +${loadTrendPct}%（均 ${avgAuPerSession} AU），增量明顯，記得留意恢復節奏。`);
        } else if (loadTrendPct <= -15) {
          insights.push(`近期單次平均負荷較前期下降 ${loadTrendPct}%（均 ${avgAuPerSession} AU），處於減量或輕鬆維持期。`);
        } else {
          insights.push(`近期單次負荷穩定（變化 ${loadTrendPct >= 0 ? '+' : ''}${loadTrendPct}%，均 ${avgAuPerSession} AU）。`);
        }
      }

      return {
        key: b.meta.key,
        label: b.meta.label,
        icon: b.meta.icon,
        accent: b.meta.accent,
        isDistanceSport: b.meta.isDistanceSport || totalDistanceKm > 0,
        sessions,
        sessions28d: b.sessions28d,
        lastDate,
        totalMinutes,
        avgMinutes,
        longestMinutes,
        totalDistanceKm,
        totalCalories,
        avgHr,
        peakHr: b.peakHr,
        avgAerobicTe,
        avgAnaerobicTe,
        highIntensityZ45Minutes,
        avgPaceSecPerKm: catAvgPace,
        efficiencyFactor: catEf,
        efTrendPct: catEfTrend,
        weeklySets: Math.round((b.totalSets28d / weeks) * 10) / 10,
        avgRir: b.rirs.length > 0 ? Math.round(mean(b.rirs) * 10) / 10 : null,
        recentMuscleGroups72h: [...b.muscles72h],
        srpeTotalAu,
        avgAuPerSession,
        loadTrendPct,
        hrTrendDelta,
        durationTrendPct,
        hrZoneTotalsSec: b.hrZones,
        insights,
        points: b.points,
      };
    })
    .sort((a, b) => {
      const dateCmp = b.lastDate.localeCompare(a.lastDate);
      if (dateCmp !== 0) return dateCmp;
      return b.totalMinutes - a.totalMinutes;
    });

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
    categories,
    dailyEnergy,
    pendingSrpeWorkouts,
    lowerBodyOverlapWarning,
  };
}

