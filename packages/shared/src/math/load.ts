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
 * Track A: Whole-body Internal Load (Foster sRPE x duration_min in AU).
 * Strictly isolated from hrTSS / TRIMP.
 */
export function computeSrpeLoadTrack(records: DailyVaultRecord[]): SrpeLoadDay[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const dailyLoads: number[] = sorted.map((rec) =>
    rec.workoutContexts.reduce((sum, wc) => sum + Math.max(0, wc.srpe) * Math.max(0, wc.durationMinutes), 0)
  );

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
