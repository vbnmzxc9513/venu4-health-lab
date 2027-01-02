import type {
  AiConsultReview,
  AuditEntry,
  DailyVaultRecord,
  HealthEvent,
  Nof1Experiment,
  PhysiologyProfile,
} from './types.js';

export const DEFAULT_PROFILE: PhysiologyProfile = {
  hrMax: 188,
  lthr: 169,
  hrRestBaseline: 53,
  zoneMethod: 'lthr',
  sleepTargetMinutes: 450,
  dailyNeatStepGoal: 7000,
  bodyGoalPhase: 'cut',
  customTags: ['加班 / 高壓會議', '晚食 / 宵夜', '14:00 後咖啡因', '飲酒 (1–2杯)', '飲酒 (≥3杯)', '晚間伸展 / 冥想'],
  betaBlockerActive: false,
  menstrualTrackingEnabled: false,
  garminKeyExpiresAt: '2027-10-25',
};

function isoDateDaysAgo(daysAgo: number, anchorIso = '2026-12-12'): string {
  const dt = new Date(anchorIso + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() - daysAgo);
  return dt.toISOString().slice(0, 10);
}

/** Deterministic pseudo-random helper so demo data & tests are 100% reproducible */
function seeded(i: number): number {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function generateDemoDataset(days = 65, anchorIso = '2026-12-12'): {
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
} {
  const records: DailyVaultRecord[] = [];

  for (let offset = days - 1; offset >= 0; offset--) {
    const idx = days - 1 - offset;
    const date = isoDateDaysAgo(offset, anchorIso);
    const prevDate = isoDateDaysAgo(offset + 1, anchorIso);
    const r = seeded(idx + 1);
    const dow = new Date(date + 'T00:00:00Z').getUTCDay();
    const isWeekend = dow === 0 || dow === 6;

    // Simulate one unworn watch night 5 days ago
    const isMissingNight = offset === 5;

    // Simulate realistic tags on T-1 (last night)
    const behaviors: DailyVaultRecord['behaviors'] = [];
    const hadOvertime = !isWeekend && idx % 2 === 0;
    const hadAlcohol = dow === 6 && Math.floor(idx / 7) % 2 === 1;
    const hadLateMeal = hadAlcohol || (hadOvertime && r > 0.65);
    const hadStretch = idx % 5 === 2;
    const hadLateCaffeine = idx === 40 || idx === 48 || idx === 55;

    if (hadLateCaffeine) {
      behaviors.push({
        id: `beh-${date}-caf`,
        behaviorDate: prevDate,
        tag: '14:00 後咖啡因',
        dose: '16:30 美式',
        writtenBy: 'web_ui',
        updatedAt: `${date}T08:05:00+08:00`,
      });
    }

    if (hadOvertime) {
      behaviors.push({
        id: `beh-${date}-ot`,
        behaviorDate: prevDate,
        tag: '加班 / 高壓會議',
        writtenBy: 'web_ui',
        updatedAt: `${date}T08:05:00+08:00`,
      });
    }
    if (hadAlcohol) {
      behaviors.push({
        id: `beh-${date}-alc`,
        behaviorDate: prevDate,
        tag: '飲酒 (≥3杯)',
        dose: '3杯',
        writtenBy: 'muse',
        updatedAt: `${prevDate}T22:30:00+08:00`,
      });
    }
    if (hadLateMeal) {
      behaviors.push({
        id: `beh-${date}-lm`,
        behaviorDate: prevDate,
        tag: '晚食 / 宵夜',
        writtenBy: 'web_ui',
        updatedAt: `${date}T08:05:00+08:00`,
      });
    }
    if (hadStretch) {
      behaviors.push({
        id: `beh-${date}-st`,
        behaviorDate: prevDate,
        tag: '晚間伸展 / 冥想',
        writtenBy: 'web_ui',
        updatedAt: `${date}T08:05:00+08:00`,
      });
    }

    // Physiological response to tags + gentle drift
    let hrv = 53 + (r - 0.5) * 6;
    let rhr = 52.8 + (r - 0.5) * 2.2;
    let nightStress = 18 + r * 6;
    if (hadOvertime) {
      hrv -= 4.2;
      rhr += 1.5;
      nightStress += 6;
    }
    if (hadAlcohol) {
      hrv -= 8.5;
      rhr += 4.0;
      nightStress += 12;
    }
    if (hadStretch) {
      hrv += 3.5;
      rhr -= 1.0;
      nightStress -= 3;
    }
    // Slight recent sympathetic drift on last 2 days
    if (offset <= 1) {
      hrv -= 4.0;
      rhr += 2.0;
    }

    const tst = isMissingNight ? null : Math.round(435 + (r - 0.5) * 55 + (isWeekend ? 25 : 0) - (hadAlcohol ? 45 : 0));
    const midSleep = isMissingNight ? null : Math.round(200 + (isWeekend ? 48 : 0) + (r - 0.5) * 30);

    // Workouts: Mon/Thu aerobic run, Tue/Fri strength, Wed badminton
    const workouts: DailyVaultRecord['garmin']['workouts'] = [];
    const workoutContexts: DailyVaultRecord['workoutContexts'] = [];
    let workoutSteps = 0;

    if (dow === 1 || dow === 4) {
      const dur = dow === 1 ? 45 : 50;
      const dist = dow === 1 ? Math.round(7600 + idx * 8) : Math.round(9200 + idx * 10);
      workoutSteps = dur * 165;
      workouts.push({
        id: `act-${date}-run`,
        date,
        startTimeLocal: `${date} 18:30:00`,
        name: dow === 1 ? 'Zone 2 有氧慢跑' : '節奏有氧跑',
        type: 'running',
        rawActivityType: 'running',
        isAerobicEndurance: true,
        durationMinutes: dur,
        movingDurationMinutes: dur - 1,
        distanceMeters: dist,
        avgPaceSecPerKm: Math.round((dur * 60) / (dist / 1000)),
        avgSpeedKmh: Math.round(((dist / 1000) / (dur / 60)) * 10) / 10,
        elevationGainM: dow === 1 ? 38 : 62,
        avgHr: dow === 1 ? 142 : 155,
        maxHr: dow === 1 ? 156 : 172,
        activeCalories: dur * 10,
        steps: workoutSteps,
        avgCadence: dow === 1 ? 174 : 180,
        cadenceUnit: 'spm',
        avgStrideLengthCm: dow === 1 ? 98 : 106,
        avgPowerW: dow === 1 ? 265 : 312,
        activityTrainingLoad: dow === 1 ? 68 : 112,
        bodyBatteryDelta: dow === 1 ? -11 : -16,
        aerobicTe: dow === 1 ? 3.2 : 3.9,
        anaerobicTe: dow === 1 ? 0.4 : 1.6,
        hrZoneSeconds: dow === 1 ? [300, 1800, 480, 120, 0] : [240, 1320, 1020, 420, 0],
      });
      workoutContexts.push({
        activityId: `act-${date}-run`,
        date,
        durationMinutes: dur,
        srpe: dow === 1 ? 4 : 6,
        modality: 'aerobic',
        writtenBy: 'web_ui',
        updatedAt: `${date}T19:30:00+08:00`,
      });
    } else if (dow === 2 || dow === 5) {
      const dur = 52;
      workoutSteps = 900;
      workouts.push({
        id: `act-${date}-str`,
        date,
        startTimeLocal: `${date} 19:15:00`,
        name: dow === 2 ? '上肢漸進肌力' : '下肢漸進肌力',
        type: 'strength',
        rawActivityType: 'strength_training',
        isAerobicEndurance: false,
        durationMinutes: dur,
        avgHr: 122,
        maxHr: 156,
        activeCalories: 310,
        steps: workoutSteps,
        activityTrainingLoad: 42,
        bodyBatteryDelta: -9,
        totalSets: dow === 2 ? 18 : 16,
        totalReps: dow === 2 ? 168 : 132,
        volumeLoadKg: dow === 2 ? 5200 : 6800,
        exerciseSetsSummary:
          dow === 2
            ? [
                { category: 'BENCH_PRESS', sets: 5, reps: 40, maxWeightKg: 70, volumeKg: 2400 },
                { category: 'ROW', sets: 5, reps: 50, maxWeightKg: 60, volumeKg: 1800 },
              ]
            : [
                { category: 'SQUAT', sets: 5, reps: 35, maxWeightKg: 95, volumeKg: 2900 },
                { category: 'DEADLIFT', sets: 4, reps: 24, maxWeightKg: 110, volumeKg: 2200 },
              ],
        hrZoneSeconds: [1200, 1320, 480, 120, 0],
      });
      workoutContexts.push({
        activityId: `act-${date}-str`,
        date,
        durationMinutes: dur,
        srpe: 7,
        modality: 'strength',
        muscleGroups: dow === 2 ? ['胸/推', '背/拉', '肩/手臂'] : ['下肢', '核心'],
        rir: 2,
        totalSets: dow === 2 ? 18 : 16,
        writtenBy: offset === 1 ? 'muse' : 'web_ui',
        updatedAt: `${date}T20:10:00+08:00`,
      });
    } else if (dow === 3) {
      const dur = 80;
      workoutSteps = 5400;
      workouts.push({
        id: `act-${date}-bad`,
        date,
        startTimeLocal: `${date} 20:00:00`,
        name: '羽球雙打對練',
        type: 'badminton',
        rawActivityType: 'badminton',
        isAerobicEndurance: false,
        durationMinutes: dur,
        avgHr: 146,
        maxHr: 176,
        activeCalories: 620,
        steps: workoutSteps,
        activityTrainingLoad: 128,
        bodyBatteryDelta: -18,
        aerobicTe: 3.4,
        anaerobicTe: 3.1,
        hrZoneSeconds: [600, 1500, 1380, 1020, 300],
      });
      // Leave the most recent Wednesday unlogged if within last 2 days to showcase sRPE alert cleanly, else log it
      workoutContexts.push({
        activityId: `act-${date}-bad`,
        date,
        durationMinutes: dur,
        srpe: 7,
        modality: 'racket',
        writtenBy: 'web_ui',
        updatedAt: `${date}T21:45:00+08:00`,
      });
    } else if (dow === 6 && offset % 14 < 7) {
      const dur = 25;
      workouts.push({
        id: `act-${date}-mob`,
        date,
        startTimeLocal: `${date} 10:00:00`,
        name: '全身活動度與伸展',
        type: 'other',
        rawActivityType: 'mobility',
        isAerobicEndurance: false,
        durationMinutes: dur,
        avgHr: 88,
        maxHr: 106,
        activeCalories: 75,
        bodyBatteryDelta: -2,
        totalSets: 8,
        totalReps: 64,
        hrZoneSeconds: [1320, 180, 0, 0, 0],
      });
    } else if (dow === 0 && offset >= 20 && offset <= 36) {
      const dur = 195;
      workouts.push({
        id: `act-${date}-snow`,
        date,
        startTimeLocal: `${date} 09:30:00`,
        name: 'Niseko 度假村單板滑雪',
        type: 'other',
        rawActivityType: 'resort_snowboarding',
        isAerobicEndurance: false,
        durationMinutes: dur,
        movingDurationMinutes: 112,
        distanceMeters: 21500,
        avgSpeedKmh: 22.4,
        maxSpeedKmh: 48.6,
        elevationLossM: 3420,
        lapCount: 9,
        locationName: 'Kutchan Town',
        avgHr: 114,
        maxHr: 158,
        activeCalories: 1180,
        activityTrainingLoad: 96,
        bodyBatteryDelta: -24,
        aerobicTe: 2.3,
        anaerobicTe: 1.4,
        hrZoneSeconds: [4200, 5100, 1800, 600, 0],
      });
    }

    const neatSteps = Math.round(7400 + (r - 0.45) * 1800);
    const weightKg = Math.round((70.2 - idx * 0.03 + (r - 0.5) * 0.4) * 10) / 10;

    const sleepScore = hadOvertime ? 4 : 2 + Math.round(r);
    const stressScore = hadOvertime ? 5 : 2 + Math.round(r * 2);
    const fatigueScore = offset <= 1 ? 4 : 2 + Math.round(r * 2);
    const domsScore = dow === 3 || dow === 6 ? 4 : 2;

    records.push({
      date,
      garmin: {
        date,
        syncedAt: `${date}T08:12:00+08:00`,
        dataQuality: {
          validNight: !isMissingNight,
          sleepHours: tst !== null ? Math.round((tst / 60) * 10) / 10 : null,
          hrvCoveragePct: isMissingNight ? 0 : 94,
          baselineExcluded: false,
        },
        hrvNightMs: isMissingNight ? null : Math.round(hrv),
        restingHr: isMissingNight ? null : Math.round(rhr),
        sleep: {
          totalMinutes: tst,
          deepMinutes: tst !== null ? Math.round(tst * 0.18) : null,
          remMinutes: tst !== null ? Math.round(tst * 0.22) : null,
          lightMinutes: tst !== null ? Math.round(tst * 0.55) : null,
          awakeMinutes: tst !== null ? Math.round(tst * 0.05) : null,
          napMinutes: dow === 0 ? 25 : 0,
          daytimeRestRecharge:
            dow === 0
              ? {
                  totalMinutes: 25,
                  bbGain: 7,
                  confidence: 'confirmed_nap',
                  lateNapWarning: false,
                  segments: [
                    {
                      startMinFromMidnight: 13 * 60 + 40,
                      endMinFromMidnight: 14 * 60 + 5,
                      durationMinutes: 25,
                      bbGain: 7,
                      avgStress: 14,
                      source: 'garmin_nap',
                    },
                  ],
                }
              : dow === 3
                ? {
                    totalMinutes: 28,
                    bbGain: 5,
                    confidence: 'likely_nap_recharge',
                    lateNapWarning: false,
                    segments: [
                      {
                        startMinFromMidnight: 13 * 60 + 15,
                        endMinFromMidnight: 13 * 60 + 43,
                        durationMinutes: 28,
                        bbGain: 5,
                        avgStress: 16,
                        source: 'bb_stress_inferred',
                      },
                    ],
                  }
                : null,
          score: tst !== null ? Math.min(95, Math.max(52, Math.round(78 - (hadAlcohol ? 16 : 0) + (r - 0.5) * 10))) : null,
          bedtimeMinFromMidnight: midSleep !== null && tst !== null ? Math.round(midSleep - tst / 2) : null,
          waketimeMinFromMidnight: midSleep !== null && tst !== null ? Math.round(midSleep + tst / 2) : null,
          midSleepMinFromMidnight: midSleep,
        },
        heartRateRange: {
          min: isMissingNight ? null : Math.max(44, Math.round(rhr - 3)),
          max: workouts.length > 0 ? Math.max(...workouts.map((w) => w.maxHr ?? 150)) : Math.round(112 + r * 14),
        },
        stress: {
          avg: Math.round(27 + (hadOvertime ? 7 : 0) + (r - 0.5) * 6),
          nightAvg: isMissingNight ? null : Math.round(nightStress),
          highMinutes: hadOvertime ? 48 : 22,
          restMinutes: 485,
        },
        bodyBattery: (() => {
          const wake = isMissingNight ? null : Math.min(98, Math.max(40, Math.round(78 - (hadAlcohol ? 20 : 0) - (hadOvertime ? 8 : 0))));
          const drained = 52;
          const current = wake !== null ? Math.max(15, wake - Math.round(drained * 0.72)) : 38;
          return {
            current,
            currentAt: null,
            wake,
            high: isMissingNight ? null : Math.max(82, wake ?? 82),
            low: Math.min(24, current),
            charged: isMissingNight ? null : Math.max(20, Math.round(56 - (hadAlcohol ? 20 : 0))),
            drained,
          };
        })(),
        respirationNightBrpm: isMissingNight ? null : Math.round((14.2 + (r - 0.5) * 0.8) * 10) / 10,
        spo2NightAvg: isMissingNight ? null : 97,
        steps: {
          total: neatSteps + workoutSteps,
          workoutSteps,
          neatSteps,
          distanceMeters: Math.round((neatSteps + workoutSteps) * 0.76),
          floorsAscended: Math.round(6 + r * 10),
        },
        calories: (() => {
          const bmr = 1660;
          const workoutKcal = workouts.reduce((s, w) => s + (w.activeCalories ?? 0), 0);
          const neatKcal = Math.round(neatSteps * 0.036);
          const active = workoutKcal + neatKcal;
          return { total: bmr + active, active, bmr };
        })(),
        intensityMinutes: (() => {
          const mod = workouts.length > 0 ? 18 : 6;
          const vig = dow === 3 ? 28 : dow === 4 ? 16 : dow === 1 ? 8 : 0;
          return { moderate: mod, vigorous: vig, totalWeighted: mod + vig * 2 };
        })(),
        weightKg,
        workouts,
      },
      hooper: {
        morningDate: date,
        sleep: sleepScore,
        stress: stressScore,
        fatigue: fatigueScore,
        doms: domsScore,
        total: sleepScore + stressScore + fatigueScore + domsScore,
        writtenBy: offset === 0 ? 'muse' : 'web_ui',
        updatedAt: `${date}T08:04:00+08:00`,
        version: 1,
      },
      workoutContexts,
      behaviors,
      bodyPulse: {
        date,
        waistCm: dow === 0 ? Math.round((81.0 - idx * 0.025) * 10) / 10 : undefined,
        proteinHit: idx % 7 !== 6,
        hydrationOk: true,
        creatineActive: true,
        writtenBy: 'web_ui',
        updatedAt: `${date}T21:00:00+08:00`,
      },
    });
  }

  const reviews: AiConsultReview[] = [
    {
      id: 'rev-1',
      date: isoDateDaysAgo(1, anchorIso),
      protocol: 'pmc',
      sourceAgent: 'gpt',
      title: '第 49 週雙軌負荷覆盤',
      summary: '全身 sRPE-TL Uncoupled ACWR 處於甜蜜帶，有氧軌道週時數 < 5h 屬高效率金字塔分佈。建議維持每週兩次重訓＋兩次有氧結構。',
      actionItems: ['週一慢跑維持純 Zone 2 45 分鐘', '重訓主動作保留 2 RIR'],
      activeConstraints: ['維持 2 肌力 + 2 有氧週課表至本月底', '12/17 前不更動實驗 #04 咖啡因規則'],
      redFlags: [],
      createdAt: `${isoDateDaysAgo(1, anchorIso)}T09:05:00+08:00`,
    },
    {
      id: 'rev-2',
      date: isoDateDaysAgo(4, anchorIso),
      protocol: 'stress',
      sourceAgent: 'gemini',
      title: '睡眠節律與行為歸因體檢',
      summary: '以 Tier-1 指標（TST 與 Mid-sleep SD）追蹤，加班與晚食易伴隨隔日夜間壓力升高，已啟動 14 天單一變因實驗 #04 驗證 14:00 後零咖啡因效果。',
      actionItems: ['每日晨間勾選實驗依從度', '週末起床時間控制在平日 +45 分鐘內'],
      activeConstraints: ['實驗 #04：14:00 後零咖啡因（Day 9/14）'],
      redFlags: [],
      createdAt: `${isoDateDaysAgo(4, anchorIso)}T21:20:00+08:00`,
    },
  ];

  const experiments: Nof1Experiment[] = [
    {
      id: 'exp-04',
      title: '14:00 後零咖啡因',
      hypothesis: '14:00 後停止咖啡因攝取可降低夜間平均壓力並改善睡眠中點穩定度與 ln(rMSSD)',
      startDate: isoDateDaysAgo(8, anchorIso),
      durationDays: 14,
      primaryMetric: 'ln_rmssd',
      status: 'active',
      createdBy: 'gpt',
      adherenceLog: {
        [isoDateDaysAgo(8, anchorIso)]: 'yes',
        [isoDateDaysAgo(7, anchorIso)]: 'yes',
        [isoDateDaysAgo(6, anchorIso)]: 'yes',
        [isoDateDaysAgo(5, anchorIso)]: 'yes',
        [isoDateDaysAgo(4, anchorIso)]: 'no',
        [isoDateDaysAgo(3, anchorIso)]: 'yes',
        [isoDateDaysAgo(2, anchorIso)]: 'yes',
        [isoDateDaysAgo(1, anchorIso)]: 'yes',
      },
      createdAt: `${isoDateDaysAgo(8, anchorIso)}T08:00:00+08:00`,
      updatedAt: `${isoDateDaysAgo(1, anchorIso)}T21:00:00+08:00`,
    },
  ];

  const auditLogs: AuditEntry[] = [
    {
      id: 'aud-1',
      timestamp: `${anchorIso}T08:04:00+08:00`,
      writtenBy: 'muse',
      tool: 'log_daily_checkin',
      targetPath: `daily/2026/${anchorIso}.json`,
      diffSummary: '寫入 Hooper (心理 5/7) 與昨夜標籤 #加班 / 高壓會議',
    },
    {
      id: 'aud-2',
      timestamp: `${isoDateDaysAgo(1, anchorIso)}T09:05:00+08:00`,
      writtenBy: 'gpt',
      tool: 'save_ai_review',
      targetPath: 'reviews/ai_consult_log.json',
      diffSummary: '新增第 49 週雙軌負荷覆盤與 2 條跨模型約束',
    },
  ];

  return {
    profile: DEFAULT_PROFILE,
    records,
    healthEvents: [],
    reviews,
    experiments,
    auditLogs,
  };
}
