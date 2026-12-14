import type {
  ClinicalRedFlag,
  DailyVaultRecord,
  HealthEvent,
  HrvDayAnalysis,
  PhysiologyProfile,
  ReadinessAssessment,
  ReadinessLight,
} from '../types.js';
import { getTodayInTimezone, isEffectiveValidNight } from '../merge.js';
import type { BodyAnalyticsSummary } from './body.js';
import type { SrpeLoadDay } from './load.js';
import type { SleepAnalyticsSummary } from './sleep.js';

export const NON_MEDICAL_DISCLAIMER =
  '本系統依據穿戴裝置生理訊號與運動科學模型提供健康與訓練參考，非屬醫療診斷或治療建議；如出現持續不適、胸悶、心悸或發燒等症狀，請儘速尋求專業醫師評估。';

/**
 * Deterministic 5 Clinical Red Flags (Veto Rules).
 */
export function evaluateClinicalRedFlags(params: {
  records: DailyVaultRecord[];
  hrvSeries: HrvDayAnalysis[];
  body: BodyAnalyticsSummary;
  healthEvents: HealthEvent[];
}): ClinicalRedFlag[] {
  const { records, hrvSeries, body, healthEvents } = params;
  const flags: ClinicalRedFlag[] = [];
  if (records.length === 0 || hrvSeries.length === 0) return flags;

  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestRec = sorted[sorted.length - 1]!;
  const latestHrv = hrvSeries[hrvSeries.length - 1]!;
  const prevHrv = hrvSeries.length >= 2 ? hrvSeries[hrvSeries.length - 2]! : null;

  // 1. Infection / Inflammation Prodrome Veto
  const rhrElevatedToday =
    latestHrv.rhr !== null &&
    latestHrv.rhrBaseline60dMean !== null &&
    (latestHrv.rhr - latestHrv.rhrBaseline60dMean >= 5 || (latestHrv.rhrZScore ?? 0) >= 2.0);
  const rhrElevatedPrev =
    prevHrv !== null &&
    prevHrv.rhr !== null &&
    prevHrv.rhrBaseline60dMean !== null &&
    (prevHrv.rhr - prevHrv.rhrBaseline60dMean >= 5 || (prevHrv.rhrZScore ?? 0) >= 2.0);
  const hrvSuppressed = (latestHrv.hrvZScore ?? 0) <= -1.5;
  const activeIllnessEvent = healthEvents.some(
    (e) => e.eventType === 'illness' && latestRec.date >= e.startDate && latestRec.date <= e.endDate
  );

  if ((rhrElevatedToday && rhrElevatedPrev && hrvSuppressed) || activeIllnessEvent) {
    flags.push({
      code: 'infection_fever',
      severity: 'veto',
      title: '感染／發炎預警紅旗（Veto）',
      detail: activeIllnessEvent
        ? '目前處於標記之生病事件期間，已鎖定禁止高強度訓練並保護 60 天基線。'
        : `靜息心率連續 ≥2 天高於基線 ≥+5 bpm 且夜間 ln(rMSSD) Z-score ≤ -1.5。`,
      guidance: '請立即暫停中高強度訓練，套用「頸部以上法則」優先補水休養；若伴隨發燒或全身痠痛請就醫。',
    });
  }

  // 2. Cardiovascular Red Flag
  if (
    latestHrv.rhr !== null &&
    (latestHrv.rhr >= 95 ||
      (latestHrv.rhrBaseline60dMean !== null && latestHrv.rhr - latestHrv.rhrBaseline60dMean >= 10))
  ) {
    flags.push({
      code: 'cardiovascular',
      severity: 'veto',
      title: '心血管靜息心率異常紅旗（Veto）',
      detail: `靜息心率異常偏高（${latestHrv.rhr} bpm），明顯偏離個人常態。`,
      guidance: '請停止劇烈運動，若伴隨心悸、胸悶或頭暈請儘速至心臟科評估；請勿依賴 AI 判讀心電圖。',
    });
  }

  // 3. Sleep Apnea SpO2 Clue (repeated nocturnal SpO2 < 90%)
  const lowSpo2Nights = sorted
    .slice(-14)
    .filter((r) => r.garmin.spo2NightAvg !== null && r.garmin.spo2NightAvg !== undefined && r.garmin.spo2NightAvg < 90).length;
  if (lowSpo2Nights >= 3) {
    flags.push({
      code: 'sleep_apnea_spo2',
      severity: 'warning',
      title: '夜間血氧偏低線索（建議專業評估）',
      detail: `近 14 天有 ${lowSpo2Nights} 晚平均 SpO₂ 低於 90%。`,
      guidance: '若合併長期白天嗜睡或打鼾，建議至睡眠中心接受多導睡眠圖（PSG）檢查。',
    });
  }

  // 4. 14-day Psychological Burnout Red Flag
  const last14Hoopers = sorted.slice(-14).filter((r) => r.hooper !== undefined);
  const highStressDays = last14Hoopers.filter((r) => (r.hooper!.stress >= 6 || r.hooper!.fatigue >= 6)).length;
  if (last14Hoopers.length >= 14 && highStressDays >= 14) {
    flags.push({
      code: 'mental_burnout',
      severity: 'warning',
      title: '長期心理／身心耗竭警訊（連續 14 天高壓）',
      detail: '連續 14 天主觀壓力或疲勞達 6/7 以上。',
      guidance: '建議主動減載工作與訓練目標，並考慮尋求心理諮商師或身心科專業支持。',
    });
  }

  // 5. RED-S (Relative Energy Deficiency in Sport)
  if (
    body.consecutiveFastDropWeeks >= 3 &&
    latestHrv.rolling7dLn !== null &&
    latestHrv.swcLowLn !== null &&
    latestHrv.rolling7dLn < latestHrv.swcLowLn
  ) {
    flags.push({
      code: 'reds_energy',
      severity: 'veto',
      title: '相對能量不足（RED-S）風險紅旗（Veto）',
      detail: `體重連續 ${body.consecutiveFastDropWeeks} 週降幅超過 -1.5%/週，且 7 日 HRV 跌破個人 SWC 下緣。`,
      guidance: '請停止加大熱量赤字與高強度訓練，優先補充碳水與蛋白質並評估減量週。',
    });
  }

  return flags;
}

