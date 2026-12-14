import { useEffect, useState } from 'react';
import {
  formatPaceMinSec,
  getTodayInTimezone,
  isEffectiveValidNight,
  shiftIsoDate,
  type AgentSource,
  type ExpertProtocolId,
  type HealthEvent,
  type PhysiologyProfile,
  type WorkoutSummary,
} from '@venu4/shared';
import {
  buildLocalBundle,
  clearServerConfig,
  fetchDashboard,
  flushDriveSyncQueue,
  isRemoteConfigured,
  postCheckinWithConflictHandling,
  postRemote,
  type CheckinConflictPayload,
  type DashboardBundle,
} from './api';
import { AgentHub } from './components/AgentHub';
import { AnalyticsView, type AnalyticsSubView } from './components/AnalyticsView';
import { ConflictModal } from './components/ConflictModal';
import { LogbookView } from './components/LogbookView';
import { QuadrantChart } from './components/QuadrantChart';
import { Sparkline } from './components/Sparkline';

type TabId = 'today' | 'trends' | 'agent' | 'logbook';

const STRENGTH_MUSCLE_GROUPS = ['下肢', '胸/推', '背/拉', '肩/手臂', '核心'] as const;

export default function App() {
  const [bundle, setBundle] = useState<DashboardBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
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

  // Local Hooper + Activity-bound sRPE + Strength Metadata + Joint Pain state
  const [hooper, setHooper] = useState({ sleep: 3, stress: 4, fatigue: 3, doms: 3 });
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedActivityId, setSelectedActivityId] = useState<string>('');
  const [srpe, setSrpe] = useState(6);
  const [muscleGroups, setMuscleGroups] = useState<string[]>([]);
  const [rir, setRir] = useState<number>(2);
  const [totalSetsInput, setTotalSetsInput] = useState<string>('');
  const [hasPain, setHasPain] = useState(false);
  const [painLocation, setPainLocation] = useState('');
  const [painSeverity, setPainSeverity] = useState(3);
  const [workoutSavedMsg, setWorkoutSavedMsg] = useState(false);

  const hydrateWorkoutForm = (w: WorkoutSummary, data: DashboardBundle) => {
    setSelectedActivityId(w.id);
    const existingCtx = data.records
      .slice(-3)
      .flatMap((r) => r.workoutContexts)
      .find((c) => c.activityId === w.id);
    if (existingCtx) {
      setSrpe(existingCtx.srpe);
      setMuscleGroups(existingCtx.muscleGroups ?? []);
      setRir(existingCtx.rir ?? 2);
      setTotalSetsInput(
        existingCtx.totalSets !== undefined
          ? String(existingCtx.totalSets)
          : w.totalSets !== undefined
            ? String(w.totalSets)
            : ''
      );
      setHasPain(Boolean(existingCtx.painFlag));
      setPainLocation(existingCtx.painFlag?.location ?? '');
      setPainSeverity(existingCtx.painFlag?.severity ?? 3);
    } else {
      setSrpe(w.type === 'badminton' ? 7 : w.type === 'strength' ? 7 : 5);
      setMuscleGroups([]);
      setRir(2);
      setTotalSetsInput(w.totalSets !== undefined ? String(w.totalSets) : '');
      setHasPain(false);
      setPainLocation('');
      setPainSeverity(3);
    }
  };

  const hydrateUiFromBundle = (data: DashboardBundle) => {
    setBundle(data);
    setLoadError(null);
    const latest = data.records[data.records.length - 1];
    if (latest?.hooper) {
      setHooper({
        sleep: latest.hooper.sleep,
        stress: latest.hooper.stress,
        fatigue: latest.hooper.fatigue,
        doms: latest.hooper.doms,
      });
    }
    setSelectedTags(latest?.behaviors.map((b) => b.tag) ?? []);
    const recentWorkouts = data.records
      .slice(-3)
      .reverse()
      .flatMap((r) => r.garmin.workouts);
    const firstPending = data.sportBreakdown?.pendingSrpeWorkouts[0];
    const targetWorkout =
      (firstPending && recentWorkouts.find((w) => w.id === firstPending.activityId)) ??
      recentWorkouts[0];
    if (targetWorkout) {
      hydrateWorkoutForm(targetWorkout, data);
    }
  };

  const loadInitial = async () => {
    setApiError(null);
    try {
      const data = await fetchDashboard();
      hydrateUiFromBundle(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '無法載入遠端健康資料庫');
    }
  };

  useEffect(() => {
    loadInitial();
  }, []);

  // Honest connection error screen (NEVER silently serves fake demo data when configured to a real Worker!)
  if (!bundle && loadError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[var(--card)] border border-[var(--error)] rounded-2xl p-6 space-y-4 text-xs">
          <h1 className="text-base font-semibold text-[var(--error)]">無法連線至你的個人健康伺服器</h1>
          <p className="text-[var(--muted)] leading-relaxed">{loadError}</p>
          <p className="text-[var(--muted)] leading-relaxed">
            為避免誤把示範假資料當成你的真實生理數據，系統已拒絕自動切換至示範模式。請檢查網路、Worker 網址或 API Access Token。
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={loadInitial}
              className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
            >
              重新連線
            </button>
            <button
              type="button"
              onClick={() => {
                clearServerConfig();
                setLoadError(null);
                loadInitial();
              }}
              className="px-3.5 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] cursor-pointer"
            >
              清除設定並檢視示範模式
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[var(--muted)]">
        載入 Venu 4 Health Lab 分析引擎...
      </div>
    );
  }

  const todayLocal = getTodayInTimezone(bundle.profile.timezone);
  const latestRec = bundle.records[bundle.records.length - 1] ?? null;
  const activeMorningDate = latestRec?.date ?? todayLocal;
  const prevDate = shiftIsoDate(activeMorningDate, -1);
  const prevRec = bundle.records.find((r) => r.date === prevDate) ?? bundle.records[bundle.records.length - 2];
  const latestHrv = bundle.hrvSeries[bundle.hrvSeries.length - 1] ?? null;
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1] ?? null;
  const activeExp = bundle.experiments.find((e) => e.status === 'active');

  const recent3Records = bundle.records.slice(-3);
  const recentWorkouts = [...recent3Records].reverse().flatMap((r) => r.garmin.workouts);
  const loggedWorkoutIds = new Set(
    recent3Records.flatMap((r) => r.workoutContexts.map((c) => c.activityId))
  );
  const activeWorkout =
    recentWorkouts.find((w) => w.id === selectedActivityId) ?? recentWorkouts[0] ?? null;

  const daysUntilKeyExpiry = bundle.profile.garminKeyExpiresAt
    ? Math.ceil(
        (new Date(bundle.profile.garminKeyExpiresAt + 'T00:00:00Z').getTime() - Date.now()) /
          (1000 * 3600 * 24)
      )
    : null;

  /** Only used in explicit local demo mode; real server mode always reloads server truth! */
  const refreshDemoLocal = (mutator: (draft: DashboardBundle) => void) => {
    const cloned = structuredClone(bundle);
    mutator(cloned);
    setBundle(
      buildLocalBundle(
        {
          profile: cloned.profile,
          records: cloned.records,
          healthEvents: cloned.healthEvents,
          reviews: cloned.reviews,
          experiments: cloned.experiments,
          auditLogs: cloned.auditLogs,
          syncStatus: cloned.syncStatus,
        },
        cloned.storageMode
      )
    );
  };

  const runServerOrDemo = async (
    remoteFn: () => Promise<{ localDemo: boolean }>,
    demoMutator: (draft: DashboardBundle) => void
  ) => {
    setApiError(null);
    try {
      const res = await remoteFn();
      if (res.localDemo) {
        refreshDemoLocal(demoMutator);
      } else {
        const fresh = await fetchDashboard();
        hydrateUiFromBundle(fresh);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '操作寫入失敗，未儲存至伺服器');
      throw err;
    }
  };

  const handleSync = async (days = 3) => {
    setSyncing(true);
    setApiError(null);
    try {
      const res = await postRemote('/api/sync', { days });
      if (!res.localDemo) {
        const next = await fetchDashboard();
        hydrateUiFromBundle(next);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Garmin 同步失敗');
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveHooper = async () => {
    setApiError(null);
    const behaviors = selectedTags.map((tag) => ({ behaviorDate: prevDate, tag }));
    try {
      const res = await postCheckinWithConflictHandling({
        morningDate: activeMorningDate,
        hooper,
        behaviors,
        replaceBehaviors: true,
        writtenBy: 'web_ui',
        expectedVersion: latestRec?.hooper?.version,
      });

      if (res.status === 'conflict') {
        setConflictModal({
          payload: res.payload,
          localHooper: { ...hooper },
          localBehaviors: behaviors,
        });
        return;
      }

      if (res.status === 'local_demo' && latestRec) {
        refreshDemoLocal((d) => {
          const rec = d.records[d.records.length - 1]!;
          const now = new Date().toISOString();
          rec.hooper = {
            morningDate: rec.date,
            ...hooper,
            total: hooper.sleep + hooper.stress + hooper.fatigue + hooper.doms,
            writtenBy: 'web_ui',
            updatedAt: now,
            version: (rec.hooper?.version ?? 0) + 1,
          };
          rec.behaviors = behaviors.map((b, i) => ({
            id: `beh-${Date.now()}-${i}`,
            behaviorDate: b.behaviorDate,
            tag: b.tag,
            writtenBy: 'web_ui',
            updatedAt: now,
          }));
        });
      } else {
        const fresh = await fetchDashboard();
        hydrateUiFromBundle(fresh);
      }
      setHooperOpen(false);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '儲存 Hooper 失敗');
    }
  };

  const resolveConflict = async (mode: 'smart_merge' | 'overwrite' | 'reload') => {
    if (!conflictModal) return;
    setApiError(null);
    if (mode === 'reload') {
      setConflictModal(null);
      setHooperOpen(false);
      await loadInitial();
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
      mode === 'smart_merge' ? { ...localHooper, note: payload.remoteHooper.note } : localHooper;

    try {
      await postCheckinWithConflictHandling({
        morningDate: payload.morningDate,
        hooper: mergedHooper,
        behaviors: mergedBehaviors,
        replaceBehaviors: true,
        writtenBy: 'web_ui',
        forceOverwrite: true,
      });
      const fresh = await fetchDashboard();
      hydrateUiFromBundle(fresh);
      setConflictModal(null);
      setHooperOpen(false);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '衝突合併寫入失敗');
    }
  };

  const handleSaveWorkoutSrpe = async () => {
    if (!activeWorkout) return;
    const modality: 'strength' | 'aerobic' | 'racket' | 'mixed' =
      activeWorkout.type === 'strength'
        ? 'strength'
        : activeWorkout.type === 'badminton'
          ? 'racket'
          : activeWorkout.isAerobicEndurance
            ? 'aerobic'
            : 'mixed';
    const parsedSets =
      modality === 'strength' && totalSetsInput.trim()
        ? Math.max(1, Math.min(200, Math.round(Number(totalSetsInput))))
        : undefined;
    const validSets = parsedSets && Number.isFinite(parsedSets) ? parsedSets : undefined;
    const strengthMeta =
      modality === 'strength'
        ? {
            muscleGroups: muscleGroups.length > 0 ? muscleGroups : undefined,
            rir,
            totalSets: validSets,
          }
        : {};
    const painFlag =
      hasPain && painLocation.trim()
        ? { location: painLocation.trim(), severity: painSeverity }
        : undefined;

    await runServerOrDemo(
      () =>
        postRemote('/api/workout-context', {
          activityId: activeWorkout.id,
          date: activeWorkout.date,
          durationMinutes: activeWorkout.durationMinutes,
          srpe,
          modality,
          ...strengthMeta,
          painFlag,
        }),
      (d) => {
        const rec = d.records.find((r) => r.date === activeWorkout.date);
        if (!rec) return;
        const entry = {
          activityId: activeWorkout.id,
          date: activeWorkout.date,
          durationMinutes: activeWorkout.durationMinutes,
          srpe,
          modality,
          ...strengthMeta,
          painFlag,
          writtenBy: 'web_ui' as const,
          updatedAt: new Date().toISOString(),
        };
        const idx = rec.workoutContexts.findIndex((c) => c.activityId === activeWorkout.id);
        if (idx >= 0) rec.workoutContexts[idx] = entry;
        else rec.workoutContexts.push(entry);
      }
    );
    setWorkoutSavedMsg(true);
    setTimeout(() => setWorkoutSavedMsg(false), 1600);
  };

  const handleMarkUnworn = async (date: string) => {
    await runServerOrDemo(
      () => postRemote('/api/mark-unworn', { date, unworn: true }),
      (d) => {
        const rec = d.records.find((r) => r.date === date);
        if (!rec) return;
        rec.dayFlags = {
          unworn: true,
          baselineExcluded: true,
          exclusionReason: '使用者標記昨夜未配戴',
          writtenBy: 'web_ui',
          updatedAt: new Date().toISOString(),
        };
      }
    );
  };

  const handleLogHealthEvent = async (event: Omit<HealthEvent, 'id' | 'updatedAt' | 'writtenBy'>) => {
    await runServerOrDemo(
      () => postRemote('/api/health-event', event),
      (d) => {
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
              r.dayFlags = {
                ...(r.dayFlags ?? { writtenBy: 'web_ui', updatedAt: now }),
                baselineExcluded: true,
                exclusionReason: `${event.eventType}: ${event.note ?? '健康事件排除'}`,
                writtenBy: 'web_ui',
                updatedAt: now,
              };
            }
          }
        }
      }
    );
  };

  const handleSaveBodyPulse = async (pulse: {
    date: string;
    waistCm?: number;
    bodyFatPct?: number;
    proteinHit: boolean;
    hydrationOk: boolean;
    creatineActive: boolean;
  }) => {
    await runServerOrDemo(
      () => postRemote('/api/body-pulse', pulse),
      (d) => {
        const rec = d.records.find((r) => r.date === pulse.date);
        if (!rec) return;
        rec.bodyPulse = {
          ...rec.bodyPulse,
          ...pulse,
          writtenBy: 'web_ui',
          updatedAt: new Date().toISOString(),
        };
      }
    );
  };

  const handleAdherence = async (adhered: 'yes' | 'no') => {
    if (!activeExp) return;
    await runServerOrDemo(
      () =>
        postRemote('/api/experiment/adherence', {
          experimentId: activeExp.id,
          adherenceDate: prevDate,
          adhered,
        }),
      (d) => {
        const exp = d.experiments.find((e) => e.id === activeExp.id);
        if (exp) exp.adherenceLog[prevDate] = adhered;
      }
    );
  };

  const lightBadge = {
    green: { label: '🟢 綠燈 · 正適應可推進', cls: 'text-[var(--success)]' },
    yellow: { label: '🟡 黃燈 · 維持與降階 20%', cls: 'text-[var(--warning)]' },
    red: { label: '🔴 紅燈 · 優先恢復／紅旗否決', cls: 'text-[var(--error)]' },
    calibrating: { label: '🔵 基線校準期（<28d）', cls: 'text-[var(--primary)]' },
    partial_missing: { label: '○ 昨夜未戴錶（部分估算）', cls: 'text-[var(--muted)]' },
  }[bundle.readiness.light];

  const storageLabel =
    bundle.storageMode === 'google_drive_do'
      ? 'Google Drive ＋ 單寫者同步已連線'
      : bundle.storageMode === 'google_drive'
        ? 'Google Drive 已連線'
        : isRemoteConfigured()
          ? 'Worker 已連線（待設 Drive）'
          : '本地示範模式';

  const last14Hrv = bundle.hrvSeries.slice(-14);
  const last14Rec = bundle.records.slice(-14);
  const last14Srpe = bundle.srpeTrack.slice(-14);
  const validLatest = latestRec ? isEffectiveValidNight(latestRec) : false;

  const kpiCards = [
    {
      id: 'hrv',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '夜間 ln(rMSSD)',
      value: latestHrv?.hrvMs && validLatest ? `${latestHrv.hrvMs}` : '—',
      unit: 'ms',
      badge: `7d ${latestHrv?.rolling7dMs?.toFixed(0) ?? '—'}ms`,
      sub: `CV% ${latestHrv?.cv7dPct?.toFixed(1) ?? '—'}% · SWC ${latestHrv?.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv?.swcHighMs?.toFixed(0) ?? '—'}`,
      info: '全面以自然對數 ln(rMSSD) 計算 60d SWC (±0.5 SD) 與 7d CV%（常態 2–8%）；僅 7d 均線或連續 ≥2 日跌破才觸發降階。',
      spark: last14Hrv.map((h) => h.hrvMs),
      bandLow: latestHrv?.swcLowMs ?? null,
      bandHigh: latestHrv?.swcHighMs ?? null,
      color: 'var(--chart-1)',
    },
    {
      id: 'rhr',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '靜息心率 RHR',
      value: latestHrv?.rhr && validLatest ? `${latestHrv.rhr}` : '—',
      unit: 'bpm',
      badge:
        latestHrv?.rhrZScore !== null && latestHrv?.rhrZScore !== undefined
          ? `Z ${latestHrv.rhrZScore >= 0 ? '+' : ''}${latestHrv.rhrZScore.toFixed(1)}`
          : '校準',
      sub: `60d 基線 ${latestHrv?.rhrBaseline60dMean?.toFixed(1) ?? '—'} bpm`,
      info: '若連續 ≥2 日高於基線 ≥+5 bpm 且 HRV Z ≤ -1.5，觸發感染預警紅旗 Veto。',
      spark: last14Hrv.map((h) => h.rhr),
      bandLow: latestHrv?.rhrBaseline60dMean ? latestHrv.rhrBaseline60dMean - 1.5 : null,
      bandHigh: latestHrv?.rhrBaseline60dMean ? latestHrv.rhrBaseline60dMean + 1.5 : null,
      color: 'var(--chart-2)',
    },
    {
      id: 'sleep',
      subTarget: 'sleep' as AnalyticsSubView,
      title: '睡眠與節律 (Tier-1)',
      value:
        latestRec?.garmin.sleep.totalMinutes && validLatest
          ? `${Math.floor(latestRec.garmin.sleep.totalMinutes / 60)}h ${latestRec.garmin.sleep.totalMinutes % 60}m`
          : '—',
      unit: '',
      badge: `債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`,
      sub: `Mid-sleep SD ±${bundle.sleep.tier1.midSleepSdMinutes14d ?? '—'}m`,
      info: '以總睡眠時間（TST）、非對稱滾動睡眠債與晝夜節律為 Tier-1 核心；光學 Deep/REM% 為 Tier-2 僅參考。',
      spark: last14Rec.map((r) =>
        isEffectiveValidNight(r) && r.garmin.sleep.totalMinutes ? r.garmin.sleep.totalMinutes / 60 : null
      ),
      bandLow: (bundle.profile.sleepTargetMinutes - 30) / 60,
      bandHigh: (bundle.profile.sleepTargetMinutes + 30) / 60,
      color: 'var(--chart-3)',
    },
    {
      id: 'srpe',
      subTarget: 'pmc' as AnalyticsSubView,
      title: '全身負荷 sRPE-TL',
      value: latestSrpe?.uncoupledAcwr !== null && latestSrpe?.uncoupledAcwr !== undefined ? latestSrpe.uncoupledAcwr.toFixed(2) : '護欄',
      unit: 'ACWR',
      badge: `${latestSrpe?.weeklyTotalAu ?? 0} AU`,
      sub: latestSrpe?.acwrGuardedReason ?? 'Uncoupled 安全帶 0.8–1.3',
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
      value: latestRec?.garmin.stress.nightAvg !== null && latestRec?.garmin.stress.nightAvg !== undefined && validLatest ? `${latestRec.garmin.stress.nightAvg}` : '—',
      unit: '夜均',
      badge: `BB +${latestRec?.garmin.bodyBattery.charged ?? '—'}`,
      sub: `14d 夜間均壓 ${bundle.sleep.tier1.avgNightStress14d ?? '—'}`,
      info: '搭配昨夜行為回溯（T-1）計算相對 28 天滾動基線殘差之 T+1 影響矩陣。',
      spark: last14Rec.map((r) => (isEffectiveValidNight(r) ? r.garmin.stress.nightAvg : null)),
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
                {storageLabel} · {activeMorningDate}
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

        {/* Honest Error / Drive Sync Queue / Key Expiry / Red Flag Banners */}
        {apiError && (
          <div className="rounded-xl p-3 border border-[var(--error)] bg-[var(--card)] text-xs flex items-center justify-between gap-2">
            <span className="text-[var(--error)]">
              <strong>✕ 伺服器操作失敗：</strong>
              {apiError}
            </span>
            <button
              type="button"
              onClick={() => setApiError(null)}
              className="px-2 py-1 rounded border border-[var(--border)] cursor-pointer shrink-0"
            >
              關閉
            </button>
          </div>
        )}

        {bundle.syncStatus?.lastDriveError && (
          <div className="rounded-xl p-3 border border-[var(--warning)] bg-[var(--card)] text-xs flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong className="text-[var(--warning)]">
                ⚠ Google Drive 同步暫停（佇列暫存 {bundle.syncStatus.pendingDriveSyncCount ?? 1} 筆，資料安全未遺失）：
              </strong>{' '}
              {bundle.syncStatus.lastDriveError}
            </span>
            <button
              type="button"
              onClick={async () => {
                try {
                  await flushDriveSyncQueue();
                  await loadInitial();
                } catch (err) {
                  setApiError(err instanceof Error ? err.message : '補推失敗');
                }
              }}
              className="px-2.5 py-1 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] cursor-pointer"
            >
              立即補推
            </button>
          </div>
        )}

        {daysUntilKeyExpiry !== null && daysUntilKeyExpiry <= 14 && (
          <div className="rounded-xl p-3 border border-[var(--warning)] bg-[var(--card)] text-xs flex items-center justify-between gap-2">
            <span>
              <strong className="text-[var(--warning)]">
                ⚠ Garmin Personal API Key 將於 {daysUntilKeyExpiry} 天後到期
              </strong>
              ，請儘早更新避免排程中斷。
            </span>
            <button
              type="button"
              onClick={() => setTab('logbook')}
              className="px-2.5 py-1 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] cursor-pointer"
            >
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
                tab === id
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  : 'text-[var(--muted)] hover:bg-[var(--secondary)]'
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
                      {latestRec && validLatest && (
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
                  {bundle.records.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => handleSync(7)}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
                    >
                      開始首次 7 天 Garmin 同步 →
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTab('agent')}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
                    >
                      開啟晨間專家 Prompt →
                    </button>
                  )}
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

                {bundle.sportBreakdown?.lowerBodyOverlapWarning && (
                  <div className="p-3 rounded-xl bg-[var(--warning)]/10 border border-[var(--warning)] text-xs text-[var(--fg)]">
                    <strong>⚠ 下肢負荷重疊提醒：</strong>
                    <span>{bundle.sportBreakdown.lowerBodyOverlapWarning}</span>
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
                        {latestRec?.hooper ? `${latestRec.hooper.total}/28 · ${latestRec.hooper.writtenBy}` : '尚未打卡'}
                      </span>
                      {bundle.sportBreakdown && bundle.sportBreakdown.pendingSrpeWorkouts.length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-[var(--warning)]/15 text-[var(--warning)] font-semibold tabular-nums">
                          ⚡ 尚有 {bundle.sportBreakdown.pendingSrpeWorkouts.length} 筆運動未補填 sRPE
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-[var(--primary)] font-medium">{hooperOpen ? '收折 ▲' : '展開打卡 ▾'}</span>
                  </button>

                  {hooperOpen && (
                    <div className="px-4 pb-4 pt-2 border-t border-[var(--border)] space-y-4 text-xs">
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

                      <div className="space-y-2">
                        <div className="font-semibold">昨夜行為回溯（歸屬昨日 {prevDate} · 支援點選新增與取消）</div>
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

                      {/* Activity-Bound sRPE, Tri-Sport Metadata & Joint Pain Form */}
                      <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong>活動綁定 sRPE（完整 0–10 · 跑步 / 羽球 / 重訓）</strong>
                          {activeWorkout && (
                            <span className="font-mono text-[var(--primary)] font-semibold tabular-nums">
                              負荷 = {srpe * activeWorkout.durationMinutes} AU
                            </span>
                          )}
                        </div>

                        {recentWorkouts.length > 0 && activeWorkout ? (
                          <>
                            <div className="flex flex-wrap gap-1.5">
                              {recentWorkouts.map((w) => {
                                const isLogged = loggedWorkoutIds.has(w.id);
                                const icon =
                                  w.type === 'running'
                                    ? '🏃'
                                    : w.type === 'badminton'
                                      ? '🏸'
                                      : w.type === 'strength'
                                        ? '🏋️'
                                        : '⚡';
                                return (
                                  <button
                                    key={w.id}
                                    type="button"
                                    onClick={() => hydrateWorkoutForm(w, bundle)}
                                    className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                                      activeWorkout.id === w.id
                                        ? 'bg-[var(--secondary)] text-[var(--secondary-fg)] border-[var(--primary)] font-medium'
                                        : 'bg-[var(--card)] border-[var(--border)] text-[var(--muted)]'
                                    }`}
                                  >
                                    {icon} {w.date.slice(5)} · {w.name} ({w.durationMinutes}m){' '}
                                    <span className={isLogged ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>
                                      {isLogged ? '✓' : '·待填'}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>

                            {/* Quick objective sport telemetry preview for selected workout */}
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)] px-1">
                              {activeWorkout.type === 'running' && (
                                <>
                                  {activeWorkout.distanceMeters && (
                                    <span>距離 {(activeWorkout.distanceMeters / 1000).toFixed(1)} km</span>
                                  )}
                                  {activeWorkout.avgPaceSecPerKm && (
                                    <span>· 均配速 {formatPaceMinSec(activeWorkout.avgPaceSecPerKm)}</span>
                                  )}
                                  {activeWorkout.avgHr && <span>· 均心率 {activeWorkout.avgHr} bpm</span>}
                                  {activeWorkout.aerobicTe !== undefined && (
                                    <span>· 有氧 TE {activeWorkout.aerobicTe}</span>
                                  )}
                                </>
                              )}
                              {activeWorkout.type === 'badminton' && (
                                <>
                                  <span>羽球採 Track A (sRPE) 為主，不汙染純耐力 PMC</span>
                                  {activeWorkout.avgHr && (
                                    <span>
                                      · 心率 {activeWorkout.avgHr}
                                      {activeWorkout.maxHr ? `/${activeWorkout.maxHr}` : ''} bpm
                                    </span>
                                  )}
                                  {activeWorkout.anaerobicTe !== undefined && (
                                    <span>· 無氧 TE {activeWorkout.anaerobicTe}</span>
                                  )}
                                </>
                              )}
                              {activeWorkout.type === 'strength' && (
                                <>
                                  <span>重訓採 Track A (sRPE) ＋ 肌群 / RIR / 組數追蹤</span>
                                  {activeWorkout.totalSets && <span>· 錶計 {activeWorkout.totalSets} 組</span>}
                                  {activeWorkout.avgHr && <span>· 均心率 {activeWorkout.avgHr} bpm</span>}
                                </>
                              )}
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

                            {/* Strength-specific metadata: Muscle Groups, RIR (0-5), Working Sets */}
                            {activeWorkout.type === 'strength' && (
                              <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border)] space-y-2.5">
                                <div className="space-y-1.5">
                                  <div className="font-medium text-[var(--fg)]">重訓肌群（可複選 · 連動 72h 下肢重疊警示）</div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {STRENGTH_MUSCLE_GROUPS.map((mg) => {
                                      const picked = muscleGroups.includes(mg);
                                      return (
                                        <button
                                          key={mg}
                                          type="button"
                                          onClick={() =>
                                            setMuscleGroups((prev) =>
                                              prev.includes(mg) ? prev.filter((x) => x !== mg) : [...prev, mg]
                                            )
                                          }
                                          className={`px-2.5 py-1.5 rounded-full border cursor-pointer ${
                                            picked
                                              ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)] font-medium'
                                              : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border)]'
                                          }`}
                                        >
                                          {mg}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <div className="space-y-1">
                                    <div className="text-[var(--muted)]">保留次數 RIR（0 力竭 ↔ 5 輕鬆）</div>
                                    <div className="grid grid-cols-6 gap-1">
                                      {[0, 1, 2, 3, 4, 5].map((v) => (
                                        <button
                                          key={v}
                                          type="button"
                                          onClick={() => setRir(v)}
                                          className={`h-8 rounded font-mono border cursor-pointer ${
                                            rir === v
                                              ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)] font-bold'
                                              : 'bg-[var(--bg)] border-[var(--border)]'
                                          }`}
                                        >
                                          {v}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  <label className="space-y-1 block">
                                    <span className="text-[var(--muted)] block">有效工作組數（sets）</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={200}
                                      placeholder="例如 18"
                                      value={totalSetsInput}
                                      onChange={(e) => setTotalSetsInput(e.target.value)}
                                      className="w-full h-8 px-2.5 rounded bg-[var(--bg)] border border-[var(--border)] font-mono"
                                    />
                                  </label>
                                </div>
                              </div>
                            )}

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
                          <div className="text-[var(--muted)]">近三日尚未同步到運動紀錄（休息日）。</div>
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
              await runServerOrDemo(
                () =>
                  postRemote('/api/review', {
                    date: activeMorningDate,
                    protocol,
                    sourceAgent,
                    title,
                    summary,
                  }),
                (d) => {
                  d.reviews.unshift({
                    id: `rev-${Date.now()}`,
                    date: activeMorningDate,
                    protocol: protocol as ExpertProtocolId,
                    sourceAgent: sourceAgent as AgentSource,
                    title,
                    summary,
                    actionItems: [],
                    activeConstraints: [],
                    redFlags: [],
                    createdAt: new Date().toISOString(),
                  });
                }
              );
            }}
            onUndoAudit={async (auditId) => {
              await runServerOrDemo(
                () => postRemote(`/api/audit/${auditId}/undo`, {}),
                (d) => {
                  const a = d.auditLogs.find((x) => x.id === auditId);
                  if (a) a.undone = true;
                }
              );
            }}
          />
        )}

        {/* TAB 4: LOGBOOK */}
        {tab === 'logbook' && (
          <LogbookView
            bundle={bundle}
            onUpdateProfile={async (patch: Partial<PhysiologyProfile>) => {
              await runServerOrDemo(
                () => postRemote('/api/profile', patch, 'PUT'),
                (d) => {
                  d.profile = { ...d.profile, ...patch };
                }
              );
            }}
            onServerReconnected={loadInitial}
            onLogHealthEvent={handleLogHealthEvent}
            onMarkUnworn={handleMarkUnworn}
            onRetroSaveCheckin={async ({ morningDate, hooper: h, behaviorDate, tags, expectedVersion }) => {
              const behaviors = tags.map((tag) => ({ behaviorDate, tag }));
              const res = await postCheckinWithConflictHandling({
                morningDate,
                hooper: h,
                behaviors,
                replaceBehaviors: true,
                writtenBy: 'web_ui',
                expectedVersion,
              });
              if (res.status === 'conflict') {
                setConflictModal({ payload: res.payload, localHooper: h, localBehaviors: behaviors });
                return;
              }
              if (res.status === 'local_demo') {
                refreshDemoLocal((d) => {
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
              } else {
                const fresh = await fetchDashboard();
                hydrateUiFromBundle(fresh);
              }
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
              <button
                type="button"
                onClick={() => setInfoSheet(null)}
                className="px-2.5 py-1 rounded border border-[var(--border)] cursor-pointer"
              >
                關閉
              </button>
            </div>
            <p className="text-[var(--muted)] whitespace-pre-line leading-relaxed">{infoSheet.body}</p>
          </div>
        </div>
      )}

      {/* Extracted 409 Optimistic Concurrency Conflict Merge Modal */}
      {conflictModal && (
        <ConflictModal
          payload={conflictModal.payload}
          localHooper={conflictModal.localHooper}
          localBehaviors={conflictModal.localBehaviors}
          onResolve={resolveConflict}
        />
      )}
    </div>
  );
}
