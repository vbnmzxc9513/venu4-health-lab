import type { DailyVaultRecord } from '../types.js';
import { isEffectiveValidNight, shiftIsoDate } from '../merge.js';
import { mean, sampleSd } from './hrv.js';

export interface SleepAnalyticsSummary {
  /** Tier-1 high-validity metrics */
  tier1: {
    avgTstMinutes14d: number | null;
    asymmetricSleepDebtMinutes: number;
    midSleepSdMinutes14d: number | null;
    socialJetlagMinutes: number | null;
    avgNightStress14d: number | null;
    avgBbChargeRatePerHr14d: number | null;
    /** Daytime nap summary over last 14 calendar days */
    napDays14d?: number;
    totalNapMinutes14d?: number;
    avgNapMinutesWhenNapped14d?: number | null;
    nadirMode: 'degraded_summary_only';
  };
  /** Tier-2 optical staging reference only (60-72% agreement vs PSG) */
  tier2Reference: {
    avgDeepPct14d: number | null;
    avgRemPct14d: number | null;
    caveat: string;
  };
}

/**
 * Asymmetric Rolling Sleep Debt (Kitamura et al. principle):
 * - Deficit accumulates 1:1 when sleep < target.
 * - Single-night catch-up repayment is capped at +60 min/night.
 * - Historical debt decays exponentially with a 6-day half-life.
 */
export function computeAsymmetricSleepDebt(
  sleepMinutesSeries: Array<number | null>,
  targetMinutes: number
): number {
  const decay = Math.pow(0.5, 1 / 6);
  let debt = 0;

  for (const tst of sleepMinutesSeries) {
    debt *= decay;
    if (tst === null) continue;
    const diff = tst - targetMinutes;
    if (diff < 0) {
      debt += Math.abs(diff);
    } else {
      const repay = Math.min(diff, 60);
      debt = Math.max(0, debt - repay);
    }
  }

  return Math.round(debt);
}

export function computeSleepAnalytics(
  records: DailyVaultRecord[],
  targetMinutes = 450
): SleepAnalyticsSummary {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = sorted[sorted.length - 1]?.date;
  const cutoff14 = latestDate ? shiftIsoDate(latestDate, -13) : '';
  const last14 = latestDate ? sorted.filter((r) => r.date >= cutoff14) : [];

  const tstList: number[] = [];
  const midSleeps: number[] = [];
  const weekdayMidSleeps: number[] = [];
  const weekendMidSleeps: number[] = [];
  const nightStresses: number[] = [];
  const bbRates: number[] = [];
  const deepPcts: number[] = [];
  const remPcts: number[] = [];
  const napList: number[] = [];

  for (const rec of last14) {
    const s = rec.garmin.sleep;
    if (typeof s.napMinutes === 'number' && s.napMinutes > 0) {
      napList.push(s.napMinutes);
    }
    if (isEffectiveValidNight(rec) && s.totalMinutes !== null && s.totalMinutes > 0) {
      tstList.push(s.totalMinutes);
      if (s.midSleepMinFromMidnight !== null) {
        midSleeps.push(s.midSleepMinFromMidnight);
        const dayOfWeek = new Date(rec.date + 'T00:00:00Z').getUTCDay();
        if (dayOfWeek === 0 || dayOfWeek === 6) {
          weekendMidSleeps.push(s.midSleepMinFromMidnight);
        } else {
          weekdayMidSleeps.push(s.midSleepMinFromMidnight);
        }
      }
      if (s.deepMinutes !== null) deepPcts.push((s.deepMinutes / s.totalMinutes) * 100);
      if (s.remMinutes !== null) remPcts.push((s.remMinutes / s.totalMinutes) * 100);
      if (rec.garmin.bodyBattery.charged !== null) {
        bbRates.push(rec.garmin.bodyBattery.charged / (s.totalMinutes / 60));
      }
    }
    if (rec.garmin.stress.nightAvg !== null) {
      nightStresses.push(rec.garmin.stress.nightAvg);
    }
  }

  const debt = computeAsymmetricSleepDebt(
    last14.map((r) => (isEffectiveValidNight(r) ? r.garmin.sleep.totalMinutes : null)),
    targetMinutes
  );

  const socialJetlagMinutes =
    weekdayMidSleeps.length >= 3 && weekendMidSleeps.length >= 1
      ? Math.round(Math.abs(mean(weekendMidSleeps) - mean(weekdayMidSleeps)))
      : null;

  const totalNapMinutes14d = Math.round(napList.reduce((a, b) => a + b, 0));

  return {
    tier1: {
      avgTstMinutes14d: tstList.length ? Math.round(mean(tstList)) : null,
      asymmetricSleepDebtMinutes: debt,
      midSleepSdMinutes14d: midSleeps.length >= 4 ? Math.round(sampleSd(midSleeps)) : null,
      socialJetlagMinutes,
      avgNightStress14d: nightStresses.length ? Math.round(mean(nightStresses) * 10) / 10 : null,
      avgBbChargeRatePerHr14d: bbRates.length ? Math.round(mean(bbRates) * 10) / 10 : null,
      napDays14d: napList.length,
      totalNapMinutes14d,
      avgNapMinutesWhenNapped14d: napList.length > 0 ? Math.round(mean(napList)) : null,
      nadirMode: 'degraded_summary_only',
    },
    tier2Reference: {
      avgDeepPct14d: deepPcts.length ? Math.round(mean(deepPcts) * 10) / 10 : null,
      avgRemPct14d: remPcts.length ? Math.round(mean(remPcts) * 10) / 10 : null,
      caveat: '腕式光學睡眠分期與多導睡眠圖（PSG）一致性約 60–72%，僅供 14 日趨勢參考，不作單日警示或 N-of-1 主指標。',
    },
  };
}
