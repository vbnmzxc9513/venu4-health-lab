import type {
  AiConsultReview,
  DailyVaultRecord,
  ExpertProtocolId,
  HrvDayAnalysis,
  Nof1Experiment,
  ReadinessAssessment,
} from './types.js';
import type { TagLagImpact } from './math/attribution.js';
import type { BodyAnalyticsSummary } from './math/body.js';
import { isEffectiveBaselineExcluded, isEffectiveValidNight, shiftIsoDate } from './merge.js';
import { mean } from './math/hrv.js';
import type {
  AerobicPmcDay,
  AerobicZoneSummary,
  SportBreakdownSummary,
  SrpeLoadDay,
} from './math/load.js';
import { classifyWorkoutSport, formatPaceMinSec } from './math/load.js';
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
  /** Optional multi-day longitudinal context for deep trend & behavioral contrast in manual mode */
  records?: DailyVaultRecord[];
  hrvSeries?: HrvDayAnalysis[];
  srpeTrack?: SrpeLoadDay[];
  pmcTrack?: AerobicPmcDay[];
  attribution?: TagLagImpact[];
}

const PROTOCOL_TITLES: Record<ExpertProtocolId, string> = {
  daily: '每日身體趨勢洞察與動態狀態判讀',
  stress: '自律神經、身心壓力與主客觀落差診斷',
  pmc: '雙軌訓練負荷（PMC / sRPE-TL）與全運動專項覆盤',
  experiment: 'N-of-1 單個案行為實驗設計與驗收',
  longitudinal: '跨期深度趨勢、多運動切換與生理適應研究',
};

const DAILY_ANALYSIS_INSTRUCTIONS = [
  '請以敏銳、有同理心且直指核心的個人運動生理教練口吻（約 350–650 字，說人話、有證據、不制式），依以下四個結構回應：',
  '',
  '【一、現在身體站在哪裡？正在往哪裡走？】',
  '- 先用一句白話定調目前狀態與趨勢方向（例：「底層復原力正從高負荷反彈」或「體感還撐得住，但自律神經已連 4 天緩步下滑」）。',
  '- 結合近 7 天 vs 近 30 天／60 天基線說明「正在變好什麼、正在變差什麼」：涵蓋 ln(rMSSD) 7d 走勢與 SWC 區間位置、RHR 漂移方向（bpm / Z-score）、7d CV% 穩定度、睡眠債與入睡中點偏移、日間回充／午睡狀況，以及 Body Battery 醒來電量與充放電淨差。',
  '',
  '【二、你可能沒察覺的 2–3 個隱藏洞察與盲點】',
  '- 主動掃描跨日趨勢與行為差異，挑出當下數據中「最非顯而易見、但最值得提醒」的 2–3 個現象（若整體高度穩定則誠實說明，絕不硬湊）：',
  '  (1) 漸進式漂移：尚未亮紅燈但已連續數日微幅惡化（如 RHR 緩升 +1.5~3 bpm、HRV 仍在 SWC 內卻連日走低、CV% 擴大）。',
  '  (2) 主客觀背離：Hooper 主觀體感（睡／壓／疲／痠）vs 客觀 HRV／夜間壓力是否脫鉤（「覺得沒事但生理隱性耗損」或「心理過載但身體復原正常」）。',
  '  (3) 好日子 vs 壞日子的行為與作息差異：結合 T+1 行為關聯（嚴守 N 門檻與共線警告）與近 14–30 天高／低恢復日對照，揪出影響你最大的生活變因（如社交時差、晚間活動、特定飲食／飲酒／咖啡因標籤、15:30 後過晚補眠）。',
  '  (4) Body Battery 回充缺口與夜間壓力殘留：充電速率（pts/hr）偏低或日間耗電連日大於夜間回充。',
  '  (5) 跨運動累積疲勞與組織重疊：綜覽所有實際記錄的運動（含滑雪、重訓、羽球、跑步、登山、HIIT、活動度等），揪出跨項目的下肢離心重疊、無氧耗損或缺乏主動恢復。',
  '  (6) 代謝與能量代償：真實 NEAT 步數無聲下滑、體重 EWMA 過快波動或高消耗日恢復不足。',
  '',
  '【三、今天與近 2–3 天的聰明微調】',
  '- 訓練建議：依據目前趨勢與近期實際從事的運動項目，給出具體可執行的區間／RIR／時長／替代方案（狀態好時鼓勵精準推進，疲勞累積時明確降階或換成活動度／Zone 2）。',
  '- 恢復行動：針對上述抓到的盲點，提出 1–2 個「最高槓桿」的個人化行為調整（說明為什麼這個動作直接對症今天的數據）。',
  '- 若有進行中的 N-of-1 實驗或前次約束，簡述今天如何銜接執行並確認先前建議是否奏效。',
  '',
  '【四、明後天只要盯住的 1–2 個轉折訊號】',
  '- 給使用者極簡雷達（例如具體的 RHR、HRV 7d 均、入睡時間或 BB 充電率觀察值），讓使用者知道看到什麼數字代表身體真正回穩或需要踩煞車。',
].join('\n');

