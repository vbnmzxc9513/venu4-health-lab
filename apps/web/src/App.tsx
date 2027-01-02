import { useEffect, useRef, useState } from 'react';
import {
  estimateAutoWorkoutSrpe,
  getTodayInTimezone,
  isEffectiveValidNight,
  shiftIsoDate,
  type AgentSource,
  type ExpertProtocolId,
  type HealthEvent,
  type PhysiologyProfile,
  type ReadinessLight,
  type SrpeLoadDay,
  type WorkoutSummary,
} from '@venu4/shared';
import {
  buildLocalBundle,
  clearServerConfig,
  ensureLocalRecord,
  enterLocalDeviceMode,
  fetchDashboard,
  flushDriveSyncQueue,
  getAppDataMode,
  onServerCredentialsChanged,
  postCheckinWithConflictHandling,
  postRemote,
  saveLocalVaultRaw,
  syncGarminActivities,
  type CheckinConflictPayload,
  type DashboardBundle,
} from './api';
import { AgentHub } from './components/AgentHub';
import { AnalyticsView, type AnalyticsSubView } from './components/AnalyticsView';
import { ConflictModal } from './components/ConflictModal';
import { DailyQuestSheet } from './components/DailyQuestSheet';
import { DataVaultView } from './components/DataVaultView';
import { FoxMascot } from './components/FoxMascot';
import { SettingsDrawer, type SettingsTabId } from './components/SettingsDrawer';
import { SportsView } from './components/SportsView';
import {
  registerGoogleAuthCallbackListener,
  resolveGoogleAuthBaseUrl,
  startGoogleSignIn,
} from './native/googleAuth';
import {
  adoptRotatedBackgroundTokensIfNewer,
  isAndroidNativeRuntime,
  syncFromNativeHealthConnect,
  syncNativeBackgroundCredentials,
} from './native/healthConnect';

const LS_LAST_AUTO_SYNC_MS = 'venu4_last_auto_sync_ms';
const AUTO_SYNC_COOLDOWN_MS = 15 * 60 * 1000;

function getLastAutoSyncMs(): number {
  try {
    return Number(localStorage.getItem(LS_LAST_AUTO_SYNC_MS) ?? '0') || 0;
  } catch {
    return 0;
  }
}

