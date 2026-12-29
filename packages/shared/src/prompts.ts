import type {
  AiConsultReview,
  DailyVaultRecord,
  ExpertProtocolId,
  HrvDayAnalysis,
  Nof1Experiment,
  ReadinessAssessment,
} from './types.js';
import type { BodyAnalyticsSummary } from './math/body.js';
import type {
  AerobicPmcDay,
  AerobicZoneSummary,
  SportBreakdownSummary,
  SrpeLoadDay,
} from './math/load.js';
import { formatPaceMinSec } from './math/load.js';
import type { SleepAnalyticsSummary } from './math/sleep.js';
import { NON_MEDICAL_DISCLAIMER } from './math/readiness.js';

export interface PromptBuildInput {
  protocol: ExpertProtocolId;
  mode: 'mcp' | 'manual';
  includePreviousConstraints: boolean;
  requestMcpWriteBack: boolean;
  latestRecord: DailyVaultRecord;
  latestHrv: HrvDayAnalysis;
  readiness: ReadinessAssessment;
  latestSrpe: SrpeLoadDay;
  latestPmc: AerobicPmcDay;
  zones: AerobicZoneSummary;
  sleep: SleepAnalyticsSummary;
  body: BodyAnalyticsSummary;
  sportBreakdown?: SportBreakdownSummary;
  recentReviews: AiConsultReview[];
  activeExperiments: Nof1Experiment[];
}

const PROTOCOL_TITLES: Record<ExpertProtocolId, string> = {
  daily: '晨間狀態與訓練處方（精簡 ≤150 字）',
  stress: '自律神經與身心壓力深度診斷',
  pmc: '雙軌訓練負荷（PMC / sRPE-TL）與體態進展覆盤',
  experiment: 'N-of-1 單個案行為實驗設計與驗收',
  longitudinal: '跨期深度趨勢與生理適應研究',
};