/**
 * Daily Readiness Assessment:
 * - Clinical Red Flag Veto runs FIRST.
 * - Uses 3 non-collinear dimensions (Autonomic 7d ln(rMSSD)+RHR, Sleep Tier-1, Hooper).
 * - No single-day HRV red light; Nocebo-safe neutral messaging on 1-2 day divergence.
 */
export function computeDailyReadiness(params: {
  records: DailyVaultRecord[];
  hrvSeries: HrvDayAnalysis[];
  srpeTrack: SrpeLoadDay[];
  sleep: SleepAnalyticsSummary;
  body: BodyAnalyticsSummary;
  profile: PhysiologyProfile;
  healthEvents: HealthEvent[];
}): ReadinessAssessment {
  const { records, hrvSeries, srpeTrack, sleep, body, healthEvents, profile } = params;
  if (records.length === 0 || hrvSeries.length === 0) {
    return {
      date: getTodayInTimezone(profile.timezone),
      light: 'calibrating',
      quadrant: 'missing_data',
      calibrationStage: 'day_1_6',
      prescription: '資料庫目前為空，請先執行 Garmin 同步或透過 Android Health Connect 匯入首筆生理紀錄。',
      signals: [
        {
          tone: 'info',
          title: '等待首次同步',
          detail: '系統已連線且未混入示範假資料；建議先在「月曆與設定」執行歷史分段同步以建立 60 天個人基線。',
        },
      ],
      redFlags: [],
      divergence: {
        status: 'no_hooper',
        consecutiveDays: 0,
        message: '尚未有生理與主觀紀錄。',
      },
      disclaimer: NON_MEDICAL_DISCLAIMER,
    };
  }

  const sorted = [...records].sort((a, b) => a.date.localeCompare(b.date));
  const latestRec = sorted[sorted.length - 1]!;
  const latestHrv = hrvSeries[hrvSeries.length - 1]!;
  const latestLoad = srpeTrack[srpeTrack.length - 1]!;

  const redFlags = evaluateClinicalRedFlags({ records: sorted, hrvSeries, body, healthEvents });
  const hasVeto = redFlags.some((f) => f.severity === 'veto');

  // Objective-Subjective Divergence (Nocebo-safe: only alert after >= 3 consecutive days)
  let consecutiveHidden = 0;
  for (let i = sorted.length - 1; i >= Math.max(0, sorted.length - 5); i--) {
    const r = sorted[i]!;
    const h = hrvSeries[i]!;
    const subjectiveLow = r.hooper !== undefined && r.hooper.stress <= 2 && r.hooper.fatigue <= 2;
    const objectiveLow = h.swcLowLn !== null && h.lnRmssd !== null && h.lnRmssd < h.swcLowLn;
    if (subjectiveLow && objectiveLow) consecutiveHidden += 1;
    else break;
  }

  let divergence: ReadinessAssessment['divergence'] = {
    status: 'no_hooper',
    consecutiveDays: 0,
    message: '尚未完成今日 20 秒 Hooper 主觀微評估。',
  };
  if (latestRec.hooper) {
    const hooper = latestRec.hooper;
    const objLow = latestHrv.swcLowLn !== null && latestHrv.lnRmssd !== null && latestHrv.lnRmssd < latestHrv.swcLowLn;
    if (consecutiveHidden >= 3) {
      divergence = {
        status: 'persistent_hidden_strain',
        consecutiveDays: consecutiveHidden,
        message: `連續 ${consecutiveHidden} 天主觀覺得輕鬆但客觀 HRV 低於 SWC，請留意是否咖啡因掩蓋疲勞或處於潛伏期。`,
      };
    } else if (consecutiveHidden >= 1) {
      divergence = {
        status: 'mild_neutral',
        consecutiveDays: consecutiveHidden,
        message: '今日體感清爽，昨夜單日恢復微幅波動屬常見現象，照常活動並觀察明日 7 日均線即可。',
      };
    } else if (!objLow && hooper.stress >= 5) {
      divergence = {
        status: 'cognitive_overload',
        consecutiveDays: 1,
        message: '客觀生理尚穩但主觀心理負荷偏高（≥5/7），屬認知／情緒負荷主導，建議安排放鬆與工作切分。',
      };
    } else {
      divergence = {
        status: 'aligned',
        consecutiveDays: 0,
        message: `主客觀一致（Hooper ${hooper.total}/28）。`,
      };
    }
  }

  const signals: ReadinessAssessment['signals'] = [];
  if (hasVeto) {
    for (const f of redFlags) {
      signals.push({ tone: 'error', title: f.title, detail: f.detail });
    }
  }

  // Missing watch wear night
  if (!isEffectiveValidNight(latestRec) || latestHrv.lnRmssd === null) {
    signals.push({
      tone: 'info',
      title: '昨夜未戴錶或尚未同步',
      detail: '已自動排除於 60 天基線計算（不當 0 計算），今日依 ACWR 與主觀狀態評估。',
    });
    return {
      date: latestRec.date,
      light: hasVeto ? 'red' : 'partial_missing',
      quadrant: 'missing_data',
      calibrationStage: latestHrv.calibrationStage,
      prescription: hasVeto
        ? redFlags[0]!.guidance
        : '昨夜無睡眠／HRV 紀錄，建議依身體體感與既有週課表溫和執行，並確認 Garmin Connect 同步狀態。',
      signals,
      redFlags,
      divergence,
      disclaimer: NON_MEDICAL_DISCLAIMER,
    };
  }

  // Cold-start protection (< 28 days)
  if (latestHrv.calibrationStage === 'day_1_6' || latestHrv.calibrationStage === 'day_7_27') {
    signals.push({
      tone: 'info',
      title: `個人基線校準中（有效夜數 n=${latestHrv.validCount60d}/60）`,
      detail: '前 28 天基線收斂期不觸發紅燈警示，持續配戴與每日打卡即可自動建立個人 SWC 帶。',
    });
    return {
      date: latestRec.date,
      light: hasVeto ? 'red' : 'calibrating',
      quadrant: latestHrv.quadrant,
      calibrationStage: latestHrv.calibrationStage,
      prescription: hasVeto
        ? redFlags[0]!.guidance
        : '目前處於個人基線校準期，可照常規課表推進，同時透過 20 秒 Hooper 記錄建立個人參考基準。',
      signals,
      redFlags,
      divergence,
      disclaimer: NON_MEDICAL_DISCLAIMER,
    };
  }

  // Determine Traffic Light from 7d trend + consecutive SWC breach + Sleep + Hooper (NO single-day red light!)
  const rollingBelowSwc =
    latestHrv.rolling7dLn !== null &&
    latestHrv.swcLowLn !== null &&
    latestHrv.rolling7dLn < latestHrv.swcLowLn;
  const twoDaySwcBreach = latestHrv.belowSwcConsecutiveDays >= 2;
  const highHooper = latestRec.hooper !== undefined && latestRec.hooper.total >= 18;
  const highSleepDebt = sleep.tier1.asymmetricSleepDebtMinutes >= 180;

  let light: ReadinessLight = 'green';
  let prescription = '生理恢復與負荷均在個人最佳帶，今日適合按表推進主課表（含目標高強度或漸進超負荷重訓）。';

  if (hasVeto) {
    light = 'red';
    prescription = redFlags.find((f) => f.severity === 'veto')!.guidance;
  } else if (
    latestHrv.quadrant === 'q3a_parasympathetic_nfor' ||
    (rollingBelowSwc && (highHooper || highSleepDebt))
  ) {
    light = 'red';
    prescription = '7 日自律神經均值跌破個人 SWC 下緣且伴隨疲勞／睡眠債，建議今日改為主動恢復（輕鬆散步 20–30 分鐘、伸展、提早入睡）。';
  } else if (rollingBelowSwc || twoDaySwcBreach || highHooper || latestHrv.quadrant === 'q2_sympathetic_load') {
    light = 'yellow';
    prescription = '偵測輕至中度恢復負荷，建議保留運動習慣但降階 20–30%：改為 Zone 1–2 有氧 35–45 分鐘，或重訓保留 2–3 RIR 避免力竭。';
  }

  if (rollingBelowSwc) {
    signals.push({
      tone: 'warning',
      title: '7 日 ln(rMSSD) 均線低於 SWC 下緣',
      detail: `7d 均 ${latestHrv.rolling7dMs?.toFixed(0)} ms（個人 60d SWC 下緣 ${latestHrv.swcLowMs?.toFixed(0)} ms）。`,
    });
  } else if (latestHrv.swcLowLn !== null && latestHrv.lnRmssd < latestHrv.swcLowLn) {
    signals.push({
      tone: 'info',
      title: '單日 HRV 偏低但 7 日趨勢仍穩',
      detail: `昨夜 ${latestHrv.hrvMs} ms，但 7d 均 ${latestHrv.rolling7dMs?.toFixed(0)} ms 仍落於 SWC 帶內，無需過度擔憂。`,
    });
  }

  if (latestHrv.cv7dPct !== null && latestHrv.cv7dPct > 8.0) {
    signals.push({
      tone: 'warning',
      title: `7 日 ln(rMSSD) CV% 偏高（${latestHrv.cv7dPct.toFixed(1)}%）`,
      detail: '對數變異係數超過 8% 常態上緣，代表自律神經波動偏大，建議留意作息規律與壓力來源。',
    });
  }

  if (latestLoad.uncoupledAcwr !== null) {
    if (latestLoad.uncoupledAcwr > 1.5) {
      signals.push({
        tone: 'warning',
        title: `全身負荷 Uncoupled ACWR 偏高（${latestLoad.uncoupledAcwr.toFixed(2)}）`,
        detail: '近期 sRPE 訓練量增速超過 1.5 警戒線，本週建議適度收斂總量。',
      });
    } else if (latestLoad.uncoupledAcwr >= 0.8 && latestLoad.uncoupledAcwr <= 1.3) {
      signals.push({
        tone: 'success',
        title: `雙軌負荷處於甜蜜帶（ACWR ${latestLoad.uncoupledAcwr.toFixed(2)}）`,
        detail: `本週全身負荷 ${latestLoad.weeklyTotalAu} AU，負荷推進節奏穩健。`,
      });
    }
  }

  return {
    date: latestRec.date,
    light,
    quadrant: latestHrv.quadrant,
    calibrationStage: latestHrv.calibrationStage,
    prescription,
    signals,
    redFlags,
    divergence,
    disclaimer: NON_MEDICAL_DISCLAIMER,
  };
}