function formatClockMinutes(minFromMidnight: number | null | undefined): string {
  if (minFromMidnight === null || minFromMidnight === undefined) return '—';
  const normalized = ((Math.round(minFromMidnight) % 1440) + 1440) % 1440;
  const hh = Math.floor(normalized / 60);
  const mm = normalized % 60;
  return `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')}`;
}

function formatSigned(val: number, suffix = '', digits = 1): string {
  const fixed = digits === 0 ? `${Math.round(val)}` : val.toFixed(digits);
  return `${val > 0 ? '+' : ''}${fixed}${suffix}`;
}

function buildManualTrendContextLines(input: PromptBuildInput): string[] {
  const { records, hrvSeries, srpeTrack, attribution } = input;
  if (!records || records.length < 3 || !hrvSeries || hrvSeries.length < 3) return [];

  const sortedRecs = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = sortedRecs[sortedRecs.length - 1]!.date;
  const cutoff30 = shiftIsoDate(latestDate, -29);
  const cutoff7 = shiftIsoDate(latestDate, -6);

  const recs30 = sortedRecs.filter((r) => r.date >= cutoff30);
  const hrvByDate = new Map(hrvSeries.map((h) => [h.date, h]));
  const srpeByDate = new Map((srpeTrack ?? []).map((s) => [s.date, s]));

  const recs7 = recs30.filter((r) => r.date >= cutoff7);
  const recsPrior23 = recs30.filter((r) => r.date < cutoff7);

  const lines: string[] = [];

  // 1. 7d vs prior 23d trajectory
  const validHrv7 = recs7
    .filter((r) => isEffectiveValidNight(r) && !isEffectiveBaselineExcluded(r))
    .map((r) => r.garmin.hrvNightMs)
    .filter((v): v is number => v !== null && v > 0);
  const validHrvPrior = recsPrior23
    .filter((r) => isEffectiveValidNight(r) && !isEffectiveBaselineExcluded(r))
    .map((r) => r.garmin.hrvNightMs)
    .filter((v): v is number => v !== null && v > 0);
  const validRhr7 = recs7
    .filter((r) => isEffectiveValidNight(r))
    .map((r) => r.garmin.restingHr)
    .filter((v): v is number => v !== null && v > 0);
  const validRhrPrior = recsPrior23
    .filter((r) => isEffectiveValidNight(r))
    .map((r) => r.garmin.restingHr)
    .filter((v): v is number => v !== null && v > 0);
  const validTst7 = recs7
    .filter((r) => isEffectiveValidNight(r))
    .map((r) => r.garmin.sleep.totalMinutes)
    .filter((v): v is number => v !== null && v > 0);
  const validTstPrior = recsPrior23
    .filter((r) => isEffectiveValidNight(r))
    .map((r) => r.garmin.sleep.totalMinutes)
    .filter((v): v is number => v !== null && v > 0);
  const nightStress7 = recs7
    .map((r) => r.garmin.stress.nightAvg)
    .filter((v): v is number => v !== null && v >= 0);
  const nightStressPrior = recsPrior23
    .map((r) => r.garmin.stress.nightAvg)
    .filter((v): v is number => v !== null && v >= 0);
  const bbWake7 = recs7
    .map((r) => r.garmin.bodyBattery.wake)
    .filter((v): v is number => v !== null);
  const bbChg7 = recs7
    .map((r) => r.garmin.bodyBattery.charged)
    .filter((v): v is number => v !== null);
  const bbDrn7 = recs7
    .map((r) => r.garmin.bodyBattery.drained)
    .filter((v): v is number => v !== null);

  lines.push('');
  lines.push('=== 近 7 天 vs 前 23 天趨勢變化（30d 軌跡）===');
  if (validHrv7.length > 0) {
    const m7 = mean(validHrv7);
    const diffStr =
      validHrvPrior.length >= 3
        ? `（對比前 23d 均 ${mean(validHrvPrior).toFixed(1)} ms，${formatSigned(((m7 - mean(validHrvPrior)) / mean(validHrvPrior)) * 100, '%')}）`
        : '';
    lines.push(`- HRV 7d 均：${m7.toFixed(1)} ms${diffStr}`);
  }
  if (validRhr7.length > 0) {
    const m7 = mean(validRhr7);
    const diffStr =
      validRhrPrior.length >= 3
        ? `（對比前 23d 均 ${mean(validRhrPrior).toFixed(1)} bpm，${formatSigned(m7 - mean(validRhrPrior), ' bpm')}）`
        : '';
    lines.push(`- RHR 7d 均：${m7.toFixed(1)} bpm${diffStr}`);
  }
  if (validTst7.length > 0) {
    const m7 = mean(validTst7);
    const diffStr =
      validTstPrior.length >= 3
        ? `（對比前 23d 均 ${(mean(validTstPrior) / 60).toFixed(2)}h，${formatSigned(m7 - mean(validTstPrior), '分', 0)}）`
        : '';
    lines.push(`- 睡眠 7d 均：${(m7 / 60).toFixed(2)}h${diffStr}`);
  }
  if (nightStress7.length > 0) {
    const m7 = mean(nightStress7);
    const diffStr =
      nightStressPrior.length >= 3
        ? `（前 23d 均 ${mean(nightStressPrior).toFixed(1)}，${formatSigned(m7 - mean(nightStressPrior))}）`
        : '';
    lines.push(`- 夜間壓力 7d 均：${m7.toFixed(1)}${diffStr}`);
  }
  if (bbWake7.length > 0 || (bbChg7.length > 0 && bbDrn7.length > 0)) {
    const wakeStr = bbWake7.length > 0 ? `醒來均 ${Math.round(mean(bbWake7))}%` : '';
    const netStr =
      bbChg7.length > 0 && bbDrn7.length > 0
        ? `日均充 +${Math.round(mean(bbChg7))} / 耗 -${Math.round(mean(bbDrn7))}（淨 ${formatSigned(mean(bbChg7) - mean(bbDrn7), '', 0)}）`
        : '';
    lines.push(`- Body Battery 7d：${[wakeStr, netStr].filter(Boolean).join(' | ')}`);
  }

  // 2. Last 7 days chronological timeline
  lines.push('');
  lines.push('=== 近 7 日逐日脈絡（供偵測連續漂移與累積疲勞）===');
  for (const r of recs7) {
    const g = r.garmin;
    const hrvStr = g.hrvNightMs ? `${g.hrvNightMs}ms` : '未戴';
    const rhrStr = g.restingHr ? `${g.restingHr}` : '—';
    const sleepStr = g.sleep.totalMinutes
      ? `${(g.sleep.totalMinutes / 60).toFixed(1)}h(中點${formatClockMinutes(g.sleep.midSleepMinFromMidnight)})`
      : '—';
    const recharge = g.sleep.daytimeRestRecharge;
    const napPart =
      g.sleep.napMinutes && g.sleep.napMinutes > 0
        ? `午睡${g.sleep.napMinutes}m`
        : recharge && recharge.totalMinutes > 0
          ? `日間回充~${recharge.totalMinutes}m(+${recharge.bbGain}BB${recharge.lateNapWarning ? '/偏晚' : ''})`
          : '';
    const bbStr =
      g.bodyBattery.wake !== null
        ? `BB醒${g.bodyBattery.wake}(+${g.bodyBattery.charged ?? '—'}/-${g.bodyBattery.drained ?? '—'})`
        : '';
    const nsStr = g.stress.nightAvg !== null ? `夜壓${Math.round(g.stress.nightAvg)}` : '';
    const hooperStr = r.hooper
      ? `Hooper ${r.hooper.total}(睡${r.hooper.sleep}壓${r.hooper.stress}疲${r.hooper.fatigue}痠${r.hooper.doms})`
      : '';
    const workoutStr = g.workouts
      .filter((w) => w.durationMinutes >= 3)
      .map((w) => `${classifyWorkoutSport(w).label}${w.durationMinutes}m`)
      .join('+');
    const dailyAu = srpeByDate.get(r.date)?.dailyAu ?? 0;
    const tagsStr = r.behaviors.map((b) => `#${b.tag}`).join(' ');
    const parts = [
      `HRV ${hrvStr}/RHR ${rhrStr}`,
      `睡 ${sleepStr}`,
      napPart,
      bbStr,
      nsStr,
      hooperStr,
      workoutStr ? `${workoutStr}${dailyAu > 0 ? `(${Math.round(dailyAu)}AU)` : ''}` : '',
      tagsStr,
    ].filter(Boolean);
    lines.push(`- ${r.date.slice(5)} | ${parts.join(' | ')}`);
  }

  // 3. Top-5 vs Bottom-5 recovery day contrast (strictly valid nights, requires >= 10 valid nights)
  const validRecs30 = recs30
    .map((r) => ({ rec: r, hrv: hrvByDate.get(r.date) }))
    .filter(
      (x): x is { rec: DailyVaultRecord; hrv: HrvDayAnalysis } =>
        Boolean(x.hrv) &&
        isEffectiveValidNight(x.rec) &&
        !isEffectiveBaselineExcluded(x.rec) &&
        x.rec.garmin.hrvNightMs !== null &&
        x.rec.garmin.hrvNightMs > 0
    );

  if (validRecs30.length >= 10) {
    const scored = [...validRecs30].sort((a, b) => {
      const sa = a.hrv.hrvZScore ?? a.hrv.lnRmssd ?? 0;
      const sb = b.hrv.hrvZScore ?? b.hrv.lnRmssd ?? 0;
      return sb - sa;
    });
    const top5 = scored.slice(0, 5);
    const bot5 = scored.slice(-5);
    const recByDate = new Map(sortedRecs.map((r) => [r.date, r]));

    const summarizeGroup = (group: typeof top5) => {
      const avgHrv = Math.round(mean(group.map((x) => x.rec.garmin.hrvNightMs!)));
      const rhrs = group
        .map((x) => x.rec.garmin.restingHr)
        .filter((v): v is number => v !== null);
      const tsts = group
        .map((x) => x.rec.garmin.sleep.totalMinutes)
        .filter((v): v is number => v !== null && v > 0);
      const mids = group
        .map((x) => x.rec.garmin.sleep.midSleepMinFromMidnight)
        .filter((v): v is number => v !== null);
      const prevAus: number[] = [];
      const tagCounts = new Map<string, number>();
      for (const x of group) {
        const prevDate = shiftIsoDate(x.rec.date, -1);
        prevAus.push(srpeByDate.get(prevDate)?.dailyAu ?? 0);
        // Behaviors on rec with behaviorDate = T-1 OR on prevRec
        const seenTags = new Set<string>();
        for (const b of x.rec.behaviors) seenTags.add(b.tag);
        for (const b of recByDate.get(prevDate)?.behaviors ?? []) seenTags.add(b.tag);
        for (const t of seenTags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }
      const topTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([t, c]) => `#${t}(${c}/5)`)
        .join(' ');
      return `HRV ${avgHrv}ms / RHR ${rhrs.length ? Math.round(mean(rhrs)) : '—'} / 睡 ${tsts.length ? (mean(tsts) / 60).toFixed(1) : '—'}h(中點${formatClockMinutes(mids.length ? mean(mids) : null)}) / 前日負荷均 ${Math.round(mean(prevAus))}AU${topTags ? ` / 標籤：${topTags}` : ''}`;
    };

    lines.push('');
    lines.push('=== 近 30 天最佳 5 日 vs 最差 5 日恢復對照（隱藏盲點線索）===');
    lines.push(`- 最佳 5 日：${summarizeGroup(top5)}`);
    lines.push(`- 最差 5 日：${summarizeGroup(bot5)}`);
  }

  // 4. T+1 behavioral lag attribution (N >= 5)
  if (attribution && attribution.length > 0) {
    const validImpacts = attribution.filter((a) => a.sampleSize >= 5);
    lines.push('');
    lines.push('=== T+1 行為關聯矩陣（嚴守 N 門檻與共線提醒）===');
    if (validImpacts.length === 0) {
      const maxN = Math.max(...attribution.map((a) => a.sampleSize), 0);
      lines.push(`- 尚無達 N≥5 之行為標籤（目前最高累積 n=${maxN}），暫不作單一標籤歸因。`);
    } else {
      for (const imp of validImpacts.slice(0, 6)) {
        const tierLabel = imp.confidenceTier === 'reliable_ge15' ? '高信度' : '低信度初步觀察';
        const coStr =
          imp.coOccurrenceWarnings.length > 0
            ? ` [⚠ 共線：${imp.coOccurrenceWarnings.map((w) => `${w.otherTag} ${Math.round(w.overlapPct)}%`).join('、')}]`
            : '';
        lines.push(
          `- #${imp.tag}（n=${imp.sampleSize}，${tierLabel}）：隔日 HRV 中位數 ${imp.medianHrvDeltaPct !== null ? formatSigned(imp.medianHrvDeltaPct, '%') : '—'} | RHR ${imp.medianRhrDeltaBpm !== null ? formatSigned(imp.medianRhrDeltaBpm, ' bpm') : '—'}${coStr}`
        );
      }
    }
  }

  return lines;
}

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
    '[科學嚴謹度與洞察紀律]',
    '1. 必須先核對樣本數 N 與基線校準階段（day_1_6 / day_7_27 / day_28_59 / calibrated_60d）；禁止依賴單夜腕式光學 Deep/REM% 下定論。',
    '2. T+1 行為矩陣僅代表觀察關聯：N < 5 禁止推論、N = 5–14 須明確標註低信度初步觀察、N ≥ 15 始可作高信度參考，且須留意共線干擾（如飲酒伴隨晚睡）。',
    '3. 嚴格區分「軌道 A：全身 sRPE-TL（AU，含所有實際運動如跑步／滑雪／重訓／羽球／HIIT）」與「軌道 B：純耐力有氧 hrTSS（PMC，排除重訓、滑雪與間歇羽球）」，不可混算。',
    '4. 跨模型一致性：除非偵測臨床紅旗或連續 7 天趨勢逆轉，否則不得推翻前一位 AI 顧問已建立的進行中實驗或本週約束。',
    '5. 反制式紀律：禁止機械式照唸儀表板數字或輸出萬用罐頭建議（如「多喝水早點睡」）。每個判斷須依「趨勢證據 → 生理意義 → 具體對策」說人話；若某維度穩定請直說穩定，絕不硬湊問題。',
    `6. 醫療邊界：${NON_MEDICAL_DISCLAIMER}`,
  ].join('\n');

  if (mode === 'mcp') {
    const stepByProtocol: Record<ExpertProtocolId, string> = {
      daily: [
        '依序呼叫以下工具建立完整多日趨勢與行為視角（禁止只看單日快照）：',
        '  - get_today_briefing()：讀取今日狀態、紅旗、Body Battery、日間回充／午睡、Hooper、當日標籤與進行中約束。',
        '  - get_trends(days=30)：讀取近 30 天生理軌跡、逐日 dailySeries、雙軌負荷、睡眠債與體態 NEAT（對照近 7d vs 前 23d 趨勢變化與好壞恢復日差異）。',
        '  - 若發現明顯波動、行為標籤關聯或近期單項／跨運動切換，加呼 get_lag_correlations() 與 get_sport_trends(days=30) 挖出隱藏盲點。',
        '',
        DAILY_ANALYSIS_INSTRUCTIONS,
      ].join('\n'),
      stress:
        '呼叫 get_today_briefing()、get_trends(days=30) 與 get_lag_correlations()，交叉比對客觀 ln(rMSSD)、7d CV%、夜間壓力、Body Battery 夜間充電率（pts/hr）與充放電淨差，以及主觀 Hooper 四維度（睡／壓／疲／痠），明確區分「生理組織耗損 vs 認知情緒過載 vs 晝夜節律漂移」，並給出對症的副交感干預策略與 3 天追蹤指標。',
      pmc:
        '呼叫 get_trends(days=30) 與 get_sport_trends(days=30)，分別判讀「軌道 A：全身 sRPE-TL Uncoupled ACWR & Monotony（涵蓋所有運動）」、「軌道 B：有氧 hrTSS PMC & 三區間分佈」與「全運動原始細項拆解（依實際出現的戶外跑／跑步機／單板滑雪／重訓／羽球／活動度等各自評估核心 KPI 與跨項目離心重疊）」，結合體重 EWMA、腰圍與真實 NEAT 評估下週週期調整。',
      experiment:
        '呼叫 get_trends(days=30)、get_lag_correlations() 與 list_consult_logs(limit=5)，先從近期數據盲點與行為對照中盤點最高槓桿候選變因，再依 N-of-1 規範（單一變因、預註冊 Tier-1 主指標 ln_rmssd / resting_hr / sleep_tst / mid_sleep_sd / night_stress、14 天、依從率 ≥ 80% 驗收）設計或結案實驗。',
      longitudinal:
        '呼叫 get_trends(days=180)、get_sport_trends(days=180) 與 list_consult_logs(limit=10)，評估相同負荷下的長期 RHR/HRV 與有氧效率 (EF) 適應、跨季多運動切換（如雪季／球類／路跑轉換）的生理代價、睡眠規律性演變與生病／低谷週期規律。',
    };

    const lines = [
      `你是一位具備運動生理學（CSCS）與預防健康管理背景的個人健康與訓練顧問。請執行「${title}」。`,
      '',
      guardrails,
      '',
      '[執行步驟 — 透過 Venu 4 Health Lab Remote MCP]',
      '1. 先呼叫 sync_garmin_now() 確認 Garmin 數據已更新。',
      `2. ${stepByProtocol[protocol]}`,
    ];
    let nextStep = 3;
    if (includePreviousConstraints && protocol !== 'experiment' && protocol !== 'longitudinal') {
      lines.push(
        `${nextStep}. 若需比對先前建議是否奏效或確認進行中的約束與實驗，請參考 get_today_briefing() 內附的 activeConstraints 或呼叫 list_consult_logs(limit=3)。`
      );
      nextStep += 1;
    }
    if (requestMcpWriteBack) {
      lines.push(
        `${nextStep}. 分析完成後，呼叫 save_ai_review() 將本次核心趨勢結論、具體行動項目與 active_constraints 寫回 Google Drive 共享記憶。`
      );
    }
    return lines.join('\n');
  }

  // Manual copy-paste mode (de-identified snapshot + longitudinal trends & behavioral contrast)
  const hooper = latestRecord.hooper;
  const tagText =
    latestRecord.behaviors.map((b) => `#${b.tag}${b.dose ? `(${b.dose})` : ''}`).join(' ') || '無';
  const latestRecharge = latestRecord.garmin.sleep.daytimeRestRecharge;
  const napSummaryStr =
    latestRecord.garmin.sleep.napMinutes && latestRecord.garmin.sleep.napMinutes > 0
      ? `手錶午睡 ${latestRecord.garmin.sleep.napMinutes}m`
      : latestRecharge && latestRecharge.totalMinutes > 0
        ? `日間推論回充 ~${latestRecharge.totalMinutes}m (BB +${latestRecharge.bbGain}${latestRecharge.lateNapWarning ? '，⚠ 偏晚或過長' : ''})`
        : '無';

  const lines = [
    `你是一位具備運動生理學（CSCS）與預防健康管理背景的個人健康與訓練顧問。請依據下方去識別化數據執行「${title}」：`,
    '',
    guardrails,
    '',
    `=== ${latestRecord.date} 晨間專業數據快照（校準階段：${latestHrv.calibrationStage}，有效基線 n=${latestHrv.validCount60d}）===`,
    `- 今日燈號：${readiness.light.toUpperCase()} | 四象限：${latestHrv.quadrant}`,
    `- 自律神經 (ln rMSSD)：昨夜 ${latestHrv.hrvMs ?? '未戴'} ms (ln=${latestHrv.lnRmssd?.toFixed(2) ?? '—'}) | 7d 均 ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'} ms (SWC ${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'} ms) | 7d CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}%`,
    `- 靜息心率 RHR：${latestHrv.rhr ?? '—'} bpm（60d 基線 ${latestHrv.rhrBaseline60dMean?.toFixed(1) ?? '—'} bpm，Z=${latestHrv.rhrZScore?.toFixed(2) ?? '—'}）`,
    `- 睡眠 (Tier-1)：14d 均 TST ${sleep.tier1.avgTstMinutes14d ?? '—'}m | 非對稱睡眠債 ${sleep.tier1.asymmetricSleepDebtMinutes}m | Mid-sleep SD ±${sleep.tier1.midSleepSdMinutes14d ?? '—'}m | 社交時差 ${sleep.tier1.socialJetlagMinutes ?? '—'}m | 日間小睡／回充：${napSummaryStr}`,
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
      (c) => !['running', 'badminton', 'strength_training'].includes(c.key) && c.sessions > 0
    );
    for (const c of extraSports) {
      const distStr = c.totalDistanceKm > 0 ? ` / ${c.totalDistanceKm} km` : '';
      const dropStr = c.totalElevationLossM > 0 ? ` / 滑降 ${c.totalElevationLossM}m` : '';
      lines.push(
        `- ${c.label}：累計 ${c.sessions} 次 / ${c.totalMinutes} 分鐘${distStr}${dropStr} | 均/峰心率 ${c.avgHr ?? '—'}/${c.peakHr ?? '—'} bpm | 總負荷 ${c.srpeTotalAu} AU`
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

  // Multi-day trends, 7-day chronological log, Top-5 vs Bottom-5 recovery contrast & T+1 lag matrix
  lines.push(...buildManualTrendContextLines(input));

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
      ? DAILY_ANALYSIS_INSTRUCTIONS
      : `請依據「${title}」以敏銳教練視角輸出結構化趨勢洞察、隱藏盲點與具體可執行行動（避免制式照唸數字）。`
  );

  return lines.join('\n');
}
