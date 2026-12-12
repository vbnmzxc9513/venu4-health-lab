import type { DailyVaultRecord, PhysiologyProfile } from '../types.js';
import { mean } from './hrv.js';

export interface BodyAnalyticsSummary {
  latestWeightKg: number | null;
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
  let latestWaist: number | null = null;
  let creatineActive = false;

  const ewma7Series: Array<number | null> = [];

  for (const rec of sorted) {
    const w = rec.garmin.weightKg ?? null;
    if (w !== null && w > 20) {
      latestWeight = w;
      ewma7 = ewma7 === null ? w : w * alpha7 + ewma7 * (1 - alpha7);
      ewma14 = ewma14 === null ? w : w * alpha14 + ewma14 * (1 - alpha14);
    }
    ewma7Series.push(ewma7);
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

  // True NEAT = totalSteps - workoutSteps
  const neatAll = sorted.map((r) => Math.max(0, r.garmin.steps.neatSteps));
  const last14Neat = neatAll.slice(-14);
  const prior14Neat = neatAll.slice(-28, -14);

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

  const proteinHitDays7d = sorted.slice(-7).filter((r) => r.bodyPulse?.proteinHit === true).length;

  return {
    latestWeightKg: latestWeight !== null ? Math.round(latestWeight * 10) / 10 : null,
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
