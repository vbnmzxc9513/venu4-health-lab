import { useEffect, useState } from 'react';
import type { AgentSource, ExpertProtocolId, HealthEvent, PhysiologyProfile } from '@venu4/shared';
import {
  buildLocalBundle,
  fetchDashboard,
  postCheckinWithConflictHandling,
  postRemoteIfConfigured,
  type CheckinConflictPayload,
  type DashboardBundle,
} from './api';
import { AgentHub } from './components/AgentHub';
import { AnalyticsView, type AnalyticsSubView } from './components/AnalyticsView';
import { LogbookView } from './components/LogbookView';
import { QuadrantChart } from './components/QuadrantChart';
import { Sparkline } from './components/Sparkline';

type TabId = 'today' | 'trends' | 'agent' | 'logbook';

export default function App() {
  const [bundle, setBundle] = useState<DashboardBundle | null>(null);
  const [tab, setTab] = useState<TabId>('today');
  const [trendSub, setTrendSub] = useState<AnalyticsSubView>('autonomic');
  const [labMode, setLabMode] = useState(true);
  const [hooperOpen, setHooperOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [infoSheet, setInfoSheet] = useState<{ title: string; body: string } | null>(null);
  const [conflictModal, setConflictModal] = useState<{
    payload: CheckinConflictPayload;
    localHooper: { sleep: number; stress: number; fatigue: number; doms: number };
    localBehaviors: Array<{ behaviorDate: string; tag: string }>;
  } | null>(null);

  // Local Hooper + Activity-bound sRPE + Joint Pain state
  const [hooper, setHooper] = useState({ sleep: 3, stress: 5, fatigue: 4, doms: 4 });
  const [selectedTags, setSelectedTags] = useState<string[]>(['加班 / 高壓會議', '晚食 / 宵夜']);
  const [selectedActivityId, setSelectedActivityId] = useState<string>('');
  const [srpe, setSrpe] = useState(7);
  const [hasPain, setHasPain] = useState(false);
  const [painLocation, setPainLocation] = useState('');
  const [painSeverity, setPainSeverity] = useState(3);
  const [workoutSavedMsg, setWorkoutSavedMsg] = useState(false);

  const loadInitial = () => {
    fetchDashboard().then((data) => {
      setBundle(data);
      const latest = data.records[data.records.length - 1];
      if (latest?.hooper) {
        setHooper({
          sleep: latest.hooper.sleep,
          stress: latest.hooper.stress,
          fatigue: latest.hooper.fatigue,
          doms: latest.hooper.doms,
        });
      }
      if (latest?.behaviors.length) {
        setSelectedTags(latest.behaviors.map((b) => b.tag));
      }
      // Find latest actual Garmin workout (today or yesterday) for activity-bound sRPE
      const recentWorkouts = [
        ...(data.records[data.records.length - 1]?.garmin.workouts ?? []),
        ...(data.records[data.records.length - 2]?.garmin.workouts ?? []),
      ];
      if (recentWorkouts[0]) {
        setSelectedActivityId(recentWorkouts[0].id);
        const existingCtx = data.records
          .slice(-2)
          .flatMap((r) => r.workoutContexts)
          .find((c) => c.activityId === recentWorkouts[0]!.id);
        if (existingCtx) setSrpe(existingCtx.srpe);
      }
    });
  };

  useEffect(() => {
    loadInitial();
  }, []);

  if (!bundle) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[var(--muted)]">
        載入 Venu 4 Health Lab 分析引擎...
      </div>
    );
  }

  const latestRec = bundle.records[bundle.records.length - 1]!;
  const prevRec = bundle.records[bundle.records.length - 2];
  const prevDate = prevRec?.date ?? latestRec.date;
  const latestHrv = bundle.hrvSeries[bundle.hrvSeries.length - 1]!;
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1]!;
  const activeExp = bundle.experiments.find((e) => e.status === 'active');

  // Actual Garmin workouts from today + yesterday (supports multi-workout days!)
  const recentWorkouts = [
    ...latestRec.garmin.workouts,
    ...(prevRec?.garmin.workouts ?? []),
  ];
  const activeWorkout =
    recentWorkouts.find((w) => w.id === selectedActivityId) ?? recentWorkouts[0] ?? null;

  const daysUntilKeyExpiry = bundle.profile.garminKeyExpiresAt
    ? Math.ceil(
        (new Date(bundle.profile.garminKeyExpiresAt + 'T00:00:00Z').getTime() - Date.now()) /
          (1000 * 3600 * 24)
      )
    : null;

  const refreshLocal = (mutator: (draft: DashboardBundle) => void) => {
    const cloned = structuredClone(bundle);
    mutator(cloned);
    setBundle(
      buildLocalBundle({
        profile: cloned.profile,
        records: cloned.records,
        healthEvents: cloned.healthEvents,
        reviews: cloned.reviews,
        experiments: cloned.experiments,
        auditLogs: cloned.auditLogs,
      })
    );
  };

  const handleSync = async (days = 3) => {
    setSyncing(true);
    await postRemoteIfConfigured('/api/sync', { days });
    const next = await fetchDashboard();
    setBundle(next);
    setSyncing(false);
  };

  const applyLocalHooper = (
    nextHooper: { sleep: number; stress: number; fatigue: number; doms: number; note?: string },
    behaviors: Array<{ behaviorDate: string; tag: string }>,
    baseVersion?: number
  ) => {
    refreshLocal((d) => {
      const rec = d.records[d.records.length - 1]!;
      const now = new Date().toISOString();
      rec.hooper = {
        morningDate: rec.date,
        ...nextHooper,
        total: nextHooper.sleep + nextHooper.stress + nextHooper.fatigue + nextHooper.doms,
        writtenBy: 'web_ui',
        updatedAt: now,
        version: (baseVersion ?? rec.hooper?.version ?? 0) + 1,
      };
      rec.behaviors = behaviors.map((b, i) => ({
        id: `beh-${Date.now()}-${i}`,
        behaviorDate: b.behaviorDate,
        tag: b.tag,
        writtenBy: 'web_ui',
        updatedAt: now,
      }));
      d.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        timestamp: now,
        writtenBy: 'web_ui',
        tool: 'log_daily_checkin',
        targetPath: `daily/${rec.date.slice(0, 4)}/${rec.date}.json`,
        diffSummary: `更新 Hooper=${rec.hooper.total}/28，昨夜標籤 ${behaviors.length} 項`,
      });
    });
  };

  const handleSaveHooper = async () => {
    const behaviors = selectedTags.map((tag) => ({
      behaviorDate: prevDate,
      tag,
    }));
    const res = await postCheckinWithConflictHandling({
      morningDate: latestRec.date,
      hooper,
      behaviors,
      writtenBy: 'web_ui',
      expectedVersion: latestRec.hooper?.version,
    });

    if (res.status === 'conflict') {
      setConflictModal({
        payload: res.payload,
        localHooper: { ...hooper },
        localBehaviors: behaviors,
      });
      return;
    }

    applyLocalHooper(hooper, behaviors);
    setHooperOpen(false);
  };

  const resolveConflict = async (mode: 'smart_merge' | 'overwrite' | 'reload') => {
    if (!conflictModal) return;
    if (mode === 'reload') {
      setConflictModal(null);
      setHooperOpen(false);
      loadInitial();
      return;
    }

    const { payload, localHooper, localBehaviors } = conflictModal;
    const mergedBehaviors =
      mode === 'smart_merge'
        ? [
            ...payload.remoteBehaviors.map((b) => ({ behaviorDate: b.behaviorDate, tag: b.tag })),
            ...localBehaviors.filter(
              (lb) =>
                !payload.remoteBehaviors.some(
                  (rb) => rb.behaviorDate === lb.behaviorDate && rb.tag === lb.tag
                )
            ),
          ]
        : localBehaviors;

    const mergedHooper =
      mode === 'smart_merge'
        ? { ...localHooper, note: payload.remoteHooper.note }
        : localHooper;

    await postCheckinWithConflictHandling({
      morningDate: payload.morningDate,
      hooper: mergedHooper,
      behaviors: mergedBehaviors,
      writtenBy: 'web_ui',
      forceOverwrite: true,
    });

    applyLocalHooper(mergedHooper, mergedBehaviors, payload.remoteVersion);
    setConflictModal(null);
    setHooperOpen(false);
  };

  const handleSaveWorkoutSrpe = async () => {
    if (!activeWorkout) return;
    const modality: 'strength' | 'aerobic' | 'mixed' =
      activeWorkout.type === 'strength'
        ? 'strength'
        : activeWorkout.isAerobicEndurance
          ? 'aerobic'
          : 'mixed';
    const painFlag =
      hasPain && painLocation.trim()
        ? { location: painLocation.trim(), severity: painSeverity }
        : undefined;

    await postRemoteIfConfigured('/api/workout-context', {
      activityId: activeWorkout.id,
      date: activeWorkout.date,
      durationMinutes: activeWorkout.durationMinutes,
      srpe,
      modality,
      painFlag,
    });

    refreshLocal((d) => {
      const rec = d.records.find((r) => r.date === activeWorkout.date);
      if (!rec) return;
      const now = new Date().toISOString();
      const entry = {
        activityId: activeWorkout.id,
        date: activeWorkout.date,
        durationMinutes: activeWorkout.durationMinutes,
        srpe,
        modality,
        painFlag,
        writtenBy: 'web_ui' as const,
        updatedAt: now,
      };
      const idx = rec.workoutContexts.findIndex((c) => c.activityId === activeWorkout.id);
      if (idx >= 0) rec.workoutContexts[idx] = entry;
      else rec.workoutContexts.push(entry);

      d.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        timestamp: now,
        writtenBy: 'web_ui',
        tool: 'log_workout_context',
        targetPath: `daily/${activeWorkout.date.slice(0, 4)}/${activeWorkout.date}.json`,
        diffSummary: `記錄 ${activeWorkout.name} sRPE=${srpe}/10 (${srpe * activeWorkout.durationMinutes} AU)${painFlag ? ` · 刺痛(${painFlag.location} ${painFlag.severity}/10)` : ''}`,
      });
    });

    setWorkoutSavedMsg(true);
    setTimeout(() => setWorkoutSavedMsg(false), 1600);
  };

  const handleMarkUnworn = async (date: string) => {
    await postRemoteIfConfigured('/api/mark-unworn', { date });
    refreshLocal((d) => {
      const rec = d.records.find((r) => r.date === date);
      if (!rec) return;
      rec.garmin.dataQuality.validNight = false;
      rec.garmin.dataQuality.baselineExcluded = true;
      rec.garmin.dataQuality.exclusionReason = '使用者標記昨夜未配戴';
      d.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        timestamp: new Date().toISOString(),
        writtenBy: 'web_ui',
        tool: 'mark_unworn_night',
        targetPath: `daily/${date.slice(0, 4)}/${date}.json`,
        diffSummary: `標記 ${date} 為未戴錶夜（已排除 60d SWC 基線）`,
      });
    });
  };

  const handleLogHealthEvent = async (event: Omit<HealthEvent, 'id' | 'updatedAt' | 'writtenBy'>) => {
    await postRemoteIfConfigured('/api/health-event', event);
    refreshLocal((d) => {
      const now = new Date().toISOString();
      d.healthEvents.unshift({
        ...event,
        id: `he-${Date.now()}`,
        writtenBy: 'web_ui',
        updatedAt: now,
      });
      if (event.baselineExcluded) {
        for (const r of d.records) {
          if (r.date >= event.startDate && r.date <= event.endDate) {
            r.garmin.dataQuality.baselineExcluded = true;
            r.garmin.dataQuality.exclusionReason = `${event.eventType}: ${event.note ?? '健康事件排除'}`;
          }
        }
      }
    });
  };

  const handleSaveBodyPulse = async (pulse: {
    date: string;
    waistCm?: number;
    bodyFatPct?: number;
    proteinHit: boolean;
    hydrationOk: boolean;
    creatineActive: boolean;
  }) => {
    await postRemoteIfConfigured('/api/body-pulse', pulse);
    refreshLocal((d) => {
      const rec = d.records.find((r) => r.date === pulse.date);
      if (!rec) return;
      rec.bodyPulse = {
        ...rec.bodyPulse,
        ...pulse,
        writtenBy: 'web_ui',
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const handleAdherence = async (adhered: 'yes' | 'no') => {
    if (!activeExp) return;
    await postRemoteIfConfigured('/api/experiment/adherence', {
      experimentId: activeExp.id,
      adherenceDate: prevDate,
      adhered,
    });
    refreshLocal((d) => {
      const exp = d.experiments.find((e) => e.id === activeExp.id);
      if (exp) exp.adherenceLog[prevDate] = adhered;
    });
  };

  const lightBadge = {
    green: { label: '🟢 綠燈 · 正適應可推進', cls: 'text-[var(--success)]' },
    yellow: { label: '🟡 黃燈 · 維持與降階 20%', cls: 'text-[var(--warning)]' },
    red: { label: '🔴 紅燈 · 優先恢復／紅旗否決', cls: 'text-[var(--error)]' },
    calibrating: { label: '🔵 基線校準期（<28d）', cls: 'text-[var(--primary)]' },
    partial_missing: { label: '○ 昨夜未戴錶（部分估算）', cls: 'text-[var(--muted)]' },
  }[bundle.readiness.light];

  // 14-day series for Tab 1 Sparklines
  const last14Hrv = bundle.hrvSeries.slice(-14);
  const last14Rec = bundle.records.slice(-14);
  const last14Srpe = bundle.srpeTrack.slice(-14);

  const kpiCards = [
    {
      id: 'hrv',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '夜間 ln(rMSSD)',
      value: latestHrv.hrvMs && latestRec.garmin.dataQuality.validNight ? `${latestHrv.hrvMs}` : '—',
      unit: 'ms',
      badge: `7d ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'}ms`,
      sub: `CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}% · SWC ${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'}`,
      info: '全面以自然對數 ln(rMSSD) 計算 60d SWC (±0.5 SD) 與 7d CV%（常態 2–8%）；僅 7d 均線或連續 ≥2 日跌破才觸發降階。',
      spark: last14Hrv.map((h) => h.hrvMs),
      bandLow: latestHrv.swcLowMs,
      bandHigh: latestHrv.swcHighMs,
      color: 'var(--chart-1)',
    },
    {
      id: 'rhr',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '靜息心率 RHR',
      value: latestHrv.rhr && latestRec.garmin.dataQuality.validNight ? `${latestHrv.rhr}` : '—',
      unit: 'bpm',
      badge: latestHrv.rhrZScore !== null ? `Z ${latestHrv.rhrZScore >= 0 ? '+' : ''}${latestHrv.rhrZScore.toFixed(1)}` : '校準',
      sub: `60d 基線 ${latestHrv.rhrBaseline60dMean?.toFixed(1) ?? '—'} bpm`,
      info: '若連續 ≥2 日高於基線 ≥+5 bpm 且 HRV Z ≤ -1.5，觸發感染預警紅旗 Veto。',
      spark: last14Hrv.map((h) => h.rhr),
      bandLow: latestHrv.rhrBaseline60dMean ? latestHrv.rhrBaseline60dMean - 1.5 : null,
      bandHigh: latestHrv.rhrBaseline60dMean ? latestHrv.rhrBaseline60dMean + 1.5 : null,
      color: 'var(--chart-2)',
    },
    {
      id: 'sleep',
      subTarget: 'sleep' as AnalyticsSubView,
      title: '睡眠與節律 (Tier-1)',
      value:
        latestRec.garmin.sleep.totalMinutes && latestRec.garmin.dataQuality.validNight
          ? `${Math.floor(latestRec.garmin.sleep.totalMinutes / 60)}h ${latestRec.garmin.sleep.totalMinutes % 60}m`
          : '—',
      unit: '',
      badge: `債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`,
      sub: `Mid-sleep SD ±${bundle.sleep.tier1.midSleepSdMinutes14d ?? '—'}m`,
      info: '以總睡眠時間（TST）、非對稱滾動睡眠債與晝夜節律為 Tier-1 核心；光學 Deep/REM% 為 Tier-2 僅參考。',
      spark: last14Rec.map((r) => (r.garmin.dataQuality.validNight && r.garmin.sleep.totalMinutes ? r.garmin.sleep.totalMinutes / 60 : null)),
      bandLow: (bundle.profile.sleepTargetMinutes - 30) / 60,
      bandHigh: (bundle.profile.sleepTargetMinutes + 30) / 60,
      color: 'var(--chart-3)',
    },
    {
      id: 'srpe',
      subTarget: 'pmc' as AnalyticsSubView,
      title: '全身負荷 sRPE-TL',
      value: latestSrpe.uncoupledAcwr !== null ? latestSrpe.uncoupledAcwr.toFixed(2) : '護欄',
      unit: 'ACWR',
      badge: `${latestSrpe.weeklyTotalAu} AU`,
      sub: latestSrpe.acwrGuardedReason ?? 'Uncoupled 安全帶 0.8–1.3',
      info: '軌道 A：所有活動統一用 Foster sRPE × 分鐘數計算 Uncoupled EWMA-ACWR，不與有氧 hrTSS 混算。',
      spark: last14Srpe.map((s) => s.uncoupledAcwr),
      bandLow: 0.8,
      bandHigh: 1.3,
      color: 'var(--chart-6)',
    },
    {
      id: 'stress',
      subTarget: 'lag' as AnalyticsSubView,
      title: '夜間恢復壓力',
      value: latestRec.garmin.stress.nightAvg !== null && latestRec.garmin.dataQuality.validNight ? `${latestRec.garmin.stress.nightAvg}` : '—',
      unit: '夜均',
      badge: `BB +${latestRec.garmin.bodyBattery.charged ?? '—'}`,
      sub: `14d 夜間均壓 ${bundle.sleep.tier1.avgNightStress14d ?? '—'}`,
      info: '搭配昨夜行為回溯（T-1）計算相對 28 天滾動基線殘差之 T+1 影響矩陣。',
      spark: last14Rec.map((r) => (r.garmin.dataQuality.validNight ? r.garmin.stress.nightAvg : null)),
      bandLow: 15,
      bandHigh: 25,
      color: 'var(--chart-5)',
    },
    {
      id: 'body',
      subTarget: 'body' as AnalyticsSubView,
      title: '體態與真實 NEAT',
      value: bundle.body.ewma7dKg ? `${bundle.body.ewma7dKg}` : '—',
      unit: 'kg',
      badge: bundle.body.weeklyChangePct !== null ? `${bundle.body.weeklyChangePct}%/wk` : '—',
      sub: `NEAT ${bundle.body.avgNeatSteps14d?.toLocaleString() ?? '—'} 步`,
      info: '真實 NEAT = 每日總步數 − 運動步數，避免一次慢跑掩蓋整天久坐節能補償。',
      spark: last14Rec.map((r) => r.garmin.weightKg ?? null),
      bandLow: null,
      bandHigh: null,
      color: 'var(--chart-4)',
    },
  ];

  return (
    <div className="min-h-screen pb-20 md:pb-8">
      <div className="max-w-6xl mx-auto px-3 sm:px-6 py-3 sm:py-5 space-y-4">
        {/* Compact Header */}
        <header className="bg-[var(--card)] border border-[var(--border)] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center font-bold text-xs shrink-0">
              V4
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold truncate">Venu 4 Health Lab</h1>
              <p className="text-xs text-[var(--muted)] truncate">
                {bundle.storageMode === 'google_drive' ? 'Google Drive 已連線' : '本地示範模式'} · {latestRec.date}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setLabMode((v) => !v)}
              className="px-2.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg)] border border-[var(--border)] cursor-pointer min-h-[38px]"
            >
              {labMode ? '實驗室模式' : '簡潔模式'}
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={() => handleSync(3)}
              className="px-2.5 py-2 rounded-lg text-xs font-medium bg-[var(--secondary)] text-[var(--secondary-fg)] cursor-pointer min-h-[38px]"
            >
              {syncing ? '同步中...' : '↻ 同步'}
            </button>
          </div>
        </header>

        {/* Global Key Expiry / Clinical Red Flag Veto Banner */}
        {daysUntilKeyExpiry !== null && daysUntilKeyExpiry <= 14 && (
          <div className="rounded-xl p-3 border border-[var(--warning)] bg-[var(--card)] text-xs flex items-center justify-between gap-2">
            <span>
              <strong className="text-[var(--warning)]">⚠ Garmin Personal API Key 將於 {daysUntilKeyExpiry} 天後到期</strong>，請儘早更新避免排程中斷。
            </span>
            <button type="button" onClick={() => setTab('logbook')} className="px-2.5 py-1 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] cursor-pointer">
              查看設定
            </button>
          </div>
        )}

        {bundle.readiness.redFlags.length > 0 && (
          <div className="rounded-xl p-3.5 border border-[var(--error)] bg-[var(--card)] text-xs space-y-1">
            {bundle.readiness.redFlags.map((f) => (
              <div key={f.code}>
                <strong className="text-[var(--error)]">🛑 {f.title}</strong>：{f.detail} {f.guidance}
              </div>
            ))}
          </div>
        )}

        {/* Desktop 4-Tab Nav */}
        <nav className="hidden md:flex items-center gap-1.5 border-b border-[var(--border)] pb-2">
          {(
            [
              ['today', '今日晨間總覽'],
              ['trends', '深度趨勢工作台'],
              ['agent', 'AI 顧問 & MCP'],
              ['logbook', '月曆與設定'],
            ] as Array<[TabId, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-4 py-2 rounded-lg text-sm font-medium cursor-pointer ${
                tab === id ? 'bg-[var(--primary)] text-[var(--primary-fg)]' : 'text-[var(--muted)] hover:bg-[var(--secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* TAB 1: TODAY COMMAND */}
        {tab === 'today' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Hero Decision Card */}
              <div className="order-1 lg:order-2 lg:col-span-7 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`text-xs font-semibold ${lightBadge.cls}`}>{lightBadge.label}</span>
                    <div className="flex items-center gap-1.5 text-xs">
                      {latestRec.garmin.dataQuality.validNight && (
                        <button
                          type="button"
                          onClick={() => handleMarkUnworn(latestRec.date)}
                          className="px-2 py-1 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                        >
                          標記未戴錶
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setTab('logbook')}
                        className="px-2 py-1 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                      >
                        + 生病/事件
                      </button>
                    </div>
                  </div>
                  <p className="text-sm leading-relaxed">{bundle.readiness.prescription}</p>
                </div>

                {labMode && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[var(--muted)]">今日生理訊號</div>
                    {bundle.readiness.signals.map((s, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs">
                        <strong>{s.title}：</strong>
                        <span className="text-[var(--muted)]">{s.detail}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                  <span className="text-xs text-[var(--muted)]">{bundle.readiness.disclaimer.slice(0, 38)}...</span>
                  <button
                    type="button"
                    onClick={() => setTab('agent')}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
                  >
                    開啟晨間專家 Prompt →
                  </button>
                </div>
              </div>

              {/* Layer 2: Active Experiment + Collapsible Hooper & Multi-Workout sRPE */}
              <div className="order-2 lg:order-3 lg:col-span-12 space-y-3">
                {activeExp && (
                  <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] font-semibold shrink-0">
                        N-of-1 實驗
                      </span>
                      <span className="truncate">
                        <strong>{activeExp.title}</strong>（主指標：{activeExp.primaryMetric}）
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[var(--muted)]">昨日 {prevDate.slice(5)}：</span>
                      <button
                        type="button"
                        onClick={() => handleAdherence('yes')}
                        className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                          activeExp.adherenceLog[prevDate] === 'yes'
                            ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]'
                            : 'bg-[var(--bg)] border-[var(--border)]'
                        }`}
                      >
                        ✓ 達成
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAdherence('no')}
                        className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                          activeExp.adherenceLog[prevDate] === 'no'
                            ? 'bg-[var(--warning)] text-[var(--primary-fg)] border-[var(--warning)]'
                            : 'bg-[var(--bg)] border-[var(--border)]'
                        }`}
                      >
                        破戒
                      </button>
                    </div>
                  </div>
                )}

                <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setHooperOpen((v) => !v)}
                    className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <strong className="text-sm">每日專業微評估（Hooper ＋ 活動綁定 sRPE ＋ 昨夜 T-1）</strong>
                      <span className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                        {latestRec.hooper ? `${latestRec.hooper.total}/28 · ${latestRec.hooper.writtenBy}` : '尚未打卡'}
                      </span>
                    </div>
                    <span className="text-xs text-[var(--primary)] font-medium">{hooperOpen ? '收折 ▲' : '展開打卡 ▾'}</span>
                  </button>

                  {hooperOpen && (
                    <div className="px-4 pb-4 pt-2 border-t border-[var(--border)] space-y-4 text-xs">
                      {/* 7-tap Hooper */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {(
                          [
                            ['sleep', '昨夜睡眠感受', '1 睡極飽', '7 睡極差'],
                            ['stress', '心理壓力感受', '1 極放鬆', '7 極高壓'],
                            ['fatigue', '身體整體疲勞', '1 充沛', '7 極疲憊'],
                            ['doms', '肌肉痠痛 DOMS', '1 無痠痛', '7 劇痛'],
                          ] as const
                        ).map(([key, label, lo, hi]) => (
                          <div key={key} className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
                            <div className="flex justify-between">
                              <strong>{label}</strong>
                              <span className="text-[var(--muted)]">{lo} ↔ {hi}</span>
                            </div>
                            <div className="grid grid-cols-7 gap-1">
                              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  onClick={() => setHooper((prev) => ({ ...prev, [key]: n }))}
                                  className={`h-10 rounded-lg font-mono font-semibold border cursor-pointer ${
                                    hooper[key] === n
                                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]'
                                      : 'bg-[var(--card)] border-[var(--border)]'
                                  }`}
                                >
                                  {n}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                        <strong>主客觀對照：</strong>
                        <span className="text-[var(--muted)]">{bundle.readiness.divergence.message}</span>
                      </div>

                      {/* T-1 Behavior Tags */}
                      <div className="space-y-2">
                        <div className="font-semibold">昨夜行為回溯（歸屬昨日 {prevDate} · 影響今早恢復）</div>
                        <div className="flex flex-wrap gap-2">
                          {bundle.profile.customTags.map((tag) => {
                            const active = selectedTags.includes(tag);
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() =>
                                  setSelectedTags((prev) =>
                                    prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                                  )
                                }
                                className={`px-3 py-2 rounded-full border cursor-pointer min-h-[36px] ${
                                  active
                                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]'
                                    : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border)]'
                                }`}
                              >
                                #{tag}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleSaveHooper}
                          className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
                        >
                          儲存 Hooper 與昨夜標籤
                        </button>
                      </div>

                      {/* Activity-Bound sRPE & Joint Pain Form */}
                      <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong>活動綁定 sRPE（完整 0–10 · 支援一日多練）</strong>
                          {activeWorkout && (
                            <span className="font-mono text-[var(--primary)] font-semibold tabular-nums">
                              負荷 = {srpe * activeWorkout.durationMinutes} AU
                            </span>
                          )}
                        </div>

                        {recentWorkouts.length > 0 && activeWorkout ? (
                          <>
                            <div className="flex flex-wrap gap-1.5">
                              {recentWorkouts.map((w) => (
                                <button
                                  key={w.id}
                                  type="button"
                                  onClick={() => setSelectedActivityId(w.id)}
                                  className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                                    activeWorkout.id === w.id
                                      ? 'bg-[var(--secondary)] text-[var(--secondary-fg)] border-[var(--primary)] font-medium'
                                      : 'bg-[var(--card)] border-[var(--border)] text-[var(--muted)]'
                                  }`}
                                >
                                  {w.date.slice(5)} · {w.name} ({w.durationMinutes}m)
                                </button>
                              ))}
                            </div>

                            <div className="grid grid-cols-11 gap-1">
                              {Array.from({ length: 11 }, (_, n) => (
                                <button
                                  key={n}
                                  type="button"
                                  onClick={() => setSrpe(n)}
                                  className={`h-9 rounded font-mono border cursor-pointer ${
                                    srpe === n
                                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)] font-bold'
                                      : 'bg-[var(--card)] border-[var(--border)]'
                                  }`}
                                >
                                  {n}
                                </button>
                              ))}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <label className="flex items-center gap-2 cursor-pointer text-[var(--muted)]">
                                <input
                                  type="checkbox"
                                  checked={hasPain}
                                  onChange={(e) => setHasPain(e.target.checked)}
                                />
                                <span>記錄關節／肌肉刺痛（區分正常 DOMS 與受傷前兆）</span>
                              </label>
                              <button
                                type="button"
                                onClick={handleSaveWorkoutSrpe}
                                className="px-3.5 py-1.5 rounded-lg bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium cursor-pointer"
                              >
                                {workoutSavedMsg ? '已寫入活動負荷 ✓' : '儲存此活動 sRPE'}
                              </button>
                            </div>

                            {hasPain && (
                              <div className="grid grid-cols-2 gap-2 pt-1">
                                <input
                                  type="text"
                                  placeholder="刺痛部位（例如：左膝外側、右肩前側）"
                                  value={painLocation}
                                  onChange={(e) => setPainLocation(e.target.value)}
                                  className="px-2.5 py-1.5 rounded-lg bg-[var(--card)] border border-[var(--border)]"
                                />
                                <label className="flex items-center gap-2">
                                  <span>程度 {painSeverity}/10</span>
                                  <input
                                    type="range"
                                    min={1}
                                    max={10}
                                    value={painSeverity}
                                    onChange={(e) => setPainSeverity(Number(e.target.value))}
                                    className="flex-1"
                                  />
                                </label>
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="text-[var(--muted)]">近兩日尚未同步到 Garmin 運動紀錄（休息日）。</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Layer 3: Corrected Quadrant Chart */}
              <div className="order-3 lg:order-1 lg:col-span-5">
                <QuadrantChart
                  series={bundle.hrvSeries}
                  onOpenInfo={(title, body) => setInfoSheet({ title, body })}
                />
              </div>
            </div>

            {/* Layer 4: 6 Core KPI Cards with 14d Sparklines */}
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
              {kpiCards.map((c) => (
                <div
                  key={c.id}
                  onClick={() => {
                    setTrendSub(c.subTarget);
                    setTab('trends');
                  }}
                  className="bg-[var(--card)] border border-[var(--border)] hover:border-[var(--primary)] rounded-xl p-3 sm:p-4 flex flex-col justify-between gap-1.5 cursor-pointer transition"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium text-[var(--muted)] truncate">{c.title}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInfoSheet({ title: c.title, body: c.info });
                      }}
                      className="w-7 h-7 rounded-full border border-[var(--border)] text-xs text-[var(--muted)] cursor-pointer shrink-0"
                    >
                      ?
                    </button>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-1">
                    <div className="flex items-baseline gap-1">
                      <span className="text-xl sm:text-2xl font-bold tabular-nums">{c.value}</span>
                      <span className="text-xs text-[var(--muted)]">{c.unit}</span>
                    </div>
                    <span className="text-xs px-1.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                      {c.badge}
                    </span>
                  </div>
                  {labMode && <div className="text-xs text-[var(--muted)] truncate">{c.sub}</div>}
                  <Sparkline
                    values={c.spark}
                    bandLow={c.bandLow}
                    bandHigh={c.bandHigh}
                    color={c.color}
                    label={c.title}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 2: ANALYTICS */}
        {tab === 'trends' && (
          <AnalyticsView
            bundle={bundle}
            subView={trendSub}
            onChangeSubView={setTrendSub}
            onSaveBodyPulse={handleSaveBodyPulse}
          />
        )}

        {/* TAB 3: AGENT HUB */}
        {tab === 'agent' && (
          <AgentHub
            bundle={bundle}
            onSaveManualReview={async ({ protocol, sourceAgent, title, summary }) => {
              await postRemoteIfConfigured('/api/review', {
                date: latestRec.date,
                protocol,
                sourceAgent,
                title,
                summary,
              });
              refreshLocal((d) => {
                d.reviews.unshift({
                  id: `rev-${Date.now()}`,
                  date: latestRec.date,
                  protocol: protocol as ExpertProtocolId,
                  sourceAgent: sourceAgent as AgentSource,
                  title,
                  summary,
                  actionItems: [],
                  activeConstraints: [],
                  redFlags: [],
                  createdAt: new Date().toISOString(),
                });
              });
            }}
            onUndoAudit={async (auditId) => {
              await postRemoteIfConfigured(`/api/audit/${auditId}/undo`, {});
              refreshLocal((d) => {
                const a = d.auditLogs.find((x) => x.id === auditId);
                if (a) a.undone = true;
              });
            }}
          />
        )}

        {/* TAB 4: LOGBOOK */}
        {tab === 'logbook' && (
          <LogbookView
            bundle={bundle}
            onUpdateProfile={async (patch: Partial<PhysiologyProfile>) => {
              await postRemoteIfConfigured('/api/profile', patch, 'PUT');
              refreshLocal((d) => {
                d.profile = { ...d.profile, ...patch };
              });
            }}
            onTriggerBackfill={() => handleSync(90)}
            onServerReconnected={loadInitial}
            onLogHealthEvent={handleLogHealthEvent}
            onMarkUnworn={handleMarkUnworn}
            onRetroSaveCheckin={async ({ morningDate, hooper: h, behaviorDate, tags }) => {
              const behaviors = tags.map((tag) => ({ behaviorDate, tag }));
              await postRemoteIfConfigured('/api/checkin', {
                morningDate,
                hooper: h,
                behaviors,
                writtenBy: 'web_ui',
              });
              refreshLocal((d) => {
                const rec = d.records.find((r) => r.date === morningDate);
                if (!rec) return;
                const now = new Date().toISOString();
                rec.hooper = {
                  morningDate,
                  ...h,
                  total: h.sleep + h.stress + h.fatigue + h.doms,
                  writtenBy: 'web_ui',
                  updatedAt: now,
                  version: (rec.hooper?.version ?? 0) + 1,
                };
                rec.behaviors = behaviors.map((b, i) => ({
                  id: `beh-retro-${Date.now()}-${i}`,
                  behaviorDate: b.behaviorDate,
                  tag: b.tag,
                  writtenBy: 'web_ui',
                  updatedAt: now,
                }));
              });
            }}
          />
        )}
      </div>

      {/* Fixed Mobile Bottom 4-Tab Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-[var(--card)] border-t border-[var(--border)] px-2 py-1.5 grid grid-cols-4 gap-1 z-40">
        {(
          [
            ['today', '●', '今日'],
            ['trends', '∿', '趨勢'],
            ['agent', '✦', 'AI 顧問'],
            ['logbook', '▦', '月曆'],
          ] as Array<[TabId, string, string]>
        ).map(([id, icon, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex flex-col items-center justify-center py-1.5 rounded-lg text-xs cursor-pointer min-h-[48px] ${
              tab === id ? 'bg-[var(--secondary)] text-[var(--secondary-fg)] font-semibold' : 'text-[var(--muted)]'
            }`}
          >
            <span>{icon}</span>
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Bottom Sheet / Modal for ? Scientific Explanations */}
      {infoSheet && (
        <div
          onClick={() => setInfoSheet(null)}
          className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{infoSheet.title}</h3>
              <button type="button" onClick={() => setInfoSheet(null)} className="px-2.5 py-1 rounded border border-[var(--border)] cursor-pointer">
                關閉
              </button>
            </div>
            <p className="text-[var(--muted)] whitespace-pre-line leading-relaxed">{infoSheet.body}</p>
          </div>
        </div>
      )}

      {/* 409 Optimistic Concurrency Conflict Merge Modal */}
      {conflictModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-lg bg-[var(--card)] border border-[var(--warning)] rounded-t-2xl sm:rounded-2xl p-5 space-y-3.5 text-xs">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[var(--warning)]">
                ⚠ 偵測到多端寫入版本衝突（HTTP 409）
              </h3>
              <p className="text-[var(--muted)] leading-relaxed">
                {conflictModal.payload.morningDate} 的主觀紀錄已被{' '}
                <strong>{conflictModal.payload.remoteHooper.writtenBy}</strong> 更新至{' '}
                <code className="font-mono">v{conflictModal.payload.remoteVersion}</code>
                （你編輯中的是 <code className="font-mono">v{conflictModal.payload.expectedVersion}</code>）。
                為避免靜默覆寫，請選擇合併方式：
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-1">
                <div className="font-semibold text-[var(--muted)]">
                  遠端版本 ({conflictModal.payload.remoteHooper.writtenBy})
                </div>
                <div className="font-mono">
                  睡 {conflictModal.payload.remoteHooper.sleep} · 壓 {conflictModal.payload.remoteHooper.stress} · 疲{' '}
                  {conflictModal.payload.remoteHooper.fatigue} · 痠 {conflictModal.payload.remoteHooper.doms}（總{' '}
                  {conflictModal.payload.remoteHooper.total}/28）
                </div>
                {conflictModal.payload.remoteHooper.note && (
                  <div className="text-[var(--muted)] truncate">備註：{conflictModal.payload.remoteHooper.note}</div>
                )}
                <div className="text-[var(--muted)]">
                  標籤：{conflictModal.payload.remoteBehaviors.map((b) => `#${b.tag}`).join(' ') || '無'}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--primary)] space-y-1">
                <div className="font-semibold text-[var(--primary)]">你目前編輯的版本</div>
                <div className="font-mono">
                  睡 {conflictModal.localHooper.sleep} · 壓 {conflictModal.localHooper.stress} · 疲{' '}
                  {conflictModal.localHooper.fatigue} · 痠 {conflictModal.localHooper.doms}（總{' '}
                  {conflictModal.localHooper.sleep +
                    conflictModal.localHooper.stress +
                    conflictModal.localHooper.fatigue +
                    conflictModal.localHooper.doms}
                  /28）
                </div>
                <div className="text-[var(--muted)]">
                  標籤：{conflictModal.localBehaviors.map((b) => `#${b.tag}`).join(' ') || '無'}
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={() => resolveConflict('smart_merge')}
                className="flex-1 py-2.5 px-3 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
              >
                智慧合併（保留遠端備註/標籤＋套用我的分數）
              </button>
              <button
                type="button"
                onClick={() => resolveConflict('overwrite')}
                className="py-2.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-medium cursor-pointer"
              >
                以我的版本覆蓋
              </button>
              <button
                type="button"
                onClick={() => resolveConflict('reload')}
                className="py-2.5 px-3 rounded-lg text-[var(--muted)] cursor-pointer"
              >
                載入遠端
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
