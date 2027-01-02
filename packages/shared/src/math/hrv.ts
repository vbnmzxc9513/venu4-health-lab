import type {
  CalibrationStage,
  DailyVaultRecord,
  HrvDayAnalysis,
  QuadrantCode,
} from '../types.js';
import { isEffectiveBaselineExcluded, isEffectiveValidNight, shiftIsoDate } from '../merge.js';

export function toLnRmssd(ms: number): number {
  if (ms <= 0) throw new Error('rMSSD must be positive');
  return Math.log(ms);
}

export function fromLnRmssd(lnVal: number): number {
  return Math.exp(lnVal);
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

export function sampleSd(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((acc, v) => acc + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function getCalibrationStage(validBaselineDays: number): CalibrationStage {
  if (validBaselineDays < 7) return 'day_1_6';
  if (validBaselineDays < 28) return 'day_7_27';
  if (validBaselineDays < 60) return 'day_28_59';
  return 'calibrated_60d';
}

/**
 * Corrected HRV x RHR 4-Quadrant Classification (Plews / Le Meur / Kiviniemi):
 * X-axis: RHR Z-score (negative = lower RHR left, positive = higher RHR right)
 * Y-axis: ln(rMSSD) Z-score (positive = higher HRV top, negative = lower HRV bottom)
 *
 * - Center (+/- 0.5 SD box): swc_homeostasis
 * - Extreme top-left (hrvZ > +1.5 & rhrZ < -1.0) WITH elevated subjective fatigue/load: q3a_parasympathetic_nfor
 * - Top-left (hrvZ > +0.5 & rhrZ <= +0.5): q1_positive_adaptation
 * - Extreme bottom-left (hrvZ < -0.5 & rhrZ < -1.0 & absolute RHR <= 50): q3b_parasympathetic_saturation
 * - Bottom-right (hrvZ < -0.5 & rhrZ > +0.5): q2_sympathetic_load
 * - Top-right (hrvZ > +0.5 & rhrZ > +0.5): q_artifact_coactivation
 */
export function classifyQuadrant(params: {
  hrvZ: number | null;
  rhrZ: number | null;
  rhrBpm: number | null;
  hooperTotal?: number;
  highRecentLoad?: boolean;
}): QuadrantCode {
  const { hrvZ, rhrZ, rhrBpm, hooperTotal, highRecentLoad } = params;
  if (hrvZ === null || rhrZ === null) return 'missing_data';

  // Center SWC box (±0.5 SD)
  if (Math.abs(hrvZ) <= 0.5 && Math.abs(rhrZ) <= 0.5) {
    return 'swc_homeostasis';
  }

  // Top-right: both HRV & RHR elevated -> optical artifact / ectopic / co-activation
  if (hrvZ > 0.5 && rhrZ > 0.5) {
    return 'q_artifact_coactivation';
  }

  // Bottom-right: HRV down & RHR up -> acute sympathetic load / fatigue / illness prodrome
  if (hrvZ < -0.5 && rhrZ >= 0) {
    return 'q2_sympathetic_load';
  }
  if (rhrZ > 0.5 && hrvZ <= 0) {
    return 'q2_sympathetic_load';
  }

  // Extreme Top-left: Parasympathetic Hyperactivity / NFOR when accompanied by high fatigue or high load
  if (hrvZ > 1.5 && rhrZ < -1.0) {
    const fatigued = (hooperTotal !== undefined && hooperTotal >= 18) || Boolean(highRecentLoad);
    return fatigued ? 'q3a_parasympathetic_nfor' : 'q1_positive_adaptation';
  }

  // Top-left: Positive adaptation / supercompensation
  if (hrvZ > 0.5 && rhrZ <= 0.5) {
    return 'q1_positive_adaptation';
  }

  // Bottom-left: True Parasympathetic Saturation in low-RHR endurance athletes
  if (hrvZ < -0.5 && rhrZ < -0.5) {
    if (rhrBpm !== null && rhrBpm <= 50) {
      return 'q3b_parasympathetic_saturation';
    }
    return 'q2_sympathetic_load';
  }

  return 'swc_homeostasis';
}

export function computeHrvSeries(records: DailyVaultRecord[]): HrvDayAnalysis[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const results: HrvDayAnalysis[] = [];
  let belowSwcStreak = 0;

  for (let i = 0; i < sorted.length; i++) {
    const rec = sorted[i]!;
    const g = rec.garmin;
    const validToday = isEffectiveValidNight(rec);
    const excludedToday = isEffectiveBaselineExcluded(rec);
    const isValidToday =
      validToday &&
      !excludedToday &&
      g.hrvNightMs !== null &&
      g.hrvNightMs > 0;

    const todayLn = isValidToday && g.hrvNightMs !== null ? toLnRmssd(g.hrvNightMs) : null;
    const todayRhr = validToday ? g.restingHr : null;

    // 60-day historical baseline window (strictly excluding invalid nights, health-excluded days, and dates > 59d prior)
    const cutoff60 = shiftIsoDate(rec.date, -59);
    const window60Start = Math.max(0, i - 59);
    const validLn60: number[] = [];
    const validRhr60: number[] = [];
    for (let j = window60Start; j <= i; j++) {
      const r = sorted[j]!;
      if (r.date < cutoff60) continue;
      if (!isEffectiveValidNight(r) || isEffectiveBaselineExcluded(r)) continue;
      if (r.garmin.hrvNightMs !== null && r.garmin.hrvNightMs > 0) {
        validLn60.push(toLnRmssd(r.garmin.hrvNightMs));
      }
      if (r.garmin.restingHr !== null && r.garmin.restingHr > 0) {
        validRhr60.push(r.garmin.restingHr);
      }
    }

    // 7-day rolling window for rolling mean & ln(rMSSD) CV%
    const cutoff7 = shiftIsoDate(rec.date, -6);
    const window7Start = Math.max(0, i - 6);
    const validLn7: number[] = [];
    for (let j = window7Start; j <= i; j++) {
      const r = sorted[j]!;
      if (r.date < cutoff7) continue;
      if (!isEffectiveValidNight(r)) continue;
      if (r.garmin.hrvNightMs !== null && r.garmin.hrvNightMs > 0) {
        validLn7.push(toLnRmssd(r.garmin.hrvNightMs));
      }
    }

    const stage = getCalibrationStage(validLn60.length);
    const baseLnMean = validLn60.length >= 7 ? mean(validLn60) : null;
    const baseLnSd = validLn60.length >= 7 ? Math.max(sampleSd(validLn60), 0.03) : null;
    const swcLowLn = baseLnMean !== null && baseLnSd !== null ? baseLnMean - 0.5 * baseLnSd : null;
    const swcHighLn = baseLnMean !== null && baseLnSd !== null ? baseLnMean + 0.5 * baseLnSd : null;

    const baseRhrMean = validRhr60.length >= 7 ? mean(validRhr60) : null;
    const baseRhrSd = validRhr60.length >= 7 ? Math.max(sampleSd(validRhr60), 1.0) : null;

    const rolling7dLn = validLn7.length >= 3 ? mean(validLn7) : null;
    const cv7dPct =
      validLn7.length >= 4 && rolling7dLn !== null && rolling7dLn > 0
        ? (sampleSd(validLn7) / rolling7dLn) * 100
        : null;

    // Z-scores use 7d rolling ln(rMSSD) when available for stability, falling back to todayLn
    const hrvZ =
      todayLn !== null && baseLnMean !== null && baseLnSd !== null
        ? (todayLn - baseLnMean) / baseLnSd
        : null;
    const rhrZ =
      todayRhr !== null && baseRhrMean !== null && baseRhrSd !== null
        ? (todayRhr - baseRhrMean) / baseRhrSd
        : null;

    if (todayLn !== null && swcLowLn !== null && todayLn < swcLowLn) {
      belowSwcStreak += 1;
    } else if (todayLn !== null) {
      belowSwcStreak = 0;
    }

    const quadrant =
      stage === 'day_1_6'
        ? 'missing_data'
        : classifyQuadrant({
            hrvZ,
            rhrZ,
            rhrBpm: todayRhr,
            hooperTotal: rec.hooper?.total,
          });

    results.push({
      date: rec.date,
      hrvMs: g.hrvNightMs,
      lnRmssd: todayLn,
      rhr: todayRhr,
      rolling7dLn,
      rolling7dMs: rolling7dLn !== null ? fromLnRmssd(rolling7dLn) : null,
      cv7dPct,
      baseline60dLnMean: baseLnMean,
      baseline60dLnSd: baseLnSd,
      swcLowLn,
      swcHighLn,
      swcLowMs: swcLowLn !== null ? fromLnRmssd(swcLowLn) : null,
      swcHighMs: swcHighLn !== null ? fromLnRmssd(swcHighLn) : null,
      rhrBaseline60dMean: baseRhrMean,
      rhrBaseline60dSd: baseRhrSd,
      hrvZScore: hrvZ,
      rhrZScore: rhrZ,
      quadrant,
      validCount60d: validLn60.length,
      calibrationStage: stage,
      belowSwcConsecutiveDays: belowSwcStreak,
    });
  }

  return results;
}
