import type { DailyVaultRecord } from '../types.js';
import { mean, toLnRmssd } from './hrv.js';

export interface TagLagImpact {
  tag: string;
  sampleSize: number;
  confidenceTier: 'locked_lt5' | 'low_5_14' | 'reliable_ge15';
  /** Median T+1 ln(rMSSD) residual change expressed as % relative to rolling 28d baseline */
  medianHrvDeltaPct: number | null;
  iqrHrvDeltaPct: number | null;
  medianRhrDeltaBpm: number | null;
  medianNightStressDelta: number | null;
  /** Confounding co-occurrence warnings when another tag overlaps > 50% */
  coOccurrenceWarnings: Array<{ otherTag: string; overlapPct: number }>;
  disclaimer: string;
}

function addDays(isoDate: string, delta: number): string {
  const dt = new Date(isoDate + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function quantile(sortedVals: number[], q: number): number {
  if (sortedVals.length === 0) return 0;
  const pos = (sortedVals.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sortedVals[base + 1];
  return next !== undefined ? sortedVals[base]! + rest * (next - sortedVals[base]!) : sortedVals[base]!;
}

/**
 * T+1 Observed Lag Association Matrix:
 * - Joins BehaviorEvent.behaviorDate (T) with next-morning DailyVaultRecord (T+1).
 * - Uses within-period residual relative to local 28-day rolling baseline (prevents seasonal drift).
 * - Enforces N < 5 locked, 5..14 low-confidence, >= 15 reliable (Median + IQR).
 * - Detects > 50% tag co-occurrence to warn against single-cause attribution.
 */
export function computeLagAttribution(records: DailyVaultRecord[]): TagLagImpact[] {
  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map<string, DailyVaultRecord>();
  const indexByDate = new Map<string, number>();
  sorted.forEach((r, idx) => {
    byDate.set(r.date, r);
    indexByDate.set(r.date, idx);
  });

  // Collect all behaviors keyed by behaviorDate (explicit T-1 / T attribution!)
  const tagsByBehaviorDate = new Map<string, Set<string>>();
  for (const rec of sorted) {
    for (const b of rec.behaviors) {
      let set = tagsByBehaviorDate.get(b.behaviorDate);
      if (!set) {
        set = new Set();
        tagsByBehaviorDate.set(b.behaviorDate, set);
      }
      set.add(b.tag);
    }
  }

  // Group behaviorDates per tag
  const datesByTag = new Map<string, string[]>();
  for (const [bDate, tagSet] of tagsByBehaviorDate.entries()) {
    for (const tag of tagSet) {
      const arr = datesByTag.get(tag) ?? [];
      arr.push(bDate);
      datesByTag.set(tag, arr);
    }
  }

  const impacts: TagLagImpact[] = [];

  for (const [tag, bDates] of datesByTag.entries()) {
    const hrvDeltasPct: number[] = [];
    const rhrDeltas: number[] = [];
    const stressDeltas: number[] = [];
    const coCounts = new Map<string, number>();

    for (const bDate of bDates) {
      const coTags = tagsByBehaviorDate.get(bDate);
      if (coTags) {
        for (const other of coTags) {
          if (other !== tag) coCounts.set(other, (coCounts.get(other) ?? 0) + 1);
        }
      }

      const nextMorningDate = addDays(bDate, 1);
      const nextRec = byDate.get(nextMorningDate);
      const idx = indexByDate.get(nextMorningDate);
      if (!nextRec || idx === undefined) continue;
      if (!nextRec.garmin.dataQuality.validNight || nextRec.garmin.dataQuality.baselineExcluded) continue;

      // Local rolling 28-day baseline strictly BEFORE nextRec
      const start = Math.max(0, idx - 28);
      const baseLn: number[] = [];
      const baseRhr: number[] = [];
      const baseStress: number[] = [];
      for (let j = start; j < idx; j++) {
        const prev = sorted[j]!;
        if (!prev.garmin.dataQuality.validNight || prev.garmin.dataQuality.baselineExcluded) continue;
        if (prev.garmin.hrvNightMs && prev.garmin.hrvNightMs > 0) baseLn.push(toLnRmssd(prev.garmin.hrvNightMs));
        if (prev.garmin.restingHr) baseRhr.push(prev.garmin.restingHr);
        if (prev.garmin.stress.nightAvg !== null) baseStress.push(prev.garmin.stress.nightAvg);
      }

      if (nextRec.garmin.hrvNightMs && nextRec.garmin.hrvNightMs > 0 && baseLn.length >= 7) {
        const deltaLn = toLnRmssd(nextRec.garmin.hrvNightMs) - mean(baseLn);
        hrvDeltasPct.push((Math.exp(deltaLn) - 1) * 100);
      }
      if (nextRec.garmin.restingHr && baseRhr.length >= 7) {
        rhrDeltas.push(nextRec.garmin.restingHr - mean(baseRhr));
      }
      if (nextRec.garmin.stress.nightAvg !== null && baseStress.length >= 7) {
        stressDeltas.push(nextRec.garmin.stress.nightAvg - mean(baseStress));
      }
    }

    const n = hrvDeltasPct.length;
    const confidenceTier: TagLagImpact['confidenceTier'] =
      n < 5 ? 'locked_lt5' : n < 15 ? 'low_5_14' : 'reliable_ge15';

    const coOccurrenceWarnings: Array<{ otherTag: string; overlapPct: number }> = [];
    for (const [otherTag, count] of coCounts.entries()) {
      const pct = Math.round((count / bDates.length) * 100);
      if (pct > 50 && count >= 3) {
        coOccurrenceWarnings.push({ otherTag, overlapPct: pct });
      }
    }

    if (confidenceTier === 'locked_lt5') {
      impacts.push({
        tag,
        sampleSize: n,
        confidenceTier,
        medianHrvDeltaPct: null,
        iqrHrvDeltaPct: null,
        medianRhrDeltaBpm: null,
        medianNightStressDelta: null,
        coOccurrenceWarnings,
        disclaimer: `目前僅累積 ${n}/5 次有效配對樣本，達 5 次後解鎖初步觀察、達 15 次解鎖高信度統計。`,
      });
      continue;
    }

    const sHrv = [...hrvDeltasPct].sort((a, b) => a - b);
    const sRhr = [...rhrDeltas].sort((a, b) => a - b);
    const sStress = [...stressDeltas].sort((a, b) => a - b);

    const medHrv = Math.round(quantile(sHrv, 0.5) * 10) / 10;
    const iqrHrv = Math.round((quantile(sHrv, 0.75) - quantile(sHrv, 0.25)) * 10) / 10;

    impacts.push({
      tag,
      sampleSize: n,
      confidenceTier,
      medianHrvDeltaPct: medHrv,
      iqrHrvDeltaPct: iqrHrv,
      medianRhrDeltaBpm: sRhr.length ? Math.round(quantile(sRhr, 0.5) * 10) / 10 : null,
      medianNightStressDelta: sStress.length ? Math.round(quantile(sStress, 0.5) * 10) / 10 : null,
      coOccurrenceWarnings,
      disclaimer:
        confidenceTier === 'low_5_14'
          ? `低樣本初步觀察（n=${n}，滿 15 次始具高信度）；僅反映觀察關聯，非單一因果。`
          : `相對 28 天滾動基線殘差之中位數（n=${n}，IQR ±${(iqrHrv / 2).toFixed(1)}%）；屬觀察關聯，建議以 N-of-1 實驗驗證因果。`,
    });
  }

  return impacts.sort((a, b) => b.sampleSize - a.sampleSize);
}
