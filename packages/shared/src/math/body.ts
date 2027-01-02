import type { DailyVaultRecord, PhysiologyProfile } from '../types.js';
import { isEffectiveValidNight, shiftIsoDate } from '../merge.js';
import { mean } from './hrv.js';

export interface BodyAnalyticsSummary {
  latestWeightKg: number | null;
  latestWeightDate: string | null;
  latestBodyFatPct: number | null;
  latestBodyFatDate: string | null;
  latestBmi: number | null;
  latestMuscleMassKg: number | null;
  latestBodyWaterPct: number | null;
  latestVisceralFat: number | null;
  ewma7dKg: number | null;
  ewma14dKg: number | null;
  weeklyChangePct: number | null;
  consecutiveFastDropWeeks: number;
  latestWaistCm: number | null;
  avgNeatSteps14d: number | null;
  priorNeatSteps14d: number | null;
  neatDropPct: number | null;
  neatCompensationAlert: boolean;
  proteinHitDays7d: number;
  creatineActive: boolean;
}

export function computeBodyAnalytics(
  records: DailyVaultRecord[],
  profile: PhysiologyProfile
): BodyAnalyticsSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const alpha7 = 2 / (7 + 1);
  const alpha14 = 2 / (14 + 1);

  let ewma7: number | null = null;
  let ewma14: number | null = null;
  let latestWeight: number | null = null;
  let latestWeightDate: string | null = null;
  let latestBodyFat: number | null = null;
  let latestBodyFatDate: string | null = null;
  let latestBmi: number | null = null;
  let latestMuscleMassKg: number | null = null;
  let latestBodyWaterPct: number | null = null;
  let latestVisceralFat: number | null = null;
  let latestWaist: number | null = null;
  let creatineActive = false;

  const ewma7Series: Array<number | null> = [];

  for (const rec of sorted) {
    const w = rec.garmin.weightKg ?? null;
    if (w !== null && w > 20) {
      latestWeight = w;
      latestWeightDate = rec.date;
      ewma7 = ewma7 === null ? w : w * alpha7 + ewma7 * (1 - alpha7);
      ewma14 = ewma14 === null ? w : w * alpha14 + ewma14 * (1 - alpha14);
    }
    ewma7Series.push(ewma7);

    const bf = rec.bodyPulse?.bodyFatPct ?? rec.garmin.bodyFatPct ?? null;
    if (bf !== null && bf > 2 && bf < 70) {
      latestBodyFat = Math.round(bf * 10) / 10;
      latestBodyFatDate = rec.date;
    }
    const bc = rec.garmin.bodyComposition;
    if (bc?.bmi != null && bc.bmi > 5) latestBmi = Math.round(bc.bmi * 10) / 10;
    if (bc?.muscleMassKg != null && bc.muscleMassKg > 5) {
      latestMuscleMassKg = Math.round(bc.muscleMassKg * 10) / 10;
    }
    if (bc?.bodyWaterPct != null && bc.bodyWaterPct > 10) {
      latestBodyWaterPct = Math.round(bc.bodyWaterPct * 10) / 10;
    }
    if (bc?.visceralFat != null && bc.visceralFat > 0) {
      latestVisceralFat = Math.round(bc.visceralFat * 10) / 10;
    }

    if (rec.bodyPulse?.waistCm !== undefined) latestWaist = rec.bodyPulse.waistCm;
    if (rec.bodyPulse?.creatineActive !== undefined) creatineActive = rec.bodyPulse.creatineActive;
  }

  // Weekly change % from EWMA7 7 days ago
  const n = ewma7Series.length;
  const cur = n > 0 ? ewma7Series[n - 1]! : null;
  const prev7 = n >= 8 ? ewma7Series[n - 8]! : null;
  const weeklyChangePct =
    cur !== null && prev7 !== null && prev7 > 0 ? ((cur - prev7) / prev7) * 100 : null;

  // Check consecutive weeks with > 1.5% weight drop (for RED-S red flag)
  let fastDropWeeks = 0;
  for (let w = 0; w < 4; w++) {
    const idxNow = n - 1 - w * 7;
    const idxBefore = idxNow - 7;
    if (idxBefore < 0) break;
    const vNow = ewma7Series[idxNow];
    const vBefore = ewma7Series[idxBefore];
    if (vNow && vBefore && ((vNow - vBefore) / vBefore) * 100 < -1.5) {
      fastDropWeeks += 1;
    } else {
      break;
    }
  }

  // True NEAT = totalSteps - workoutSteps (calendar-date 14d windows, excluding activity-only historical shells)
  const latestDate = sorted[sorted.length - 1]?.date ?? '';
  const cutoff14 = latestDate ? shiftIsoDate(latestDate, -13) : '';
  const cutoff28 = latestDate ? shiftIsoDate(latestDate, -27) : '';
  const cutoff7 = latestDate ? shiftIsoDate(latestDate, -6) : '';

  const isActivityOnlyShell = (r: DailyVaultRecord) =>
    !isEffectiveValidNight(r) &&
    r.garmin.steps.neatSteps === 0 &&
    r.garmin.steps.total === r.garmin.steps.workoutSteps;

  const last14Neat = latestDate
    ? sorted
        .filter((r) => r.date >= cutoff14 && !isActivityOnlyShell(r))
        .map((r) => Math.max(0, r.garmin.steps.neatSteps))
    : [];
  const prior14Neat = latestDate
    ? sorted
        .filter((r) => r.date >= cutoff28 && r.date < cutoff14 && !isActivityOnlyShell(r))
        .map((r) => Math.max(0, r.garmin.steps.neatSteps))
    : [];

  const avgNeat14 = last14Neat.length ? Math.round(mean(last14Neat)) : null;
  const priorNeat14 = prior14Neat.length >= 7 ? Math.round(mean(prior14Neat)) : null;
  const neatDropPct =
    avgNeat14 !== null && priorNeat14 !== null && priorNeat14 > 0
      ? Math.round(((avgNeat14 - priorNeat14) / priorNeat14) * 1000) / 10
      : null;

  const neatCompensationAlert =
    neatDropPct !== null &&
    neatDropPct <= -20 &&
    (avgNeat14 === null || avgNeat14 < profile.dailyNeatStepGoal);

  const proteinHitDays7d = latestDate
    ? sorted.filter((r) => r.date >= cutoff7 && r.bodyPulse?.proteinHit === true).length
    : 0;

  return {
    latestWeightKg: latestWeight !== null ? Math.round(latestWeight * 10) / 10 : null,
    latestWeightDate,
    latestBodyFatPct: latestBodyFat,
    latestBodyFatDate,
    latestBmi,
    latestMuscleMassKg,
    latestBodyWaterPct,
    latestVisceralFat,
    ewma7dKg: ewma7 !== null ? Math.round(ewma7 * 10) / 10 : null,
    ewma14dKg: ewma14 !== null ? Math.round(ewma14 * 10) / 10 : null,
    weeklyChangePct: weeklyChangePct !== null ? Math.round(weeklyChangePct * 100) / 100 : null,
    consecutiveFastDropWeeks: fastDropWeeks,
    latestWaistCm: latestWaist,
    avgNeatSteps14d: avgNeat14,
    priorNeatSteps14d: priorNeat14,
    neatDropPct,
    neatCompensationAlert,
    proteinHitDays7d,
    creatineActive,
  };
}