function markAutoSyncCompleted(): void {
  try {
    localStorage.setItem(LS_LAST_AUTO_SYNC_MS, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

type TabId = 'today' | 'data' | 'sports' | 'trends' | 'agent';

const LIGHT_COPY: Record<
  ReadinessLight,
  { headline: string; shortTip: string; barColor: string; defaultEnergy: number }
> = {
  green: {
    headline: '今天狀態很好 · 適合推進訓練',
    shortTip: '跑步、羽球或重訓都能放心上強度',
    barColor: 'var(--success)',
    defaultEnergy: 88,
  },
  yellow: {
    headline: '穩步節奏 · 適度控制強度',
    shortTip: '建議輕鬆有氧或重訓多留一點餘力',
    barColor: 'var(--warning)',
    defaultEnergy: 65,
  },
  red: {
    headline: '身體偏累 · 優先充電恢復',
    shortTip: '今天以早睡、補水與輕鬆伸展為主',
    barColor: 'var(--error)',
    defaultEnergy: 35,
  },
  calibrating: {
    headline: '小狐狸正在認識你的體質',
    shortTip: '戴著手錶幾天後就能精準給建議',
    barColor: 'var(--primary)',
    defaultEnergy: 55,
  },
  partial_missing: {
    headline: '昨夜手錶紀錄不完整',
    shortTip: '點下方 3 秒打卡或重新同步手錶',
    barColor: 'var(--primary)',
    defaultEnergy: 50,
  },
};

function getHrvPlainStatus(
  point: DashboardBundle['hrvSeries'][number] | null
): { label: string; color: string } {
  if (!point || point.hrvMs === null || point.quadrant === 'missing_data') {
    return { label: '昨夜未記錄', color: 'var(--muted)' };
  }
  if (point.swcLowMs === null) {
    return { label: '認識你中', color: 'var(--primary)' };
  }
  switch (point.quadrant) {
    case 'q1_positive_adaptation':
      return { label: '充飽電', color: 'var(--success)' };
    case 'swc_homeostasis':
      return { label: '正常穩態', color: 'var(--success)' };
    case 'q2_sympathetic_load':
      return { label: '壓力偏高', color: 'var(--error)' };
    case 'q3a_parasympathetic_nfor':
      return { label: '疲勞緊繃', color: 'var(--warning)' };
    case 'q3b_parasympathetic_saturation':
      return { label: '恢復偏低', color: 'var(--warning)' };
    case 'q_artifact_coactivation':
      return { label: '波動偏大', color: 'var(--warning)' };
    default:
      return { label: '正常穩態', color: 'var(--success)' };
  }
}

function getLoadPlainStatus(
  srpe: SrpeLoadDay | null
): { label: string; sub: string; color: string } {
  if (!srpe) return { label: '休息恢復', sub: '本週 0 AU', color: 'var(--muted)' };
  if (srpe.uncoupledAcwr !== null) {
    const v = srpe.uncoupledAcwr;
    const sub = `負荷比 ${v.toFixed(2)}`;
    if (v > 1.5) return { label: '過量偏高', sub, color: 'var(--error)' };
    if (v > 1.3) return { label: '略微偏高', sub, color: 'var(--warning)' };
    if (v >= 0.8) return { label: '安全推進', sub, color: 'var(--success)' };
    return { label: '偏輕鬆', sub, color: 'var(--primary)' };
  }
  if (srpe.weeklyTotalAu > 0) {
    return { label: '穩步累積', sub: `本週 ${srpe.weeklyTotalAu} AU`, color: 'var(--primary)' };
  }
  return { label: '休息恢復', sub: '本週 0 AU', color: 'var(--muted)' };
}

export default function App() {
  const [bundle, setBundle] = useState<DashboardBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('today');
  const [trendSub, setTrendSub] = useState<AnalyticsSubView>('autonomic');
  const [questOpen, setQuestOpen] = useState(false);
  const [questInitialStep, setQuestInitialStep] = useState<'hooper' | 'srpe'>('hooper');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('connect');
  const [quickStartOpen, setQuickStartOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [infoSheet, setInfoSheet] = useState<{ title: string; body: string } | null>(null);
  const [conflictModal, setConflictModal] = useState<{
    payload: CheckinConflictPayload;
    localHooper: { sleep: number; stress: number; fatigue: number; doms: number };
    localBehaviors: Array<{ behaviorDate: string; tag: string }>;
  } | null>(null);

  // Daily Quest state (Hooper + Workout sRPE + Strength Metadata)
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
    const sameDayCtx = data.records
      .find((r) => r.date === w.date)
      ?.workoutContexts.find((c) => c.activityId === w.id);
    const existingCtx =
      sameDayCtx ??
      data.records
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
      setSrpe(Math.max(3, estimateAutoWorkoutSrpe(w)));
      setMuscleGroups([]);
      setRir(2);
      setTotalSetsInput(w.totalSets !== undefined ? String(w.totalSets) : '');
      setHasPain(false);
      setPainLocation('');
      setPainSeverity(3);
    }
  };

  const hydrateUiFromBundle = (data: DashboardBundle, preserveActivityId?: string) => {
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
    const allWorkouts = [...data.records]
      .reverse()
      .flatMap((r) => r.garmin.workouts.filter((w) => w.durationMinutes >= 3));
    if (preserveActivityId) {
      const kept = allWorkouts.find((w) => w.id === preserveActivityId);
      if (kept) {
        hydrateWorkoutForm(kept, data);
        return;
      }
    }
    const recentWorkouts = data.records
      .slice(-7)
      .reverse()
      .flatMap((r) => r.garmin.workouts.filter((w) => w.durationMinutes >= 3));
    const firstPending = data.sportBreakdown?.pendingSrpeWorkouts[0];
    const targetWorkout =
      (firstPending && recentWorkouts.find((w) => w.id === firstPending.activityId)) ??
      recentWorkouts[0] ??
      allWorkouts[0];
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

  const handleOneTapGoogleSignIn = async () => {
    setApiError(null);
    try {
      await startGoogleSignIn();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '無法開啟 Google 登入');
    }
  };

  const autoSyncInFlightRef = useRef(false);

  const runAutoSyncIfStale = async () => {
    const mode = getAppDataMode();
    if (mode === 'demo' || autoSyncInFlightRef.current) return;
    if (Date.now() - getLastAutoSyncMs() < AUTO_SYNC_COOLDOWN_MS) return;

    autoSyncInFlightRef.current = true;
    setSyncing(true);
    try {
      if (mode === 'local_device') {
        if (isAndroidNativeRuntime()) {
          const res = await syncFromNativeHealthConnect(30, { silentIfUnauthorized: true });
          markAutoSyncCompleted();
          if (res.synced && res.count > 0) {
            await loadInitial();
            setSyncNotice(`已自動同步 Health Connect ✓`);
          }
        }
        return;
      }

      const res = await postRemote('/api/sync', { days: 2 });
      let hcSuffix = '';
      if (isAndroidNativeRuntime()) {
        try {
          const hcRes = await syncFromNativeHealthConnect(30, { silentIfUnauthorized: true });
          if (hcRes.synced && hcRes.count > 0) {
            hcSuffix =
              hcRes.bodyFatDays > 0
                ? ` ＋ Health Connect（體脂 ${hcRes.latestBodyFatPct}%）`
                : ' ＋ Health Connect';
          }
        } catch {
          // keep Garmin auto-sync smooth
        }
      }
      markAutoSyncCompleted();
      if (!res.localDemo) {
        const next = await fetchDashboard();
        hydrateUiFromBundle(next);
        setSyncNotice(`已自動同步 Garmin${hcSuffix} ✓`);
      }
    } catch {
      // Silent fail on background/resume auto-sync so offline browsing stays clean
    } finally {
      autoSyncInFlightRef.current = false;
      setSyncing(false);
    }
  };

  useEffect(() => {
    let active = true;
    const unsubCreds = onServerCredentialsChanged((cfg) => {
      void syncNativeBackgroundCredentials(cfg);
    });

    void (async () => {
      await adoptRotatedBackgroundTokensIfNewer();
      if (!active) return;
      await loadInitial();
      if (!active) return;
      void runAutoSyncIfStale();
    })();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void (async () => {
          await adoptRotatedBackgroundTokensIfNewer();
          await runAutoSyncIfStale();
        })();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const cleanupAuth = registerGoogleAuthCallbackListener((res) => {
      if (res.error) {
        setApiError(res.error);
        return;
      }
      setQuickStartOpen(false);
      setSettingsOpen(false);
      setLoadError(null);
      setSyncNotice(
        `已登入 ${res.email ?? 'Google 帳號'}${res.driveLinked ? ' · Google Drive 自動備份已開啟 ✓' : ' ✓'}`
      );
      void loadInitial();
    });

    return () => {
      active = false;
      unsubCreds();
      document.removeEventListener('visibilitychange', onVisibility);
      cleanupAuth();
    };
  }, []);

  const hasCloudBaseUrl = Boolean(resolveGoogleAuthBaseUrl());

  if (!bundle && loadError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="max-w-md w-full cartoon-hero p-6 space-y-4 text-center">
          <div className="flex justify-center">
            <FoxMascot light="calibrating" size="md" />
          </div>
          <h1 className="text-lg font-black text-[var(--error)]">連不上你的健康伺服器</h1>
          <p className="text-xs font-bold text-[var(--muted)]">{loadError}</p>
          <div className="flex flex-col gap-2.5 pt-1">
            {hasCloudBaseUrl && (
              <button
                type="button"
                onClick={handleOneTapGoogleSignIn}
                className="btn-3d btn-3d-primary py-3 text-sm"
              >
                🔵 使用 Google 帳號重新登入
              </button>
            )}
            <button type="button" onClick={loadInitial} className="btn-3d btn-3d-soft py-3 text-sm">
              重新連線
            </button>
            <button
              type="button"
              onClick={() => {
                clearServerConfig();
                setLoadError(null);
                loadInitial();
              }}
              className="btn-3d btn-3d-ghost py-2.5 text-xs"
            >
              先看本機示範模式
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3">
        <FoxMascot light="calibrating" size="md" />
        <div className="text-sm font-black text-[var(--muted)]">小狐狸正在熱身中...</div>
      </div>
    );
  }

  const todayLocal = getTodayInTimezone(bundle.profile.timezone);
  const latestRec = bundle.records[bundle.records.length - 1] ?? null;
  const activeMorningDate = latestRec?.date ?? todayLocal;
  const prevDate = shiftIsoDate(activeMorningDate, -1);
  const latestHrv = bundle.hrvSeries[bundle.hrvSeries.length - 1] ?? null;
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1] ?? null;
  const activeExp = bundle.experiments.find((e) => e.status === 'active');

  const recent7Records = bundle.records.slice(-7);
  const allRecentWorkouts = [...recent7Records]
    .reverse()
    .flatMap((r) => r.garmin.workouts.filter((w) => w.durationMinutes >= 3));
  const allVaultWorkouts = [...bundle.records]
    .reverse()
    .flatMap((r) => r.garmin.workouts.filter((w) => w.durationMinutes >= 3));
  const loggedWorkoutIds = new Set(
    bundle.records.flatMap((r) => r.workoutContexts.map((c) => c.activityId))
  );
  const activeWorkout =
    allVaultWorkouts.find((w) => w.id === selectedActivityId) ??
    allRecentWorkouts[0] ??
    allVaultWorkouts[0] ??
    null;
  const sheetWorkouts = (() => {
    const base = allRecentWorkouts.slice(0, 8);
    if (activeWorkout && !base.some((w) => w.id === activeWorkout.id)) {
      return [activeWorkout, ...base];
    }
    return base.length > 0 ? base : allVaultWorkouts.slice(0, 8);
  })();

  const refreshDemoLocal = (mutator: (draft: DashboardBundle) => void) => {
    const cloned = structuredClone(bundle);
    mutator(cloned);
    const rawPayload = {
      profile: cloned.profile,
      records: cloned.records,
      healthEvents: cloned.healthEvents,
      reviews: cloned.reviews,
      experiments: cloned.experiments,
      auditLogs: cloned.auditLogs,
      syncStatus: cloned.syncStatus,
    };
    if (getAppDataMode() === 'local_device') {
      saveLocalVaultRaw(rawPayload);
    }
    setBundle(buildLocalBundle(rawPayload, cloned.storageMode));
  };

  const runServerOrDemo = async (
    remoteFn: () => Promise<{ localDemo: boolean }>,
    demoMutator: (draft: DashboardBundle) => void,
    preserveActivityId?: string
  ) => {
    setApiError(null);
    try {
      const res = await remoteFn();
      if (res.localDemo) {
        refreshDemoLocal(demoMutator);
      } else {
        const fresh = await fetchDashboard();
        hydrateUiFromBundle(fresh, preserveActivityId);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '操作寫入失敗');
      throw err;
    }
  };

  const handleSyncActivities365 = async (): Promise<{
    activitiesFetched: number;
    start?: string;
    driveSyncQueued: boolean;
  }> => {
    setApiError(null);
    const res = await syncGarminActivities(365);
    if (!res.localDemo) {
      const fresh = await fetchDashboard();
      hydrateUiFromBundle(fresh);
      setSyncNotice(
        `已快抓近 365 天運動紀錄（共 ${res.activitiesFetched} 筆${res.start ? `，最早 ${res.start}` : ''}）✓`
      );
    }
    return {
      activitiesFetched: res.activitiesFetched,
      start: res.start,
      driveSyncQueued: res.driveSyncQueued,
    };
  };

  const handleSync = async (days = 3) => {
    const mode = getAppDataMode();
    if (mode === 'demo') {
      setQuickStartOpen(true);
      return;
    }
    setSyncing(true);
    setApiError(null);
    setSyncNotice(null);
    try {
      if (mode === 'local_device') {
        if (isAndroidNativeRuntime()) {
          const res = await syncFromNativeHealthConnect(30);
          markAutoSyncCompleted();
          setSyncNotice(res.message);
          if (res.synced) await loadInitial();
        } else {
          setSettingsTab('connect');
          setSettingsOpen(true);
        }
        return;
      }

      const res = await postRemote('/api/sync', { days });
      let hcSuffix = '';
      if (isAndroidNativeRuntime()) {
        try {
          const hcRes = await syncFromNativeHealthConnect(30, { silentIfUnauthorized: true });
          if (hcRes.synced && hcRes.count > 0) {
            hcSuffix =
              hcRes.bodyFatDays > 0
                ? ` ＋ Health Connect（體脂 ${hcRes.latestBodyFatPct}%）`
                : hcRes.weightDays > 0
                  ? ` ＋ Health Connect（體重 ${hcRes.weightDays} 天）`
                  : ` ＋ Health Connect（${hcRes.count} 天）`;
          }
        } catch {
          // Keep Garmin sync successful even if Health Connect transiently fails
        }
      }

      markAutoSyncCompleted();
      if (!res.localDemo) {
        const next = await fetchDashboard();
        hydrateUiFromBundle(next);
        setSyncNotice(`已同步 Garmin 雲端${hcSuffix} ✓`);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '同步失敗');
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveHooper = async (overrideHooper?: {
    sleep: number;
    stress: number;
    fatigue: number;
    doms: number;
  }) => {
    setApiError(null);
    const payloadHooper = overrideHooper ?? hooper;
    const behaviors = selectedTags.map((tag) => ({ behaviorDate: prevDate, tag }));
    try {
      const res = await postCheckinWithConflictHandling({
        morningDate: activeMorningDate,
        hooper: payloadHooper,
        behaviors,
        replaceBehaviors: true,
        writtenBy: 'web_ui',
        expectedVersion: latestRec?.hooper?.version,
      });

      if (res.status === 'conflict') {
        setConflictModal({
          payload: res.payload,
          localHooper: { ...payloadHooper },
          localBehaviors: behaviors,
        });
        return;
      }

      if (res.status === 'local_demo') {
        refreshDemoLocal((d) => {
          const rec = ensureLocalRecord(d.records, activeMorningDate);
          const now = new Date().toISOString();
          rec.hooper = {
            morningDate: rec.date,
            ...payloadHooper,
            total:
              payloadHooper.sleep +
              payloadHooper.stress +
              payloadHooper.fatigue +
              payloadHooper.doms,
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
      setSyncNotice('今日狀態已打卡完成 ✓');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '儲存體感失敗');
      throw err;
    }
  };

  const resolveConflict = async (mode: 'smart_merge' | 'overwrite' | 'reload') => {
    if (!conflictModal) return;
    setApiError(null);
    if (mode === 'reload') {
      setConflictModal(null);
      setQuestOpen(false);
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
      setQuestOpen(false);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : '衝突合併失敗');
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
      },
      activeWorkout.id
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
        const rec = ensureLocalRecord(d.records, pulse.date);
        rec.bodyPulse = {
          ...rec.bodyPulse,
          date: pulse.date,
          waistCm: pulse.waistCm,
          bodyFatPct: pulse.bodyFatPct,
          proteinHit: pulse.proteinHit,
          hydrationOk: pulse.hydrationOk,
          creatineActive: pulse.creatineActive,
          writtenBy: 'web_ui',
          updatedAt: new Date().toISOString(),
        };
      }
    );
  };

  const handleRetroSaveCheckin = async (params: {
    morningDate: string;
    hooper: { sleep: number; stress: number; fatigue: number; doms: number };
    behaviorDate: string;
    tags: string[];
    expectedVersion?: number;
  }) => {
    const behaviors = params.tags.map((tag) => ({ behaviorDate: params.behaviorDate, tag }));
    const res = await postCheckinWithConflictHandling({
      morningDate: params.morningDate,
      hooper: params.hooper,
      behaviors,
      replaceBehaviors: true,
      writtenBy: 'web_ui',
      expectedVersion: params.expectedVersion,
    });
    if (res.status === 'conflict') {
      setConflictModal({
        payload: res.payload,
        localHooper: params.hooper,
        localBehaviors: behaviors,
      });
      return;
    }
    if (res.status === 'local_demo') {
      refreshDemoLocal((d) => {
        const rec = ensureLocalRecord(d.records, params.morningDate);
        const now = new Date().toISOString();
        rec.hooper = {
          morningDate: rec.date,
          ...params.hooper,
          total: params.hooper.sleep + params.hooper.stress + params.hooper.fatigue + params.hooper.doms,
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
  };

  const handleAdherence = async (adhered: 'yes' | 'no') => {
    if (!activeExp) return;
    await runServerOrDemo(
      () =>
        postRemote('/api/experiments', {
          action: 'log_adherence',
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

  const handleSaveManualReview = async (review: {
    protocol: ExpertProtocolId;
    sourceAgent: AgentSource;
    title: string;
    summary: string;
  }) => {
    await runServerOrDemo(
      () =>
        postRemote('/api/reviews', {
          date: activeMorningDate,
          protocol: review.protocol,
          sourceAgent: review.sourceAgent,
          title: review.title,
          summary: review.summary,
          actionItems: [],
          activeConstraints: [],
        }),
      (d) => {
        d.reviews.unshift({
          id: `rev-${Date.now()}`,
          date: activeMorningDate,
          protocol: review.protocol,
          sourceAgent: review.sourceAgent,
          title: review.title,
          summary: review.summary,
          actionItems: [],
          activeConstraints: [],
          redFlags: [],
          createdAt: new Date().toISOString(),
        });
      }
    );
  };

  const handleUndoAudit = async (auditId: string) => {
    await runServerOrDemo(
      () => postRemote('/api/audit/undo', { auditId }),
      (d) => {
        const target = d.auditLogs.find((a) => a.id === auditId);
        if (target) target.undone = true;
      }
    );
  };

  const handleUpdateProfile = async (patch: Partial<PhysiologyProfile>) => {
    await runServerOrDemo(
      () => postRemote('/api/profile', patch, 'PUT'),
      (d) => {
        d.profile = { ...d.profile, ...patch };
      }
    );
  };

  const validLatest = latestRec ? isEffectiveValidNight(latestRec) : false;
  const lightStyle = LIGHT_COPY[bundle.readiness.light];
  const latestBbRec =
    latestRec && (latestRec.garmin.bodyBattery.current !== null && latestRec.garmin.bodyBattery.current !== undefined || latestRec.garmin.bodyBattery.wake !== null)
      ? latestRec
      : [...bundle.records]
          .reverse()
          .find(
            (r) =>
              (r.garmin.bodyBattery.current !== null && r.garmin.bodyBattery.current !== undefined) ||
              r.garmin.bodyBattery.wake !== null
          ) ?? latestRec;
  const currentBb = latestBbRec?.garmin.bodyBattery.current ?? null;
  const wakeBb = latestBbRec?.garmin.bodyBattery.wake ?? null;
  const energyPct = Math.max(
    5,
    Math.min(
      100,
      Math.round(currentBb ?? wakeBb ?? lightStyle.defaultEnergy)
    )
  );

  // Cohesive Daily Quest status (1-tap 3-second mood check-in; workouts are auto-estimated!)
  const hooperDone = Boolean(latestRec?.hooper);
  const hrvPlain = getHrvPlainStatus(latestHrv);
  const loadPlain = getLoadPlainStatus(latestSrpe);
  const dailyEnergy = bundle.sportBreakdown?.dailyEnergy;
  const displayCalories =
    dailyEnergy?.latestTotalKcal ?? dailyEnergy?.avgTotalKcal7d ?? null;
  const displayActiveKcal =
    dailyEnergy?.latestActiveKcal ?? dailyEnergy?.avgActiveKcal7d ?? null;
  const whoPct = dailyEnergy
    ? Math.min(100, Math.round((dailyEnergy.weeklyIntensityMinutes / dailyEnergy.weeklyIntensityGoal) * 100))
    : 0;

  const sleepHoursText =
    latestRec?.garmin.sleep.totalMinutes && validLatest
      ? `${(latestRec.garmin.sleep.totalMinutes / 60).toFixed(1)}h`
      : null;

  const latestNapMin = latestRec?.garmin.sleep.napMinutes ?? 0;
  const latestRecharge = latestRec?.garmin.sleep.daytimeRestRecharge ?? null;
  const heroPlainSummaryParts: string[] = [];
  if (sleepHoursText) heroPlainSummaryParts.push(`昨夜睡 ${sleepHoursText}`);
  if (latestNapMin > 0) {
    heroPlainSummaryParts.push(`午睡 +${latestNapMin}分`);
  } else if (latestRecharge && latestRecharge.totalMinutes > 0) {
    heroPlainSummaryParts.push(`日間回充 +${latestRecharge.bbGain}⚡`);
  }
  if (latestHrv?.hrvMs !== null && latestHrv?.hrvMs !== undefined) {
    heroPlainSummaryParts.push(`恢復力${hrvPlain.label}`);
  }
  if (latestHrv?.rhr) heroPlainSummaryParts.push(`靜息心率 ${latestHrv.rhr}`);

  const openQuest = (initial: 'hooper' | 'srpe', targetW?: WorkoutSummary) => {
    if (targetW) hydrateWorkoutForm(targetW, bundle);
    setQuestInitialStep(initial);
    setQuestOpen(true);
  };

  const NAV_ITEMS: Array<{ id: TabId; icon: string; label: string; badge?: number }> = [
    { id: 'today', icon: '🏠', label: '今日' },
    { id: 'data', icon: '📊', label: '數據' },
    { id: 'sports', icon: '🏃', label: '運動' },
    { id: 'trends', icon: '📈', label: '趨勢' },
    { id: 'agent', icon: '🤖', label: 'AI' },
  ];

  const dataMode = getAppDataMode();
  const isDemoMode = dataMode === 'demo';
  const isEmptyLocal = dataMode === 'local_device' && bundle.records.length === 0;

  return (
    <div className="min-h-screen pb-24 md:pb-10">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Clean Minimal Top Bar */}
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/icon-192.png"
              alt="Garmin 狐狸教練"
              className="w-10 h-10 rounded-2xl border-2 border-[var(--ink)] object-cover shrink-0 shadow-[0_2px_0_var(--ink)]"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-base sm:text-lg font-black tracking-tight truncate">
                  Garmin 狐狸教練
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    if (isDemoMode) {
                      setQuickStartOpen(true);
                    } else {
                      setSettingsTab('connect');
                      setSettingsOpen(true);
                    }
                  }}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 cursor-pointer ${
                    isDemoMode
                      ? 'bg-[var(--warning-soft)] text-[var(--warning-lip)]'
                      : dataMode === 'cloud'
                        ? 'bg-[var(--secondary)] text-[var(--secondary-fg)]'
                        : 'bg-[var(--success-soft)] text-[var(--success-lip)]'
                  }`}
                >
                  {isDemoMode ? '示範 ▾' : dataMode === 'cloud' ? '☁️ 雲端' : '📱 本機'}
                </button>
              </div>
              <div className="text-xs font-bold text-[var(--muted)] tabular-nums">
                {activeMorningDate}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={syncing}
              onClick={() => handleSync(3)}
              className="btn-3d btn-3d-soft px-3 py-2 text-xs"
            >
              {syncing ? '同步中...' : '↻ 同步'}
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsTab('connect');
                setSettingsOpen(true);
              }}
              className="btn-3d btn-3d-ghost w-10 h-10 text-base"
              aria-label="設定與連線"
            >
              ⚙️
            </button>
          </div>
        </header>

        {/* Clear 1-Tap Demo Mode Exit Banner */}
        {isDemoMode && (
          <div className="cartoon-card px-4 py-3 bg-[var(--warning-soft)] border-[var(--warning)] flex items-center justify-between gap-2">
            <div className="text-xs font-black text-[var(--warning-lip)]">
              👀 目前為示範假資料
            </div>
            <button
              type="button"
              onClick={() => setQuickStartOpen(true)}
              className="btn-3d btn-3d-orange px-3.5 py-1.5 text-xs shrink-0"
            >
              開始用我的資料 →
            </button>
          </div>
        )}

        {/* Sync Feedback Toast */}
        {syncNotice && (
          <div className="cartoon-card px-4 py-2.5 bg-[var(--success-soft)] border-[var(--success)] flex items-center justify-between gap-2 text-xs font-extrabold">
            <span className="text-[var(--success-lip)]">✓ {syncNotice}</span>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="text-[var(--success-lip)] font-black cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Desktop Pill Nav */}
        <nav className="hidden md:grid grid-cols-5 gap-2">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`btn-3d py-2.5 text-sm relative ${
                tab === item.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
              }`}
            >
              <span>{item.icon}</span>
              <span>{item.label}</span>
              {item.badge && (
                <span className="px-1.5 py-0.5 rounded-full bg-[var(--fox)] text-white text-[10px] font-black">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* Critical Alerts Only */}
        {apiError && (
          <div className="cartoon-card p-3 bg-[var(--error-soft)] border-[var(--error)] flex items-center justify-between gap-2 text-xs font-extrabold">
            <span className="text-[var(--error-lip)]">✕ {apiError}</span>
            <button
              type="button"
              onClick={() => setApiError(null)}
              className="btn-3d btn-3d-ghost px-2.5 py-1 text-xs"
            >
              關閉
            </button>
          </div>
        )}

        {bundle.syncStatus?.lastDriveError && (() => {
          const isAuthExpired = /invalid_grant|expired|revoked|401/i.test(
            bundle.syncStatus.lastDriveError
          );
          return (
            <div className="cartoon-card p-3 bg-[var(--warning-soft)] border-[var(--warning)] flex items-center justify-between gap-2 text-xs font-extrabold">
              <span className="text-[var(--warning-lip)]">
                {isAuthExpired
                  ? `⚠ Google Drive 授權已過期（待同步 ${bundle.syncStatus.pendingDriveSyncCount ?? 1} 筆）`
                  : `⚠ Drive 佇列待同步 (${bundle.syncStatus.pendingDriveSyncCount ?? 1})`}
              </span>
              {isAuthExpired ? (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsTab('connect');
                    setSettingsOpen(true);
                  }}
                  className="btn-3d btn-3d-orange px-3 py-1 text-xs shrink-0"
                >
                  重新授權
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await flushDriveSyncQueue();
                      if (!res.localDemo && res.data.error) {
                        setApiError(res.data.error);
                      }
                      await loadInitial();
                    } catch (err) {
                      setApiError(err instanceof Error ? err.message : '補推失敗');
                    }
                  }}
                  className="btn-3d btn-3d-orange px-3 py-1 text-xs shrink-0"
                >
                  立即補推
                </button>
              )}
            </div>
          );
        })()}

        {bundle.readiness.redFlags.length > 0 && (
          <div className="cartoon-card p-3.5 bg-[var(--error-soft)] border-[var(--error)] space-y-1 text-xs font-extrabold">
            {bundle.readiness.redFlags.map((f) => (
              <div key={f.code} className="text-[var(--error-lip)]">
                🛑 {f.title}：{f.detail}
              </div>
            ))}
          </div>
        )}

        {/* TAB 1: TODAY — Crisp Fox Hero + 3-Sec Check-in + 2x2 Plain-Chinese Grid + WHO Bar + Tri-Sport */}
        {tab === 'today' && (
          <div className="space-y-4">
            {/* Hero Fox Energy Card */}
            <section className="cartoon-hero p-5">
              <div className="flex flex-col sm:flex-row items-center gap-4">
                <div className="shrink-0">
                  <FoxMascot light={bundle.readiness.light} size="lg" />
                </div>

                <div className="flex-1 w-full space-y-3 text-center sm:text-left">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black tracking-wider text-[var(--muted)]">
                      {currentBb !== null ? '目前身體電量' : '今日體力值'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setInfoSheet({
                          title: '今日生理判讀詳情',
                          body:
                            '💡 白話小抄：HRV（心率變異度）代表身體的恢復力與抗壓餘裕，只跟自己平常比，越高代表越放鬆。\n\n' +
                            bundle.readiness.prescription +
                            '\n\n' +
                            bundle.readiness.signals.map((s) => `• ${s.title}：${s.detail}`).join('\n') +
                            '\n\n' +
                            bundle.readiness.disclaimer,
                        })
                      }
                      className="btn-3d btn-3d-ghost w-7 h-7 rounded-full text-xs"
                      aria-label="查看科學判讀詳情"
                    >
                      ?
                    </button>
                  </div>

                  <div className="flex items-baseline justify-center sm:justify-start gap-2 flex-wrap">
                    <span
                      className="text-4xl font-black tracking-tight tabular-nums"
                      style={{ color: lightStyle.barColor }}
                    >
                      {energyPct}%
                    </span>
                    <span className="text-sm font-black">⚡</span>
                    {currentBb !== null && wakeBb !== null && (
                      <span className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[11px] font-black tabular-nums">
                        起床 {wakeBb}%
                      </span>
                    )}
                  </div>

                  <div className="energy-track">
                    <div
                      className="energy-fill"
                      style={{ width: `${energyPct}%`, background: lightStyle.barColor }}
                    />
                  </div>

                  <div className="space-y-1 pt-0.5">
                    <div className="text-lg font-black tracking-tight">
                      {isEmptyLocal ? '歡迎！開始你的第一筆紀錄' : lightStyle.headline}
                    </div>
                    <p className="text-xs font-bold text-[var(--muted)]">
                      {isEmptyLocal
                        ? '先同步手機 Health Connect 或做一次 3 秒打卡'
                        : heroPlainSummaryParts.length > 0
                          ? heroPlainSummaryParts.join(' · ')
                          : lightStyle.shortTip}
                    </p>
                  </div>
                </div>
              </div>
            </section>

            {/* First-time empty local vault quick sync shortcut */}
            {isEmptyLocal && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => handleSync(7)}
                  className="btn-3d btn-3d-primary py-3.5 text-sm"
                >
                  {isAndroidNativeRuntime() ? '📱 同步 Android Health Connect' : '🔌 設定資料連線'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsTab('connect');
                    setSettingsOpen(true);
                  }}
                  className="btn-3d btn-3d-soft py-3.5 text-sm"
                >
                  ☁️ 連接雲端 Garmin + Drive
                </button>
              </div>
            )}

            {/* Single Cohesive 3-Second Daily Check-in CTA (Zero Workout Nagging) */}
            <button
              type="button"
              onClick={() => openQuest('hooper')}
              className={`btn-3d w-full py-4 px-5 text-sm sm:text-base justify-between ${
                hooperDone ? 'btn-3d-green' : 'btn-3d-primary'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <span className="text-xl">{hooperDone ? '🎉' : '⚡'}</span>
                <span>{hooperDone ? '今日狀態已打卡' : '3 秒記錄今日狀態'}</span>
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-black/15 text-xs font-black">
                {hooperDone ? '微調 →' : '1 鍵打卡 →'}
              </span>
            </button>

            {/* 2x2 Plain-Chinese Big-Number Stat Grid */}
            <section className="grid grid-cols-2 gap-2.5 sm:gap-3">
              {/* 1. Daily Calories */}
              <button
                type="button"
                onClick={() => {
                  setTrendSub('body');
                  setTab('trends');
                }}
                className="cartoon-card p-4 text-left space-y-1.5 cursor-pointer hover:border-[var(--fox)] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[var(--muted)]">🔥 今日消耗</span>
                  <span className="text-[10px] font-black text-[var(--muted)]">kcal</span>
                </div>
                <div className="text-2xl font-black tabular-nums leading-none">
                  {displayCalories !== null ? displayCalories.toLocaleString() : '—'}
                </div>
                <div className="text-[11px] font-extrabold text-[var(--fox)] tabular-nums">
                  {displayActiveKcal !== null
                    ? `活動 +${displayActiveKcal.toLocaleString()} kcal`
                    : dailyEnergy?.avgTotalKcal7d
                      ? `7日均 ${dailyEnergy.avgTotalKcal7d.toLocaleString()}`
                      : '同步手錶查看'}
                </div>
              </button>

              {/* 2. Recovery (HRV) with Plain-Chinese Status */}
              <button
                type="button"
                onClick={() => {
                  setTrendSub('autonomic');
                  setTab('trends');
                }}
                className="cartoon-card p-4 text-left space-y-1.5 cursor-pointer hover:border-[var(--error)] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[var(--muted)]">❤️ 恢復力 (HRV)</span>
                  <span className="text-[10px] font-black text-[var(--muted)]">ms</span>
                </div>
                <div className="text-2xl font-black tabular-nums leading-none">
                  {latestHrv?.hrvMs ?? '—'}
                </div>
                <div
                  className="text-[11px] font-black"
                  style={{ color: hrvPlain.color }}
                >
                  {hrvPlain.label}
                  {latestHrv?.rhr ? ` · 心率 ${latestHrv.rhr}` : ''}
                </div>
              </button>

              {/* 3. Sleep Duration + Garmin Sleep Score */}
              <button
                type="button"
                onClick={() => {
                  setTrendSub('sleep');
                  setTab('trends');
                }}
                className="cartoon-card p-4 text-left space-y-1.5 cursor-pointer hover:border-[var(--chart-6)] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[var(--muted)]">🌙 昨夜睡眠</span>
                  <span className="text-[10px] font-black text-[var(--muted)]">
                    {latestRec?.garmin.sleep.score ? `評分 ${latestRec.garmin.sleep.score}` : '時長'}
                  </span>
                </div>
                <div className="text-2xl font-black tabular-nums leading-none">
                  {sleepHoursText ?? '—'}
                </div>
                <div className="text-[11px] font-extrabold text-[var(--muted)] tabular-nums truncate">
                  {latestNapMin > 0
                    ? `💤 午睡 +${latestNapMin}分 · 債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`
                    : latestRecharge && latestRecharge.totalMinutes > 0
                      ? `🔋 回充 +${latestRecharge.bbGain}⚡ · 債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`
                      : `睡眠債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`}
                </div>
              </button>

              {/* 4. Training Pace (Plain-Chinese Load Verdict) */}
              <button
                type="button"
                onClick={() => setTab('sports')}
                className="cartoon-card p-4 text-left space-y-1.5 cursor-pointer hover:border-[var(--primary)] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[var(--muted)]">⚡ 訓練節奏</span>
                  <span className="text-[10px] font-black text-[var(--muted)]">自動算</span>
                </div>
                <div
                  className="text-xl font-black leading-none pt-0.5"
                  style={{ color: loadPlain.color }}
                >
                  {loadPlain.label}
                </div>
                <div className="text-[11px] font-extrabold text-[var(--muted)] tabular-nums">
                  {loadPlain.sub}
                </div>
              </button>
            </section>

            {/* WHO Weekly Moderate + Vigorous Intensity Minutes Mini Bar */}
            {dailyEnergy && (
              <button
                type="button"
                onClick={() => {
                  setTrendSub('body');
                  setTab('trends');
                }}
                className="cartoon-card w-full p-3.5 space-y-2 text-left cursor-pointer hover:border-[var(--success)] transition-colors"
              >
                <div className="flex items-center justify-between text-xs font-extrabold tabular-nums">
                  <span>🏅 本週中高強度活動</span>
                  <span className={whoPct >= 100 ? 'text-[var(--success)]' : 'text-[var(--primary)]'}>
                    {dailyEnergy.weeklyIntensityMinutes} / {dailyEnergy.weeklyIntensityGoal} 分
                    {whoPct >= 100 ? ' · 已達標 ✓' : ''}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full overflow-hidden border-2 border-[var(--ink)] bg-[var(--bg)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${whoPct}%`,
                      background: whoPct >= 100 ? 'var(--success)' : 'var(--primary)',
                    }}
                  />
                </div>
              </button>
            )}

            {/* Compact All-Sports Quick Strip -> Tap to open Sports Hub */}
            {bundle.sportBreakdown && (
              <button
                type="button"
                onClick={() => setTab('sports')}
                className="cartoon-card w-full p-3.5 flex items-center justify-between gap-2 cursor-pointer hover:border-[var(--primary)] transition-colors"
              >
                <div className="flex flex-wrap items-center gap-2.5 text-xs font-extrabold tabular-nums">
                  {(bundle.sportBreakdown.categories && bundle.sportBreakdown.categories.length > 0
                    ? bundle.sportBreakdown.categories.slice(0, 3)
                    : null
                  )?.map((c, idx) => (
                    <span key={c.key} className="inline-flex items-center gap-1">
                      {idx > 0 && <span className="text-[var(--border)] mr-1.5">|</span>}
                      <span>
                        {c.icon}{' '}
                        {c.isDistanceSport && c.totalDistanceKm > 0
                          ? `${c.totalDistanceKm} km`
                          : `${c.sessions} 次`}
                      </span>
                    </span>
                  )) ?? (
                    <>
                      <span>🏃 {bundle.sportBreakdown.running.totalDistanceKm} km</span>
                      <span className="text-[var(--border)]">|</span>
                      <span>🏸 {bundle.sportBreakdown.badminton.sessions} 次</span>
                      <span className="text-[var(--border)]">|</span>
                      <span>🏋️ {bundle.sportBreakdown.strength.sessions} 次</span>
                    </>
                  )}
                </div>
                <span className="text-xs font-black text-[var(--primary)] shrink-0">
                  {bundle.sportBreakdown.categories && bundle.sportBreakdown.categories.length > 0
                    ? `全部 ${bundle.sportBreakdown.categories.length} 項 →`
                    : '運動詳情 →'}
                </span>
              </button>
            )}

            {/* Compact Lower-Body Overlap Pill if active */}
            {bundle.sportBreakdown?.lowerBodyOverlapWarning && (
              <button
                type="button"
                onClick={() => setTab('sports')}
                className="cartoon-card w-full px-4 py-3 bg-[var(--warning-soft)] border-[var(--warning)] flex items-center justify-between gap-2 text-xs font-extrabold text-left cursor-pointer"
              >
                <span className="text-[var(--warning-lip)]">
                  🦵 近 72h 下肢重訓與跑／羽球重疊，留意恢復
                </span>
                <span className="text-[var(--warning-lip)] shrink-0">查看 →</span>
              </button>
            )}

            {/* Compact Active N-of-1 Experiment Strip */}
            {activeExp && (
              <div className="cartoon-card px-4 py-3 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <span className="font-black text-[var(--primary)]">🧪 實驗</span>{' '}
                  <span className="font-extrabold truncate">{activeExp.title}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAdherence('yes')}
                    className={`btn-3d px-3 py-1 text-xs ${
                      activeExp.adherenceLog[prevDate] === 'yes' ? 'btn-3d-green' : 'btn-3d-ghost'
                    }`}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAdherence('no')}
                    className={`btn-3d px-3 py-1 text-xs ${
                      activeExp.adherenceLog[prevDate] === 'no' ? 'btn-3d-orange' : 'btn-3d-ghost'
                    }`}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: FULL DAILY DATA PAGE (Steps, Calories, Battery, Stress, Sleep, HR, Workouts, Sensors) */}
        {tab === 'data' && (
          <DataVaultView
            bundle={bundle}
            onOpenSettings={() => {
              setSettingsTab('connect');
              setSettingsOpen(true);
            }}
          />
        )}

        {/* TAB 3: SPORTS HUB (Granular All-Sports 7/30/180/365/All + Interactive Trends + Dual-Track Load) */}
        {tab === 'sports' && (
          <SportsView
            bundle={bundle}
            loggedWorkoutIds={loggedWorkoutIds}
            isCloudMode={dataMode === 'cloud'}
            onSyncActivities365={handleSyncActivities365}
            onOpenWorkoutLogger={(w) => openQuest('srpe', w)}
            onShowInfo={(title, body) => setInfoSheet({ title, body })}
          />
        )}

        {/* TAB 4: INSIGHTS (Autonomic / Sleep / Behavior / Body) */}
        {tab === 'trends' && (
          <AnalyticsView
            bundle={bundle}
            subView={trendSub}
            onChangeSubView={setTrendSub}
            onShowInfo={(title, body) => setInfoSheet({ title, body })}
            onSaveBodyPulse={handleSaveBodyPulse}
          />
        )}

        {/* TAB 5: AI COACH */}
        {tab === 'agent' && (
          <AgentHub
            bundle={bundle}
            onSaveManualReview={handleSaveManualReview}
            onUndoAudit={handleUndoAudit}
          />
        )}
      </div>

      {/* Mobile Bottom 5-Tab Nav */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--card)] border-t-[2.5px] border-[var(--border)] px-2 pt-2 pb-safe">
        <div className="max-w-lg mx-auto grid grid-cols-5 gap-1">
          {NAV_ITEMS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative flex flex-col items-center justify-center py-1.5 rounded-2xl border-2 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--secondary)] border-[var(--primary)] text-[var(--secondary-fg)] font-black'
                    : 'border-transparent text-[var(--muted)] font-bold'
                }`}
              >
                <span className="text-xl leading-none">{item.icon}</span>
                <span className="text-[11px] mt-1">{item.label}</span>
                {item.badge && (
                  <span className="absolute top-1 right-3 min-w-[16px] h-4 px-1 rounded-full bg-[var(--fox)] text-white text-[10px] font-black flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Daily Quest Sheet (Hooper + Workout sRPE & Strength Metadata) */}
      <DailyQuestSheet
        open={questOpen}
        initialStep={questInitialStep}
        bundle={bundle}
        prevDate={prevDate}
        hooper={hooper}
        setHooper={setHooper}
        selectedTags={selectedTags}
        setSelectedTags={setSelectedTags}
        recentWorkouts={sheetWorkouts}
        loggedWorkoutIds={loggedWorkoutIds}
        activeWorkout={activeWorkout}
        onSelectWorkout={(w) => hydrateWorkoutForm(w, bundle)}
        srpe={srpe}
        setSrpe={setSrpe}
        muscleGroups={muscleGroups}
        setMuscleGroups={setMuscleGroups}
        rir={rir}
        setRir={setRir}
        totalSetsInput={totalSetsInput}
        setTotalSetsInput={setTotalSetsInput}
        hasPain={hasPain}
        setHasPain={setHasPain}
        painLocation={painLocation}
        setPainLocation={setPainLocation}
        painSeverity={painSeverity}
        setPainSeverity={setPainSeverity}
        workoutSavedMsg={workoutSavedMsg}
        onSaveHooper={handleSaveHooper}
        onSaveWorkoutSrpe={handleSaveWorkoutSrpe}
        onClose={() => setQuestOpen(false)}
      />

      {/* Settings, Sync, Health Connect & Calendar Drawer (Top-Right ⚙️) */}
      <SettingsDrawer
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        bundle={bundle}
        onUpdateProfile={handleUpdateProfile}
        onServerReconnected={loadInitial}
        onLogHealthEvent={handleLogHealthEvent}
        onRetroSaveCheckin={handleRetroSaveCheckin}
        onMarkUnworn={handleMarkUnworn}
      />

      {/* 1-Tap Quick Start Modal (Exit Demo Mode cleanly) */}
      {quickStartOpen && (
        <div
          onClick={() => setQuickStartOpen(false)}
          className="fixed inset-0 bg-slate-900/55 backdrop-blur-[2px] z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[var(--card)] border-t-[3px] sm:border-[2.5px] sm:border-b-[6px] border-[var(--ink)] rounded-t-3xl sm:rounded-3xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FoxMascot light="green" size="sm" />
                <div>
                  <h3 className="text-base font-black">離開示範，開始用你的資料</h3>
                  <p className="text-xs font-bold text-[var(--muted)]">選擇你的使用方式（隨時可切換）</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuickStartOpen(false)}
                className="btn-3d btn-3d-ghost px-3 py-1 text-xs"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2.5">
              {hasCloudBaseUrl && (
                <button
                  type="button"
                  onClick={handleOneTapGoogleSignIn}
                  className="btn-3d btn-3d-primary w-full py-3.5 px-4 text-left justify-between"
                >
                  <div>
                    <div className="text-sm font-black">🔵 使用 Google 帳號一鍵登入</div>
                    <div className="text-[11px] font-bold opacity-90">
                      免貼網址與 Token · 自動連上 Garmin ＋ Google Drive 備份
                    </div>
                  </div>
                  <span className="text-base">→</span>
                </button>
              )}

              <button
                type="button"
                onClick={async () => {
                  enterLocalDeviceMode();
                  setQuickStartOpen(false);
                  await loadInitial();
                  if (isAndroidNativeRuntime()) {
                    setSyncing(true);
                    try {
                      const res = await syncFromNativeHealthConnect(7);
                      setSyncNotice(res.message);
                      if (res.synced) await loadInitial();
                    } catch (err) {
                      setApiError(err instanceof Error ? err.message : 'Health Connect 同步失敗');
                    } finally {
                      setSyncing(false);
                    }
                  } else {
                    setSyncNotice('已切換至本機真實模式！你的打卡與運動將保存在此裝置');
                  }
                }}
                className="btn-3d btn-3d-green w-full py-3.5 px-4 text-left justify-between"
              >
                <div>
                  <div className="text-sm font-black">📱 立即在本機開始（免伺服器）</div>
                  <div className="text-[11px] font-bold opacity-90">
                    自動建立空白個人庫，支援 Android Health Connect
                  </div>
                </div>
                <span className="text-base">→</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickStartOpen(false);
                  setSettingsTab('connect');
                  setSettingsOpen(true);
                }}
                className="btn-3d btn-3d-soft w-full py-3 px-4 text-left justify-between"
              >
                <div>
                  <div className="text-sm font-black">☁️ 進階雲端連線設定</div>
                  <div className="text-[11px] font-bold opacity-80">
                    自訂 Cloudflare Worker 網址或貼上 Token
                  </div>
                </div>
                <span className="text-base">→</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 409 Conflict Merge Modal */}
      {conflictModal && (
        <ConflictModal
          payload={conflictModal.payload}
          localHooper={conflictModal.localHooper}
          localBehaviors={conflictModal.localBehaviors}
          onResolve={resolveConflict}
        />
      )}

      {/* Scientific Detail / Info Sheet (?) */}
      {infoSheet && (
        <div
          onClick={() => setInfoSheet(null)}
          className="fixed inset-0 bg-slate-900/55 backdrop-blur-[2px] z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[var(--card)] border-t-[3px] sm:border-[2.5px] sm:border-b-[6px] border-[var(--ink)] rounded-t-3xl sm:rounded-3xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-black">{infoSheet.title}</h3>
              <button
                type="button"
                onClick={() => setInfoSheet(null)}
                className="btn-3d btn-3d-ghost px-3 py-1 text-xs"
              >
                ✕
              </button>
            </div>
            <p className="text-xs font-bold text-[var(--muted)] whitespace-pre-line leading-relaxed">
              {infoSheet.body}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
