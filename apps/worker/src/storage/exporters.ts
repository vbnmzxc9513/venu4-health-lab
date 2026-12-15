import {
  type AiConsultReview,
  type DailyVaultRecord,
  computeAerobicPmcTrack,
  computeAerobicZoneDistribution,
  computeBodyAnalytics,
  computeDailyReadiness,
  computeHrvSeries,
  computeLagAttribution,
  computeSleepAnalytics,
  computeSportBreakdown,
  computeSrpeLoadTrack,
  formatPaceMinSec,
  isEffectiveBaselineExcluded,
} from '@venu4/shared';
import type { VaultState } from './types.js';

/**
 * Pure helper to generate LLM-friendly monthly archive Markdown (saved to GarminHealthVault/llm_library/monthly_YYYY-MM.md).
 */
export function renderMonthlyMarkdown(records: DailyVaultRecord[], yearMonth: string): string {
  const monthRecs = records
    .filter((r) => r.date.startsWith(yearMonth))
    .sort((a, b) => a.date.localeCompare(b.date));

  const validHrv = monthRecs
    .map((r) => r.garmin.hrvNightMs)
    .filter((v): v is number => v !== null && v > 0);
  const validRhr = monthRecs
    .map((r) => r.garmin.restingHr)
    .filter((v): v is number => v !== null && v > 0);
  const validSleep = monthRecs
    .map((r) => r.garmin.sleep.totalMinutes)
    .filter((v): v is number => v !== null && v > 0);
  const neatValues = monthRecs.map((r) => r.garmin.steps.neatSteps);

  const avg = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

  const avgHrv = avg(validHrv);
  const avgRhr = avg(validRhr);
  const avgSleepMin = avg(validSleep);
  const avgNeat = avg(neatValues);

  let totalWorkouts = 0;
  let totalSrpeAu = 0;
  let excludedNights = 0;
  for (const r of monthRecs) {
    totalWorkouts += r.garmin.workouts.length;
    totalSrpeAu += r.workoutContexts.reduce((s, w) => s + w.srpe * w.durationMinutes, 0);
    if (isEffectiveBaselineExcluded(r)) excludedNights += 1;
  }

  const rows = monthRecs.map((r) => {
    const sleepH =
      r.garmin.sleep.totalMinutes !== null ? `${(r.garmin.sleep.totalMinutes / 60).toFixed(1)}h` : '—';
    const tags = r.behaviors.map((b) => `${b.tag}(${b.behaviorDate})`).join(', ');
    const noteParts = [tags, r.hooper?.note].filter(Boolean).join(' · ') || '—';
    const flag = isEffectiveBaselineExcluded(r) ? ' [排除]' : '';
    return `| ${r.date}${flag} | ${r.garmin.hrvNightMs ?? '—'} | ${r.garmin.restingHr ?? '—'} | ${sleepH} | ${r.garmin.stress.avg ?? '—'} | ${r.garmin.steps.neatSteps} | ${r.hooper?.total ?? '—'} | ${noteParts} |`;
  });

  return [
    `# Venu 4 Health Lab — 月度歷史歸檔 (${yearMonth})`,
    '',
    `- **涵蓋天數**：${monthRecs.length} 天（基線排除 ${excludedNights} 天）`,
    `- **月均 HRV (rMSSD)**：${avgHrv !== null ? `${avgHrv.toFixed(1)} ms` : '—'} | **月均靜息心率 (RHR)**：${avgRhr !== null ? `${avgRhr.toFixed(1)} bpm` : '—'}`,
    `- **月均總睡眠 (TST)**：${avgSleepMin !== null ? `${(avgSleepMin / 60).toFixed(2)} h` : '—'} | **月均真實 NEAT**：${avgNeat !== null ? `${Math.round(avgNeat)} 步/日` : '—'}`,
    `- **訓練統計**：${totalWorkouts} 次運動，累計主觀負荷 ${Math.round(totalSrpeAu)} AU`,
    '',
    '## 逐日紀錄明細',
    '| 日期 | HRV (ms) | RHR | 睡眠 | 壓力 | 真實 NEAT | Hooper | 行為與備註 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |',
    ...rows,
  ].join('\n');
}

