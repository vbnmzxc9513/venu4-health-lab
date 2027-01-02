import { describe, expect, it } from 'vitest';
import {
  aggregateSportMetricSeries,
  buildExpertPrompt,
  classifyQuadrant,
  classifyWorkoutSport,
  computeAerobicPmcTrack,
  computeAerobicZoneDistribution,
  computeAsymmetricSleepDebt,
  computeBodyAnalytics,
  computeDailyReadiness,
  computeHrvSeries,
  computeLagAttribution,
  computeSleepAnalytics,
  computeSportBreakdown,
  computeSportWindowAnalytics,
  computeSrpeLoadTrack,
  DEFAULT_PROFILE,
  estimateAutoWorkoutSrpe,
  evaluateClinicalRedFlags,
  formatPaceMinSec,
  generateDemoDataset,
  mergeWorkoutsOnlyIntoRecord,
  toLnRmssd,
} from '../src/index.js';

describe('@venu4/shared sports-science analytics engine (v3 invariants)', () => {
  it('P0-1: classifies HRV x RHR 4-quadrants with corrected geometry (NFOR top-left, Saturation bottom-left, Artifact top-right)', () => {
    expect(classifyQuadrant({ hrvZ: 0.2, rhrZ: -0.3, rhrBpm: 52 })).toBe('swc_homeostasis');
    expect(classifyQuadrant({ hrvZ: 1.0, rhrZ: -0.8, rhrBpm: 50 })).toBe('q1_positive_adaptation');
    expect(classifyQuadrant({ hrvZ: 1.8, rhrZ: -1.3, rhrBpm: 48, hooperTotal: 20 })).toBe(
      'q3a_parasympathetic_nfor'
    );
    expect(classifyQuadrant({ hrvZ: -1.0, rhrZ: -1.2, rhrBpm: 44 })).toBe(
      'q3b_parasympathetic_saturation'
    );
    expect(classifyQuadrant({ hrvZ: -1.2, rhrZ: 1.1, rhrBpm: 58 })).toBe('q2_sympathetic_load');
    expect(classifyQuadrant({ hrvZ: 1.1, rhrZ: 1.0, rhrBpm: 57 })).toBe('q_artifact_coactivation');
  });

  it('P0-2: computes ln(rMSSD) SWC baseline & CV%, excludes invalid nights from baseline', () => {
    const { records } = generateDemoDataset(65);
    const series = computeHrvSeries(records);
    expect(series.length).toBe(65);

    // 5 days ago is simulated unworn watch night -> missing_data, not 0
    const missingDay = series[series.length - 6]!;
    expect(missingDay.hrvMs).toBeNull();
    expect(missingDay.lnRmssd).toBeNull();
    expect(missingDay.quadrant).toBe('missing_data');

    const latest = series[series.length - 1]!;
    expect(latest.lnRmssd).toBeCloseTo(toLnRmssd(latest.hrvMs!), 6);
    expect(latest.cv7dPct).not.toBeNull();
    // ln(rMSSD) CV% is typically 1-8%, never inflated raw ms CV
    expect(latest.cv7dPct!).toBeLessThan(12);
    expect(latest.swcLowLn!).toBeLessThan(latest.swcHighLn!);
  });

  it('P0-3: keeps Track A (sRPE-TL Uncoupled ACWR) strictly separate from Track B (aerobic-only hrTSS PMC)', () => {
    const { records, profile } = generateDemoDataset(65);
    const srpeTrack = computeSrpeLoadTrack(records);
    const pmcTrack = computeAerobicPmcTrack(records, profile);
    const zones = computeAerobicZoneDistribution(records, 28);

    // Cold-start guard during first 27 days
    expect(srpeTrack[10]!.uncoupledAcwr).toBeNull();
    expect(srpeTrack[10]!.acwrGuardedReason).toContain('冷啟動');

    // After 28 days with regular training, Uncoupled ACWR is active and reasonable
    const lastSrpe = srpeTrack[srpeTrack.length - 1]!;
    expect(lastSrpe.uncoupledAcwr).not.toBeNull();
    expect(lastSrpe.uncoupledAcwr!).toBeGreaterThan(0.5);
    expect(lastSrpe.uncoupledAcwr!).toBeLessThan(2.0);

    // Strength days must contribute 0 hrTSS to aerobic PMC track!
    const strengthOnlyDay = records.find((r) => r.garmin.workouts.some((w) => w.type === 'strength'))!;
    const matchingPmc = pmcTrack.find((p) => p.date === strengthOnlyDay.date)!;
    expect(matchingPmc.dailyHrTss).toBe(0);

    // < 5h/wk aerobic volume should NOT trigger Junk Miles warning
    expect(zones.weeklyAvgHours).toBeLessThan(5);
    expect(zones.junkMilesWarning).toBe(false);
  });

  it('P0-4 & P1: asymmetric sleep debt caps single-night repayment at +60 min', () => {
    // 5 days of 120 min deficit, followed by 1 night of +300 min oversleep (must only repay 60 min)
    const debtBeforeOversleep = computeAsymmetricSleepDebt([330, 330, 330, 330, 330], 450);
    const debtAfterOversleep = computeAsymmetricSleepDebt([330, 330, 330, 330, 330, 750], 450);
    expect(debtBeforeOversleep).toBeGreaterThan(300);
    expect(debtAfterOversleep).toBeGreaterThan(200); // not wiped out 1:1
  });

  it('P0-5: enforces T+1 date attribution, N<5 lock, N<15 low confidence, and co-occurrence warning', () => {
    const { records } = generateDemoDataset(65);
    const impacts = computeLagAttribution(records);
    const overtime = impacts.find((i) => i.tag === '加班 / 高壓會議');
    const alcohol = impacts.find((i) => i.tag === '飲酒 (≥3杯)');

    expect(overtime).toBeDefined();
    expect(overtime!.confidenceTier).toBe('reliable_ge15');
    expect(overtime!.medianHrvDeltaPct).toBeLessThan(0);

    expect(alcohol).toBeDefined();
    expect(alcohol!.confidenceTier).not.toBe('reliable_ge15');
    // Alcohol always co-occurred with late meal in demo dataset -> co-occurrence warning MUST fire
    expect(alcohol!.coOccurrenceWarnings.some((w) => w.otherTag === '晚食 / 宵夜')).toBe(true);
  });

  it('P0-6: triggers clinical infection Veto red flag when RHR >= +5 bpm for 2 days and HRV <= -1.5 SD', () => {
    const { records, profile } = generateDemoDataset(65);
    // Inject 2 days of acute infection pattern
    const n = records.length;
    records[n - 2]!.garmin.restingHr = 61;
    records[n - 2]!.garmin.hrvNightMs = 31;
    records[n - 1]!.garmin.restingHr = 62;
    records[n - 1]!.garmin.hrvNightMs = 30;

    const hrvSeries = computeHrvSeries(records);
    const body = computeBodyAnalytics(records, profile);
    const redFlags = evaluateClinicalRedFlags({ records, hrvSeries, body, healthEvents: [] });
    expect(redFlags.some((f) => f.code === 'infection_fever' && f.severity === 'veto')).toBe(true);

    const readiness = computeDailyReadiness({
      records,
      hrvSeries,
      srpeTrack: computeSrpeLoadTrack(records),
      sleep: computeSleepAnalytics(records, profile.sleepTargetMinutes),
      body,
      profile,
      healthEvents: [],
    });
    expect(readiness.light).toBe('red');
  });

  it('generates distinct MCP vs manual expert prompts with anti-conflict guardrails', () => {
    const { records, profile, reviews, experiments } = generateDemoDataset(65);
    const hrvSeries = computeHrvSeries(records);
    const srpeTrack = computeSrpeLoadTrack(records);
    const pmcTrack = computeAerobicPmcTrack(records, profile);
    const zones = computeAerobicZoneDistribution(records);
    const sleep = computeSleepAnalytics(records, DEFAULT_PROFILE.sleepTargetMinutes);
    const body = computeBodyAnalytics(records, profile);
    const readiness = computeDailyReadiness({
      records,
      hrvSeries,
      srpeTrack,
      sleep,
      body,
      profile,
      healthEvents: [],
    });

    const mcpPrompt = buildExpertPrompt({
      protocol: 'daily',
      mode: 'mcp',
      includePreviousConstraints: true,
      requestMcpWriteBack: true,
      latestRecord: records[records.length - 1]!,
      latestHrv: hrvSeries[hrvSeries.length - 1]!,
      readiness,
      latestSrpe: srpeTrack[srpeTrack.length - 1]!,
      latestPmc: pmcTrack[pmcTrack.length - 1]!,
      zones,
      sleep,
      body,
      recentReviews: reviews,
      activeExperiments: experiments,
    });

    expect(mcpPrompt).toContain('sync_garmin_now()');
    expect(mcpPrompt).toContain('save_ai_review()');
    expect(mcpPrompt).toContain('跨模型一致性');

    const manualPrompt = buildExpertPrompt({
      protocol: 'pmc',
      mode: 'manual',
      includePreviousConstraints: true,
      requestMcpWriteBack: false,
      latestRecord: records[records.length - 1]!,
      latestHrv: hrvSeries[hrvSeries.length - 1]!,
      readiness,
      latestSrpe: srpeTrack[srpeTrack.length - 1]!,
      latestPmc: pmcTrack[pmcTrack.length - 1]!,
      zones,
      sleep,
      body,
      recentReviews: reviews,
      activeExperiments: experiments,
    });

    expect(manualPrompt).toContain('軌道 A (全身 sRPE-TL)');
    expect(manualPrompt).toContain('軌道 B (有氧 hrTSS PMC)');
    expect(manualPrompt).not.toContain('save_ai_review()');
  });

  it('v0.6.0: computes tri-sport breakdown (Running EF/pace, Badminton Z4-5 without Track B leak, Strength sets/RIR/72h overlap)', () => {
    const { records, profile, reviews, experiments } = generateDemoDataset(65);
    const pmcTrack = computeAerobicPmcTrack(records, profile);
    const breakdown = computeSportBreakdown(records, profile, 28);

    // Running has distance, pace & aerobic EF
    expect(breakdown.running.sessions).toBeGreaterThanOrEqual(4);
    expect(breakdown.running.totalDistanceKm).toBeGreaterThan(20);
    expect(breakdown.running.avgPaceSecPerKm).not.toBeNull();
    expect(formatPaceMinSec(breakdown.running.avgPaceSecPerKm)).toMatch(/^\d+:\d{2} \/km$/);
    expect(breakdown.running.efficiencyFactor).toBeGreaterThan(0.8);

    // Badminton is tracked in breakdown (Z4-5 & anaerobicTe) and strictly excluded from Track B hrTSS PMC
    expect(breakdown.badminton.sessions).toBeGreaterThanOrEqual(3);
    expect(breakdown.badminton.highIntensityZ45Minutes).toBeGreaterThan(0);
    expect(breakdown.badminton.avgAnaerobicTe).toBeGreaterThan(2.0);
    const badmintonOnlyDay = records.find(
      (r) =>
        r.garmin.workouts.length === 1 && r.garmin.workouts[0]!.type === 'badminton'
    )!;
    expect(badmintonOnlyDay).toBeDefined();
    expect(pmcTrack.find((p) => p.date === badmintonOnlyDay.date)!.dailyHrTss).toBe(0);

    // Strength has weekly working sets & RIR
    expect(breakdown.strength.sessions).toBeGreaterThanOrEqual(4);
    expect(breakdown.strength.weeklySets).toBeGreaterThan(10);
    expect(breakdown.strength.avgRir).not.toBeNull();

    // Manual prompt renders tri-sport lines when sportBreakdown is passed
    const hrvSeries = computeHrvSeries(records);
    const srpeTrack = computeSrpeLoadTrack(records);
    const zones = computeAerobicZoneDistribution(records);
    const sleep = computeSleepAnalytics(records, DEFAULT_PROFILE.sleepTargetMinutes);
    const body = computeBodyAnalytics(records, profile);
    const readiness = computeDailyReadiness({
      records,
      hrvSeries,
      srpeTrack,
      sleep,
      body,
      profile,
      healthEvents: [],
    });

    const triPrompt = buildExpertPrompt({
      protocol: 'pmc',
      mode: 'manual',
      includePreviousConstraints: false,
      requestMcpWriteBack: false,
      latestRecord: records[records.length - 1]!,
      latestHrv: hrvSeries[hrvSeries.length - 1]!,
      readiness,
      latestSrpe: srpeTrack[srpeTrack.length - 1]!,
      latestPmc: pmcTrack[pmcTrack.length - 1]!,
      zones,
      sleep,
      body,
      sportBreakdown: breakdown,
      recentReviews: reviews,
      activeExperiments: experiments,
    });
    expect(triPrompt).toContain('跑步（近 28 天）');
    expect(triPrompt).toContain('羽球（近 28 天）');
    expect(triPrompt).toContain('重訓（近 28 天）');
  });

  it('v0.9.0: auto-estimates Track A load from watch telemetry, ignores <3m accidental taps, and aggregates dailyEnergy', () => {
    const { records, profile } = generateDemoDataset(10);
    // Clear all manual workoutContexts to verify zero-friction watch auto-estimation
    for (const r of records) {
      r.workoutContexts = [];
    }
    const latest = records[records.length - 1]!;
    latest.garmin.workouts.push({
      id: 'accidental-1m',
      date: latest.date,
      name: '誤觸重訓',
      type: 'strength',
      isAerobicEndurance: false,
      durationMinutes: 1,
      avgHr: 95,
    });
    latest.garmin.workouts.push({
      id: 'valid-strength-50m',
      date: latest.date,
      name: '肌力訓練',
      type: 'strength',
      isAerobicEndurance: false,
      durationMinutes: 50,
      avgHr: 122,
      aerobicTe: 1.9,
    });

    expect(estimateAutoWorkoutSrpe(latest.garmin.workouts.find((w) => w.id === 'accidental-1m')!)).toBe(0);
    expect(
      estimateAutoWorkoutSrpe(latest.garmin.workouts.find((w) => w.id === 'valid-strength-50m')!)
    ).toBe(6);

    const srpeTrack = computeSrpeLoadTrack(records);
    const latestSrpe = srpeTrack[srpeTrack.length - 1]!;
    expect(latestSrpe.dailyAu).toBeGreaterThanOrEqual(300); // 6 * 50m = 300 AU auto-estimated

    const breakdown = computeSportBreakdown(records, profile, 10);
    expect(breakdown.pendingSrpeWorkouts.some((p) => p.activityId === 'accidental-1m')).toBe(false);
    expect(breakdown.strength.srpeTotalAu).toBeGreaterThanOrEqual(300);
    expect(breakdown.dailyEnergy).toBeDefined();
    expect(breakdown.dailyEnergy!.avgTotalKcal7d).toBeGreaterThan(1500);
    expect(breakdown.dailyEnergy!.weeklyIntensityGoal).toBe(150);
    expect(breakdown.dailyEnergy!.weeklyIntensityMinutes).toBeGreaterThan(0);
  });

  it('v0.14.0: groups ALL recorded sports (snowboard, mobility, custom) with per-sport trends and insights', () => {
    expect(
      classifyWorkoutSport({ type: 'other', name: 'Niseko United 單板滑雪' }).key
    ).toBe('resort_snowboarding');
    expect(
      classifyWorkoutSport({ type: 'other', name: 'Kutchan Town 度假村單板滑雪' }).key
    ).toBe('resort_snowboarding');
    expect(classifyWorkoutSport({ type: 'other', name: '活動度' }).key).toBe('mobility');
    expect(classifyWorkoutSport({ type: 'other', name: '衝浪' }).label).toBe('衝浪');

    const { records, profile } = generateDemoDataset(12);
    // Clear pre-existing demo mobility/snowboard sessions so this test asserts exact injected totals
    for (const rec of records) {
      rec.garmin.workouts = rec.garmin.workouts.filter(
        (w) => w.rawActivityType !== 'mobility' && w.rawActivityType !== 'resort_snowboarding'
      );
    }
    const d1 = records[records.length - 3]!;
    const d2 = records[records.length - 2]!;
    const d3 = records[records.length - 1]!;
    d1.garmin.workouts.push({
      id: 'sb-1',
      date: d1.date,
      name: 'Niseko United 單板滑雪',
      type: 'other',
      rawActivityType: 'resort_snowboarding',
      isAerobicEndurance: false,
      durationMinutes: 180,
      distanceMeters: 15000,
      avgHr: 102,
      maxHr: 145,
      activeCalories: 900,
      aerobicTe: 1.8,
    });
    d2.garmin.workouts.push({
      id: 'mob-1',
      date: d2.date,
      name: '活動度',
      type: 'other',
      rawActivityType: 'mobility',
      isAerobicEndurance: false,
      durationMinutes: 40,
      avgHr: 84,
      maxHr: 108,
      activeCalories: 130,
    });
    d3.garmin.workouts.push({
      id: 'sb-2',
      date: d3.date,
      name: 'Kutchan Town 度假村單板滑雪',
      type: 'other',
      rawActivityType: 'resort_snowboarding',
      isAerobicEndurance: false,
      durationMinutes: 420,
      distanceMeters: 35000,
      avgHr: 106,
      maxHr: 162,
      activeCalories: 2100,
      aerobicTe: 2.2,
      anaerobicTe: 1.8,
    });

    const breakdown = computeSportBreakdown(records, profile, 28);
    const cats = breakdown.categories ?? [];
    const snowboard = cats.find((c) => c.key === 'resort_snowboarding')!;
    const mobility = cats.find((c) => c.key === 'mobility')!;

    expect(snowboard).toBeDefined();
    expect(snowboard.sessions).toBe(2);
    expect(snowboard.totalDistanceKm).toBe(50);
    expect(snowboard.totalCalories).toBe(3000);
    expect(snowboard.points).toHaveLength(2);
    expect(snowboard.loadTrendPct).not.toBeNull();
    expect(snowboard.insights.length).toBeGreaterThanOrEqual(2);

    expect(mobility).toBeDefined();
    expect(mobility.sessions).toBe(1);
    expect(mobility.avgHr).toBe(84);
    // Most recent sport appears first
    expect(cats[0]!.key).toBe('resort_snowboarding');
  });

  it('v0.15.0: separates granular rawActivityType, filters active sports by time window + keyword search, and rolls up weighted series', () => {
    // Granular rawActivityType separation + _v2 normalization + legacy strength alignment
    expect(classifyWorkoutSport({ type: 'running', rawActivityType: 'running', name: '河濱跑' }).key).toBe('running');
    expect(classifyWorkoutSport({ type: 'running', rawActivityType: 'treadmill_running', name: '跑步機' }).key).toBe('treadmill_running');
    expect(classifyWorkoutSport({ type: 'running', rawActivityType: 'trail_running', name: '越野跑' }).key).toBe('trail_running');
    expect(classifyWorkoutSport({ type: 'badminton', rawActivityType: 'badminton', name: '羽球' }).key).toBe('badminton');
    expect(classifyWorkoutSport({ type: 'other', rawActivityType: 'tennis_v2', name: '網球' }).key).toBe('tennis');
    expect(classifyWorkoutSport({ type: 'other', rawActivityType: 'backcountry_snowboarding', name: '野雪' }).key).toBe('backcountry_snowboarding');
    expect(classifyWorkoutSport({ type: 'strength', name: '重訓' }).key).toBe('strength_training');

    const { records, profile } = generateDemoDataset(65);
    const anchorDate = records[records.length - 1]!.date;

    // Add a historical treadmill run 200 days ago (outside 180d, inside 365d & all)
    const oldDate = '2026-05-01';
    const histRec = mergeWorkoutsOnlyIntoRecord(undefined, oldDate, [
      {
        id: 'tread-old',
        date: oldDate,
        name: '室內跑步機間歇',
        type: 'running',
        rawActivityType: 'treadmill_running',
        isAerobicEndurance: true,
        durationMinutes: 35,
        distanceMeters: 6000,
        avgHr: 152,
        locationName: 'Taipei Gym',
      },
    ]);
    const extended = [histRec, ...records];

    const w7 = computeSportWindowAnalytics(extended, profile, 7, { anchorDate });
    const w365 = computeSportWindowAnalytics(extended, profile, 365, { anchorDate });
    const wAll = computeSportWindowAnalytics(extended, profile, 'all', { anchorDate });

    // Only sports performed in each window appear
    expect(w7.categories.every((c) => c.sessions > 0)).toBe(true);
    expect(w7.categories.some((c) => c.key === 'treadmill_running')).toBe(false);
    expect(w365.categories.some((c) => c.key === 'treadmill_running')).toBe(true);
    expect(wAll.categories.some((c) => c.key === 'treadmill_running')).toBe(true);

    // Keyword search matches Chinese label, raw key, or locationName
    const byLocation = computeSportWindowAnalytics(extended, profile, 'all', {
      anchorDate,
      searchQuery: 'Taipei Gym',
    });
    expect(byLocation.categories).toHaveLength(1);
    expect(byLocation.categories[0]!.key).toBe('treadmill_running');

    // Distance-weighted pace rollup test: 2 runs in same week (5km @ 6:00/km = 30min, 10km @ 4:30/km = 45min -> 15km in 75min = 5:00/km = 300s/km)
    const runCat = w365.categories.find((c) => c.key === 'running');
    expect(runCat).toBeDefined();
    const syntheticRunPoints = [
      {
        ...runCat!.points[0]!,
        id: 'p1',
        date: '2026-12-07',
        durationMinutes: 30,
        distanceKm: 5,
        avgPaceSecPerKm: 360,
        avgHr: 140,
      },
      {
        ...runCat!.points[0]!,
        id: 'p2',
        date: '2026-12-09',
        durationMinutes: 45,
        distanceKm: 10,
        avgPaceSecPerKm: 270,
        avgHr: 155,
      },
    ];
    const weeklyPace = aggregateSportMetricSeries(syntheticRunPoints, 'pace', 'week');
    expect(weeklyPace).toHaveLength(1);
    expect(weeklyPace[0]!.value).toBeCloseTo(300, 1);
    const weeklyDist = aggregateSportMetricSeries(syntheticRunPoints, 'distance', 'week');
    expect(weeklyDist[0]!.value).toBeCloseTo(15, 2);
  });

  it('v0.15.0: sparse 365d activity-only shells do NOT distort 60d HRV baseline, 14d NEAT, or dense sRPE/PMC decay', () => {
    const { records, profile } = generateDemoDataset(65);
    const baseHrv = computeHrvSeries(records);
    const baseBody = computeBodyAnalytics(records, profile);
    const baseSrpe = computeSrpeLoadTrack(records);
    const basePmc = computeAerobicPmcTrack(records, profile);

    const sparse1 = mergeWorkoutsOnlyIntoRecord(undefined, '2026-01-15', [
      {
        id: 'sparse-run-1',
        date: '2026-01-15',
        name: '冬日長跑',
        type: 'running',
        rawActivityType: 'running',
        isAerobicEndurance: true,
        durationMinutes: 50,
        distanceMeters: 9000,
        avgHr: 146,
        steps: 8500,
      },
    ]);
    const sparse2 = mergeWorkoutsOnlyIntoRecord(undefined, '2026-04-20', [
      {
        id: 'sparse-str-1',
        date: '2026-04-20',
        name: '重訓',
        type: 'strength',
        rawActivityType: 'strength_training',
        isAerobicEndurance: false,
        durationMinutes: 60,
        avgHr: 118,
      },
    ]);

    const combined = [sparse1, sparse2, ...records];
    const nextHrv = computeHrvSeries(combined);
    const nextBody = computeBodyAnalytics(combined, profile);
    const nextSrpe = computeSrpeLoadTrack(combined);
    const nextPmc = computeAerobicPmcTrack(combined, profile);

    // Latest day HRV SWC & NEAT 14d average must be identical
    const bLatestHrv = baseHrv[baseHrv.length - 1]!;
    const nLatestHrv = nextHrv[nextHrv.length - 1]!;
    expect(nLatestHrv.swcLowLn!).toBeCloseTo(bLatestHrv.swcLowLn!, 6);
    expect(nLatestHrv.swcHighLn!).toBeCloseTo(bLatestHrv.swcHighLn!, 6);
    expect(nextBody.avgNeatSteps14d).toBe(baseBody.avgNeatSteps14d);

    // Dense calendar decay: sparse workouts >200 days earlier have practically decayed to ~0 by latest day
    const bLatestSrpe = baseSrpe[baseSrpe.length - 1]!;
    const nLatestSrpe = nextSrpe[nextSrpe.length - 1]!;
    expect(nLatestSrpe.acuteEwma7d).toBeCloseTo(bLatestSrpe.acuteEwma7d, 1);
    expect(nLatestSrpe.chronicUncoupled28d!).toBeCloseTo(bLatestSrpe.chronicUncoupled28d!, 1);

    const bLatestPmc = basePmc[basePmc.length - 1]!;
    const nLatestPmc = nextPmc[nextPmc.length - 1]!;
    expect(nLatestPmc.ctl42d).toBeCloseTo(bLatestPmc.ctl42d, 1);
  });

  it('v0.15.0: tracks 14d daytime naps without deducting from overnight asymmetric sleep debt, and generates deep-insight daily prompts', () => {
    const { records, profile, reviews, experiments } = generateDemoDataset(65);
    const sleepAnalytics = computeSleepAnalytics(records, profile);
    expect(sleepAnalytics.tier1.napDays14d).toBeGreaterThanOrEqual(1);
    expect(sleepAnalytics.tier1.totalNapMinutes14d).toBeGreaterThan(0);

    // Adding a huge daytime nap must NOT reduce overnight asymmetricSleepDebtMinutes
    const cloned = structuredClone(records);
    const latestRec = cloned[cloned.length - 1]!;
    latestRec.garmin.sleep.napMinutes = 90;
    const sleepWithBigNap = computeSleepAnalytics(cloned, profile);
    expect(sleepWithBigNap.tier1.asymmetricSleepDebtMinutes).toBe(
      sleepAnalytics.tier1.asymmetricSleepDebtMinutes
    );

    const hrvSeries = computeHrvSeries(records);
    const srpeTrack = computeSrpeLoadTrack(records);
    const pmcTrack = computeAerobicPmcTrack(records, profile);
    const zones = computeAerobicZoneDistribution(records, 28);
    const body = computeBodyAnalytics(records, profile);
    const attribution = computeLagAttribution(records);
    const sportBreakdown = computeSportBreakdown(records, profile, 28);
    const readiness = computeDailyReadiness({
      records,
      hrvSeries,
      srpeTrack,
      sleep: sleepAnalytics,
      body,
      healthEvents: [],
    });

    const mcpPrompt = buildExpertPrompt({
      protocol: 'daily',
      mode: 'mcp',
      includePreviousConstraints: true,
      requestMcpWriteBack: true,
      latestRecord: records[records.length - 1]!,
      latestHrv: hrvSeries[hrvSeries.length - 1]!,
      readiness,
      latestSrpe: srpeTrack[srpeTrack.length - 1]!,
      latestPmc: pmcTrack[pmcTrack.length - 1]!,
      zones,
      sleep: sleepAnalytics,
      body,
      sportBreakdown,
      recentReviews: reviews,
      activeExperiments: experiments,
      records,
      hrvSeries,
      srpeTrack,
      pmcTrack,
      attribution,
    });
    expect(mcpPrompt).not.toContain('≤150 字');
    expect(mcpPrompt).toContain('每日身體趨勢洞察與動態狀態判讀');
    expect(mcpPrompt).toContain('get_trends(days=30)');
    expect(mcpPrompt).toContain('跨模型一致性');

    const manualPrompt = buildExpertPrompt({
      protocol: 'daily',
      mode: 'manual',
      includePreviousConstraints: true,
      requestMcpWriteBack: false,
      latestRecord: records[records.length - 1]!,
      latestHrv: hrvSeries[hrvSeries.length - 1]!,
      readiness,
      latestSrpe: srpeTrack[srpeTrack.length - 1]!,
      latestPmc: pmcTrack[pmcTrack.length - 1]!,
      zones,
      sleep: sleepAnalytics,
      body,
      sportBreakdown,
      recentReviews: reviews,
      activeExperiments: experiments,
      records,
      hrvSeries,
      srpeTrack,
      pmcTrack,
      attribution,
    });
    expect(manualPrompt).toContain('近 7 天 vs 前 23 天');
    expect(manualPrompt).toContain('最佳 5 日 vs 最差 5 日恢復對照');
    expect(manualPrompt).toContain('行為關聯矩陣');
  });
});