export function buildExpertPrompt(input: PromptBuildInput): string {
  const {
    protocol,
    mode,
    includePreviousConstraints,
    requestMcpWriteBack,
    latestRecord,
    latestHrv,
    readiness,
    latestSrpe,
    latestPmc,
    zones,
    sleep,
    body,
    sportBreakdown,
    recentReviews,
    activeExperiments,
  } = input;

  const title = PROTOCOL_TITLES[protocol];
  const activeConstraints = recentReviews.flatMap((r) => r.activeConstraints).slice(0, 5);
  const expSummary = activeExperiments
    .filter((e) => e.status === 'active')
    .map((e) => {
      const entries = Object.values(e.adherenceLog);
      const yes = entries.filter((v) => v === 'yes').length;
      const adh = entries.length > 0 ? `${Math.round((yes / entries.length) * 100)}%` : '尚無紀錄';
      return `${e.title}（主指標：${e.primaryMetric}，自 ${e.startDate} 起 ${e.durationDays} 天，依從率 ${adh}）`;
    });

  const guardrails = [
    '[科學嚴謹度與安全護欄]',
    '1. 必須核對樣本數 N 與基線校準階段；禁止依賴單夜腕式光學 Deep/REM% 下定論。',
    '2. T+1 行為矩陣僅代表觀察關聯，N < 15 須明確標註低信度且須留意共線干擾（如飲酒伴隨晚睡）。',
    '3. 嚴格區分「軌道 A：全身 sRPE-TL（AU，含重訓／羽球／跑步）」與「軌道 B：純耐力有氧 hrTSS（PMC，排除重訓與間歇羽球）」，不可混算。',
    '4. 跨模型一致性：除非偵測臨床紅旗或連續 7 天趨勢逆轉，否則不得推翻前一位 AI 顧問已建立的進行中實驗或本週約束。',
    `5. 醫療邊界：${NON_MEDICAL_DISCLAIMER}`,
  ].join('\n');

  if (mode === 'mcp') {
    const stepByProtocol: Record<ExpertProtocolId, string> = {
      daily:
        '呼叫 get_today_briefing()，精簡輸出（≤150 字）：① 今日三階燈號與修正版四象限判讀；② 今日具體訓練處方（依跑步／羽球／重訓給明確心率區間、RIR 或時長，留意近 72h 下肢肌群重疊）；③ 今晚 Top 1 恢復動作。',
      stress:
        '呼叫 get_today_briefing()、get_trends(days=30) 與 get_lag_correlations()，交叉比對客觀 ln(rMSSD)/CV%/夜壓與主觀 Hooper，區分「生理耗損 vs 認知情緒過載」，並提出實證副交感干預策略。',
      pmc:
        '呼叫 get_trends(days=30)，分別判讀「軌道 A：sRPE-TL Uncoupled ACWR & Monotony」、「軌道 B：有氧 hrTSS PMC & 三區間分佈」與「三項專項拆解（跑步配速/EF、羽球 Z4-5/無氧TE、重訓週組數/RIR/72h 肌群）」，結合體重 EWMA、腰圍與真實 NEAT 評估下週週期調整。',
      experiment:
        '呼叫 get_lag_correlations() 與 list_consult_logs(limit=5)，依 N-of-1 規範（單一變因、預註冊 Tier-1 主指標 ln_rmssd / resting_hr / sleep_tst / mid_sleep_sd、依從率 ≥ 80% 驗收）設計或結案 14 天實驗。',
      longitudinal:
        '呼叫 get_trends(days=180) 與 list_consult_logs(limit=10)，評估相同負荷下的長期 RHR/HRV 與跑步有氧效率 (EF) 適應、季節／工作週期規律與生病頻率。',
    };

    const lines = [
      `你是一位具備運動生理學（CSCS）與預防健康管理背景的專業顧問。請執行「${title}」。`,
      '',
      guardrails,
      '',
      '[執行步驟 — 透過 Venu 4 Health Lab Remote MCP]',
      '1. 先呼叫 sync_garmin_now() 確認 Garmin 數據已更新。',
      `2. ${stepByProtocol[protocol]}`,
    ];
    if (includePreviousConstraints) {
      lines.push('3. 呼叫 list_consult_logs(limit=3) 讀取並尊重進行中的跨模型約束與實驗。');
    }
    if (requestMcpWriteBack) {
      lines.push(
        '4. 分析完成後，呼叫 save_ai_review() 將本次重點結論、行動項目與 active_constraints 寫回 Google Drive 共享記憶。'
      );
    }
    return lines.join('\n');
  }

  // Manual copy-paste mode (de-identified snapshot, no GPS/PII)
  const hooper = latestRecord.hooper;
  const tagText = latestRecord.behaviors.map((b) => `#${b.tag}${b.dose ? `(${b.dose})` : ''}`).join(' ') || '無';
  const lines = [
    `你是一位具備運動生理學與預防健康管理背景的專業顧問。請依據下方去識別化數據執行「${title}」：`,
    '',
    guardrails,
    '',
    `=== ${latestRecord.date} 晨間專業數據快照（校準階段：${latestHrv.calibrationStage}，有效基線 n=${latestHrv.validCount60d}）===`,
    `- 今日燈號：${readiness.light.toUpperCase()} | 四象限：${latestHrv.quadrant}`,
    `- 自律神經 (ln rMSSD)：昨夜 ${latestHrv.hrvMs ?? '未戴'} ms (ln=${latestHrv.lnRmssd?.toFixed(2) ?? '—'}) | 7d 均 ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'} ms (SWC ${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'} ms) | 7d CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}%`,
    `- 靜息心率 RHR：${latestHrv.rhr ?? '—'} bpm（60d 基線 ${latestHrv.rhrBaseline60dMean?.toFixed(1) ?? '—'} bpm，Z=${latestHrv.rhrZScore?.toFixed(2) ?? '—'}）`,
    `- 睡眠 (Tier-1)：14d 均 TST ${sleep.tier1.avgTstMinutes14d ?? '—'}m | 非對稱睡眠債 ${sleep.tier1.asymmetricSleepDebtMinutes}m | Mid-sleep SD ±${sleep.tier1.midSleepSdMinutes14d ?? '—'}m | 社交時差 ${sleep.tier1.socialJetlagMinutes ?? '—'}m`,
    `- 軌道 A (全身 sRPE-TL)：週負荷 ${latestSrpe.weeklyTotalAu} AU | Uncoupled ACWR ${latestSrpe.uncoupledAcwr?.toFixed(2) ?? latestSrpe.acwrGuardedReason ?? '—'} | Monotony ${latestSrpe.monotony?.toFixed(2) ?? '—'}`,
    `- 軌道 B (有氧 hrTSS PMC)：CTL ${latestPmc.ctl42d} / ATL ${latestPmc.atl7d} / TSB ${latestPmc.tsb} | 強度分佈 Z1-2 ${zones.zone12Pct}% / Z3 ${zones.zone3Pct}% / Z4-5 ${zones.zone45Pct}%（週有氧 ${zones.weeklyAvgHours}h）`,
    `- 體態與真實 NEAT：體重 7d EWMA ${body.ewma7dKg ?? '—'} kg（週變 ${body.weeklyChangePct ?? '—'}%）| 腰圍 ${body.latestWaistCm ?? '—'} cm | 真實 NEAT ${body.avgNeatSteps14d ?? '—'} 步/日 | 蛋白達標 ${body.proteinHitDays7d}/7 天`,
    `- 主觀 Hooper：${hooper ? `${hooper.total}/28（睡${hooper.sleep} 壓${hooper.stress} 疲${hooper.fatigue} 痠${hooper.doms}）` : '未填寫'} | 主客觀狀態：${readiness.divergence.status}`,
    `- 相關行為標籤（已對齊日期）：${tagText}`,
  ];

  if (sportBreakdown) {
    const { running, badminton, strength } = sportBreakdown;
    const efTrendStr =
      running.efTrendPct !== null
        ? `（${running.efTrendPct >= 0 ? '+' : ''}${running.efTrendPct}%）`
        : '';
    lines.push(
      `- 跑步（近 ${sportBreakdown.windowDays} 天）：${running.sessions} 次 / ${running.totalDistanceKm} km | 均配速 ${formatPaceMinSec(running.avgPaceSecPerKm)} | 均心率 ${running.avgHr ?? '—'} bpm | 有氧效率 EF ${running.efficiencyFactor ?? '—'}${efTrendStr}`
    );
    lines.push(
      `- 羽球（近 ${sportBreakdown.windowDays} 天）：${badminton.sessions} 次 / ${badminton.totalMinutes} 分鐘 | 均/峰值心率 ${badminton.avgHr ?? '—'}/${badminton.peakHr ?? '—'} bpm | Z4-5 高強度 ${badminton.highIntensityZ45Minutes}m | 無氧 TE ${badminton.avgAnaerobicTe ?? '—'} | sRPE ${badminton.srpeTotalAu} AU`
    );
    lines.push(
      `- 重訓（近 ${sportBreakdown.windowDays} 天）：${strength.sessions} 次 | 週均有效組數 ${strength.weeklySets} 組 | 均 RIR ${strength.avgRir ?? '—'} | sRPE ${strength.srpeTotalAu} AU | 近 72h 肌群：${strength.recentMuscleGroups72h.join('、') || '無紀錄'}`
    );
    const extraSports = (sportBreakdown.categories ?? []).filter(
      (c) => !['running', 'badminton', 'strength'].includes(c.key) && c.sessions > 0
    );
    for (const c of extraSports) {
      const distStr = c.totalDistanceKm > 0 ? ` / ${c.totalDistanceKm} km` : '';
      lines.push(
        `- ${c.label}：累計 ${c.sessions} 次 / ${c.totalMinutes} 分鐘${distStr} | 均/峰心率 ${c.avgHr ?? '—'}/${c.peakHr ?? '—'} bpm | 總負荷 ${c.srpeTotalAu} AU`
      );
    }
    if (sportBreakdown.dailyEnergy) {
      const e = sportBreakdown.dailyEnergy;
      lines.push(
        `- 熱量與活動量：7d 日均總消耗 ${e.avgTotalKcal7d ?? '—'} kcal（活動 ${e.avgActiveKcal7d ?? '—'} / 基礎代謝 ${e.avgBmrKcal7d ?? '—'}）| 本週 WHO 中高強度活動 ${e.weeklyIntensityMinutes} / 150 分鐘`
      );
    }
    if (sportBreakdown.lowerBodyOverlapWarning) {
      lines.push(`- ⚠ 下肢負荷重疊提醒：${sportBreakdown.lowerBodyOverlapWarning}`);
    }
  }

  if (readiness.redFlags.length > 0) {
    lines.push(`- ⚠ 系統臨床紅旗：${readiness.redFlags.map((f) => `${f.title}（${f.detail}）`).join('；')}`);
  }
  if (includePreviousConstraints && (activeConstraints.length > 0 || expSummary.length > 0)) {
    lines.push('');
    lines.push('=== 進行中之跨模型約束與 N-of-1 實驗 ===');
    for (const c of activeConstraints) lines.push(`- 約束：${c}`);
    for (const e of expSummary) lines.push(`- 實驗：${e}`);
  }

  lines.push('');
  lines.push(
    protocol === 'daily'
      ? '請精簡輸出（≤150 字）：① 生理判讀 ② 今日具體訓練處方（區間/RIR/時長） ③ 今晚 Top 1 恢復動作。'
      : `請依據「${title}」輸出結構化專業分析與具體可執行行動。`
  );

  return lines.join('\n');
}