export function renderLatestBriefingMarkdown(state: VaultState): string {
  if (state.records.length === 0) {
    return '# Venu 4 Health Lab — 最新晨間簡報\n\n目前尚無歷史生理紀錄，等待首次 Garmin 或 Health Connect 同步。';
  }
  const hrvSeries = computeHrvSeries(state.records);
  const srpe = computeSrpeLoadTrack(state.records);
  const pmc = computeAerobicPmcTrack(state.records, state.profile);
  const sleep = computeSleepAnalytics(state.records, state.profile.sleepTargetMinutes);
  const body = computeBodyAnalytics(state.records, state.profile);
  const sportBreakdown = computeSportBreakdown(state.records, state.profile, 28);
  const readiness = computeDailyReadiness({
    records: state.records,
    hrvSeries,
    srpeTrack: srpe,
    sleep,
    body,
    profile: state.profile,
    healthEvents: state.healthEvents,
  });
  const latestHrv = hrvSeries[hrvSeries.length - 1]!;
  const latestRec = state.records[state.records.length - 1]!;
  const latestSrpe = srpe[srpe.length - 1]!;
  const latestPmc = pmc[pmc.length - 1]!;

  const recentRows = state.records.slice(-14).map((r) => {
    const flag = isEffectiveBaselineExcluded(r) ? ' [排除]' : '';
    return `| ${r.date}${flag} | ${r.garmin.hrvNightMs ?? '—'} | ${r.garmin.restingHr ?? '—'} | ${r.garmin.sleep.totalMinutes ?? '—'}m | ${r.garmin.steps.neatSteps} | ${r.hooper?.total ?? '—'} |`;
  });

  const triSportLine = `- **三項專項 (28d)**：跑步 ${sportBreakdown.running.sessions} 次/${sportBreakdown.running.totalDistanceKm}km (均配速 ${formatPaceMinSec(sportBreakdown.running.avgPaceSecPerKm)} / EF ${sportBreakdown.running.efficiencyFactor ?? '—'})；羽球 ${sportBreakdown.badminton.sessions} 次 (Z4-5 ${sportBreakdown.badminton.highIntensityZ45Minutes}m / 無氧TE ${sportBreakdown.badminton.avgAnaerobicTe ?? '—'})；重訓 ${sportBreakdown.strength.sessions} 次 (週均 ${sportBreakdown.strength.weeklySets} 組 / RIR ${sportBreakdown.strength.avgRir ?? '—'} / 72h 肌群：${sportBreakdown.strength.recentMuscleGroups72h.join('、') || '無'})`;

  return [
    `# Venu 4 Health Lab — 最新晨間簡報 (${latestRec.date})`,
    '',
    `- **今日燈號**：${readiness.light.toUpperCase()}（四象限：${readiness.quadrant}）`,
    `- **處方建議**：${readiness.prescription}`,
    `- **60d SWC (ln rMSSD)**：${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'} ms | 7d 均 ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'} ms | 7d CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}%`,
    `- **雙軌負荷**：軌道 A (sRPE-TL) 週 ${latestSrpe.weeklyTotalAu} AU / Uncoupled ACWR ${latestSrpe.uncoupledAcwr?.toFixed(2) ?? '校準中'}；軌道 B (有氧 hrTSS) CTL ${latestPmc.ctl42d} / ATL ${latestPmc.atl7d} / TSB ${latestPmc.tsb}`,
    triSportLine,
    ...(sportBreakdown.lowerBodyOverlapWarning ? [`- **下肢負荷提醒**：${sportBreakdown.lowerBodyOverlapWarning}`] : []),
    ...(sportBreakdown.dailyEnergy && sportBreakdown.dailyEnergy.avgTotalKcal7d !== null
      ? [
          `- **每日熱量與 WHO 週強度**：7d 日均總消耗 ${sportBreakdown.dailyEnergy.avgTotalKcal7d} kcal（活動 ${sportBreakdown.dailyEnergy.avgActiveKcal7d ?? '—'} / 基礎代謝 ${sportBreakdown.dailyEnergy.avgBmrKcal7d ?? '—'}）| 本週中高強度 ${sportBreakdown.dailyEnergy.weeklyIntensityMinutes} / ${sportBreakdown.dailyEnergy.weeklyIntensityGoal} 分`,
        ]
      : []),
    `- **體態與真實 NEAT**：EWMA ${body.ewma7dKg ?? '—'} kg (${body.weeklyChangePct ?? '—'}%/wk) | 真實 NEAT ${body.avgNeatSteps14d ?? '—'} 步/日`,
    '',
    '## 近 14 日摘要表',
    '| 日期 | HRV (ms) | RHR | 睡眠 (m) | 真實 NEAT | Hooper |',
    '| :--- | ---: | ---: | ---: | ---: | ---: |',
    ...recentRows,
  ].join('\n');
}

export function renderReviewsMarkdown(reviews: AiConsultReview[]): string {
  return [
    '# AI 跨模型共享顧問紀錄',
    '',
    ...reviews.map(
      (r) =>
        `## ${r.date} · ${r.title} (${r.sourceAgent})\n\n${r.summary}\n\n- **行動項目**：${r.actionItems.join('；') || '無'}\n- **進行中約束**：${r.activeConstraints.join('；') || '無'}\n`
    ),
  ].join('\n');
}

export function renderAllTimeDailyCsv(records: DailyVaultRecord[]): string {
  const header = 'date,hrv_ms,rhr_bpm,sleep_min,neat_steps,weight_kg,hooper_total,excluded,sources';
  const rows = records.map(
    (r) =>
      `${r.date},${r.garmin.hrvNightMs ?? ''},${r.garmin.restingHr ?? ''},${r.garmin.sleep.totalMinutes ?? ''},${r.garmin.steps.neatSteps},${r.garmin.weightKg ?? ''},${r.hooper?.total ?? ''},${isEffectiveBaselineExcluded(r) ? '1' : '0'},"${(r.sources ?? ['garmin']).join(';')}"`
  );
  return [header, ...rows].join('\n');
}

export function computeFullAnalyticsBundle(state: VaultState) {
  const hrvSeries = computeHrvSeries(state.records);
  const srpeTrack = computeSrpeLoadTrack(state.records);
  const pmcTrack = computeAerobicPmcTrack(state.records, state.profile);
  const zones = computeAerobicZoneDistribution(state.records, 28);
  const sportBreakdown = computeSportBreakdown(state.records, state.profile, 28);
  const sleep = computeSleepAnalytics(state.records, state.profile.sleepTargetMinutes);
  const body = computeBodyAnalytics(state.records, state.profile);
  const attribution = computeLagAttribution(state.records);
  const readiness = computeDailyReadiness({
    records: state.records,
    hrvSeries,
    srpeTrack,
    sleep,
    body,
    profile: state.profile,
    healthEvents: state.healthEvents,
  });

  return {
    schemaVersion: state.schemaVersion,
    storageMode: state.storageMode,
    syncStatus: state.syncStatus,
    profile: state.profile,
    records: state.records,
    hrvSeries,
    srpeTrack,
    pmcTrack,
    zones,
    sportBreakdown,
    sleep,
    body,
    attribution,
    readiness,
    healthEvents: state.healthEvents,
    reviews: state.reviews,
    experiments: state.experiments,
    auditLogs: state.auditLogs,
  };
}
