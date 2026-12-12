import { useEffect, useState } from 'react';
import type { AgentSource, ExpertProtocolId, PhysiologyProfile } from '@venu4/shared';
import {
  buildLocalBundle,
  fetchDashboard,
  postRemoteIfConfigured,
  type DashboardBundle,
} from './api';
import { AgentHub } from './components/AgentHub';
import { AnalyticsView, type AnalyticsSubView } from './components/AnalyticsView';
import { LogbookView } from './components/LogbookView';
import { QuadrantChart } from './components/QuadrantChart';

type TabId = 'today' | 'trends' | 'agent' | 'logbook';

export default function App() {
  const [bundle, setBundle] = useState<DashboardBundle | null>(null);
  const [tab, setTab] = useState<TabId>('today');
  const [trendSub, setTrendSub] = useState<AnalyticsSubView>('autonomic');
  const [labMode, setLabMode] = useState(true);
  const [hooperOpen, setHooperOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [infoSheet, setInfoSheet] = useState<{ title: string; body: string } | null>(null);

  // Local Hooper + sRPE form state
  const [hooper, setHooper] = useState({ sleep: 3, stress: 5, fatigue: 4, doms: 4 });
  const [selectedTags, setSelectedTags] = useState<string[]>(['加班 / 高壓會議', '晚食 / 宵夜']);
  const [srpe, setSrpe] = useState(7);

  useEffect(() => {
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
    });
  }, []);

  if (!bundle) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[var(--muted)]">
        載入 Venu 4 Health Lab 分析引擎...
      </div>
    );
  }

  const latestRec = bundle.records[bundle.records.length - 1]!;
  const prevDate = bundle.records[bundle.records.length - 2]?.date ?? latestRec.date;
  const latestHrv = bundle.hrvSeries[bundle.hrvSeries.length - 1]!;
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1]!;
  const activeExp = bundle.experiments.find((e) => e.status === 'active');

  // Check Garmin Key expiry within 14 days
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

  const handleSaveHooper = async () => {
    const behaviors = selectedTags.map((tag) => ({
      behaviorDate: prevDate,
      tag,
    }));
    await postRemoteIfConfigured('/api/checkin', {
      morningDate: latestRec.date,
      hooper,
      behaviors,
      writtenBy: 'web_ui',
    });

    refreshLocal((d) => {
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
      d.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        timestamp: now,
        writtenBy: 'web_ui',
        tool: 'log_daily_checkin',
        targetPath: `daily/${rec.date.slice(0, 4)}/${rec.date}.json`,
        diffSummary: `更新 Hooper=${rec.hooper.total}/28，昨夜標籤 ${behaviors.length} 項`,
      });
    });
    setHooperOpen(false);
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

  const kpiCards = [
    {
      id: 'hrv',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '夜間 ln(rMSSD)',
      value: latestHrv.hrvMs ? `${latestHrv.hrvMs}` : '—',
      unit: 'ms',
      badge: `7d ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'}ms`,
      sub: `CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}% · SWC ${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'}`,
      info: '全面以自然對數 ln(rMSSD) 計算 60d SWC (±0.5 SD) 與 7d CV%（常態 2–8%）；僅 7d 均線或連續 ≥2 日跌破才觸發降階。',
    },
    {
      id: 'rhr',
      subTarget: 'autonomic' as AnalyticsSubView,
      title: '靜息心率 RHR',
      value: latestHrv.rhr ? `${latestHrv.rhr}` : '—',
      unit: 'bpm',
      badge: latestHrv.rhrZScore !== null ? `Z ${latestHrv.rhrZScore >= 0 ? '+' : ''}${latestHrv.rhrZScore.toFixed(1)}` : '校準',
      sub: `60d 基線 ${latestHrv.rhrBaseline60dMean?.toFixed(1) ?? '—'} bpm`,
      info: '若連續 ≥2 日高於基線 ≥+5 bpm 且 HRV Z ≤ -1.5，觸發感染預警紅旗 Veto。',
    },
    {
      id: 'sleep',
      subTarget: 'sleep' as AnalyticsSubView,
      title: '睡眠與節律 (Tier-1)',
      value: latestRec.garmin.sleep.totalMinutes
        ? `${Math.floor(latestRec.garmin.sleep.totalMinutes / 60)}h ${latestRec.garmin.sleep.totalMinutes % 60}m`
        : '—',
      unit: '',
      badge: `債 ${(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h`,
      sub: `Mid-sleep SD ±${bundle.sleep.tier1.midSleepSdMinutes14d ?? '—'}m`,
      info: '以總睡眠時間（TST）、非對稱滾動睡眠債與晝夜節律為 Tier-1 核心；光學 Deep/REM% 為 Tier-2 僅參考。',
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
    },
    {
      id: 'stress',
      subTarget: 'lag' as AnalyticsSubView,
      title: '夜間恢復壓力',
      value: latestRec.garmin.stress.nightAvg !== null ? `${latestRec.garmin.stress.nightAvg}` : '—',
      unit: '夜均',
      badge: `BB +${latestRec.garmin.bodyBattery.charged ?? '—'}`,
      sub: `14d 夜間均壓 ${bundle.sleep.tier1.avgNightStress14d ?? '—'}`,
      info: '搭配昨夜行為回溯（T-1）計算相對 28 天滾動基線殘差之 T+1 影響矩陣。',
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
              {/* Hero Decision Card (Mobile First) */}
              <div className="order-1 lg:order-2 lg:col-span-7 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs font-semibold ${lightBadge.cls}`}>{lightBadge.label}</span>
                    <span className="text-xs text-[var(--muted)]">校準：{bundle.readiness.calibrationStage}</span>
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

              {/* Layer 2: Active Experiment + Collapsible 7-tap Hooper */}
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
                      <strong className="text-sm">每日專業微評估（Hooper ＋ 昨夜回溯 T-1）</strong>
                      <span className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                        {latestRec.hooper ? `${latestRec.hooper.total}/28 · ${latestRec.hooper.writtenBy}` : '尚未打卡'}
                      </span>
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

                      <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
                        <div className="flex justify-between">
                          <strong>活動綁定 sRPE（完整 0–10）</strong>
                          <span className="font-mono text-[var(--primary)] font-semibold">預估負荷 {srpe * 50} AU</span>
                        </div>
                        <div className="grid grid-cols-11 gap-1">
                          {Array.from({ length: 11 }, (_, n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setSrpe(n)}
                              className={`h-9 rounded font-mono border cursor-pointer ${
                                srpe === n ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]' : 'bg-[var(--card)] border-[var(--border)]'
                              }`}
                            >
                              {n}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleSaveHooper}
                          className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
                        >
                          儲存並同步至 Google Drive
                        </button>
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

            {/* Layer 4: 6 Core KPI Cards (Mobile 2-col, click to drill to Tab 2) */}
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
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 2: ANALYTICS */}
        {tab === 'trends' && (
          <AnalyticsView bundle={bundle} subView={trendSub} onChangeSubView={setTrendSub} />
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

      {/* Zero-Layout-Shift Bottom Sheet / Modal for ? explanations */}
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
    </div>
  );
}
