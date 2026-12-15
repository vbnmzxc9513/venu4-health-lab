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
    dailyEnergy,
    pendingSrpeWorkouts,
    lowerBodyOverlapWarning,
  };
}

