import { useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  aggregateSportMetricSeries,
  computeSportWindowAnalytics,
  estimateAutoWorkoutSrpe,
  formatPaceMinSec,
  formatSwimPace100m,
  getAvailableMetricsForCategory,
  getDefaultMetricForCategory,
  METRIC_SEMANTICS,
  shiftIsoDate,
  type MetricSemantics,
  type SportAccent,
  type SportCategoryAnalytics,
  type SportGranularity,
  type SportSeriesBucket,
  type SportSessionPoint,
  type SportTimeWindow,
  type SportTrendMetric,
  type WorkoutSummary,
} from '@venu4/shared';
import type { DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  loggedWorkoutIds: Set<string>;
  isCloudMode?: boolean;
  onSyncActivities365?: () => Promise<{
    activitiesFetched: number;
    start?: string;
    driveSyncQueued: boolean;
  }>;
  onOpenWorkoutLogger: (w: WorkoutSummary) => void;
  onShowInfo: (title: string, body: string) => void;
}

const TIME_WINDOWS: Array<{ id: SportTimeWindow; label: string }> = [
  { id: 7, label: '7天' },
  { id: 30, label: '30天' },
  { id: 180, label: '180天' },
  { id: 365, label: '365天' },
  { id: 'all', label: '全時段' },
];

const ACCENT_STYLES: Record<SportAccent, { soft: string; fg: string; stroke: string }> = {
  blue: { soft: 'var(--secondary)', fg: 'var(--secondary-fg)', stroke: 'var(--primary)' },
  orange: { soft: 'var(--warning-soft)', fg: 'var(--warning-lip)', stroke: 'var(--fox)' },
  green: { soft: 'var(--success-soft)', fg: 'var(--success-lip)', stroke: 'var(--success)' },
  cyan: {
    soft: 'var(--accent-cyan-soft)',
    fg: 'var(--accent-cyan-fg)',
    stroke: 'var(--accent-cyan-stroke)',
  },
  teal: {
    soft: 'var(--accent-teal-soft)',
    fg: 'var(--accent-teal-fg)',
    stroke: 'var(--accent-teal-stroke)',
  },
  purple: {
    soft: 'var(--accent-purple-soft)',
    fg: 'var(--accent-purple-fg)',
    stroke: 'var(--accent-purple-stroke)',
  },
  rose: { soft: 'var(--error-soft)', fg: 'var(--error-lip)', stroke: 'var(--error)' },
};

const HR_ZONE_META = [
  { label: 'Z1 恢復', color: '#94a3b8' },
  { label: 'Z2 有氧', color: '#38bdf8' },
  { label: 'Z3 節奏', color: '#f59e0b' },
  { label: 'Z4 閾值', color: '#f97316' },
  { label: 'Z5 極限', color: '#ef4444' },
] as const;

function formatMinutesCompact(min: number): string {
  if (min >= 120) return `${(min / 60).toFixed(1)}h`;
  return `${Math.round(min)}分`;
}

function windowLabel(w: SportTimeWindow): string {
  if (w === 'all') return '全時段';
  return `近 ${w} 天`;
}

function formatMetricValue(metric: SportTrendMetric, val: number): string {
  switch (metric) {
    case 'pace': {
      const rounded = Math.round(val);
      return `${Math.floor(rounded / 60)}:${(rounded % 60).toString().padStart(2, '0')}`;
    }
    case 'swimPace': {
      const rounded = Math.round(val);
      return `${Math.floor(rounded / 60)}:${(rounded % 60).toString().padStart(2, '0')}`;
    }
    case 'distance':
      return val >= 10 ? val.toFixed(1) : val.toFixed(2);
    case 'speed':
    case 'maxSpeed':
    case 'aerobicTe':
    case 'anaerobicTe':
    case 'rir':
    case 'garminLoad':
    case 'hrTss':
      return val.toFixed(1);
    case 'ef':
      return val.toFixed(2);
    case 'duration':
    case 'movingDuration':
    case 'z45':
      return `${Math.round(val)}m`;
    case 'z45Pct':
      return `${Math.round(val)}%`;
    case 'au':
    case 'hr':
    case 'maxHr':
    case 'calories':
    case 'elevationGain':
    case 'elevationLoss':
    case 'cadence':
    case 'power':
    case 'sets':
    case 'reps':
    case 'volumeLoad':
    case 'bodyBatteryDelta':
    case 'laps':
      return `${Math.round(val)}`;
  }
}

function formatExerciseLabel(category: string, subCategory?: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/_/g, ' ');
  return subCategory ? `${clean(category)} (${clean(subCategory)})` : clean(category);
}

/**
 * Scientifically accurate PoP badge styling (Coach CSCS 4-polarity rule):
 * - Volume/Load: neutral blue/gray; acute spike > +25% shows amber caution.
 * - Positive efficiency (EF/speed): up = green, down = neutral/amber.
 * - Inverted pace: faster (negative sec) = green, slower = neutral.
 * - HR/context: strictly neutral.
 */
function renderVolumeDeltaPill(pct: number | null, isRestorative = false) {
  if (pct === null || !Number.isFinite(pct)) return null;
  if (isRestorative) {
    return (
      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-[var(--accent-teal-soft)] text-[var(--accent-teal-fg)]">
        {pct >= 0 ? `↗ +${Math.round(pct)}%` : `→ ${Math.round(pct)}%`}
      </span>
    );
  }
  const rounded = Math.round(pct);
  if (rounded > 25) {
    return (
      <span
        className="px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-[var(--warning-soft)] text-[var(--warning-lip)]"
        title="較前一期增量超過 25%，建議留意恢復節奏"
      >
        ↗ +{rounded}%
      </span>
    );
  }
  return (
    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums bg-[var(--bg)] text-[var(--muted)] border border-[var(--border)]">
      {rounded > 0 ? `↗ +${rounded}%` : rounded < 0 ? `↘ ${rounded}%` : '→ 0%'}
    </span>
  );
}

function MiniCardSparkline({
  points,
  color,
  invertY,
}: {
  points: number[];
  color: string;
  invertY?: boolean;
}) {
  const w = 104;
  const h = 34;
  const pad = 4;

  if (points.length === 0) {
    return <div className="h-[34px] w-[104px]" />;
  }
  if (points.length === 1) {
    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-[104px] h-[34px] shrink-0" aria-hidden="true">
        <line
          x1={pad}
          y1={h / 2}
          x2={w - pad}
          y2={h / 2}
          stroke="var(--border)"
          strokeWidth="1.5"
          strokeDasharray="3 3"
        />
        <circle cx={w / 2} cy={h / 2} r="3.5" fill={color} stroke="var(--card)" strokeWidth="1.5" />
      </svg>
    );
  }

  const sliced = points.slice(-16);
  const minRaw = Math.min(...sliced);
  const maxRaw = Math.max(...sliced);
  const span = Math.max(0.01, maxRaw - minRaw);
  const n = sliced.length;
  const sx = (i: number) => pad + (i / (n - 1)) * (w - pad * 2);
  const sy = (v: number) => {
    const ratio = (v - minRaw) / span;
    return invertY ? pad + ratio * (h - pad * 2) : h - pad - ratio * (h - pad * 2);
  };
  const linePts = sliced.map((v, i) => `${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(' ');
  const areaD = `M${sx(0).toFixed(1)},${h - pad} L${sliced
    .map((v, i) => `${sx(i).toFixed(1)},${sy(v).toFixed(1)}`)
    .join(' L')} L${sx(n - 1).toFixed(1)},${h - pad} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-[104px] h-[34px] shrink-0" aria-hidden="true">
      {!invertY && <path d={areaD} fill={color} opacity="0.14" />}
      <polyline
        points={linePts}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={sx(n - 1)}
        cy={sy(sliced[n - 1]!)}
        r="3.2"
        fill={color}
        stroke="var(--card)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function SportsView({
  bundle,
  loggedWorkoutIds,
  isCloudMode = false,
  onSyncActivities365,
  onOpenWorkoutLogger,
  onShowInfo,
}: Props) {
  const [timeWindow, setTimeWindow] = useState<SportTimeWindow>(30);
  const [searchQuery, setSearchQuery] = useState('');
  const [mixMode, setMixMode] = useState<'minutes' | 'sessions' | 'au'>('minutes');
  const [showAllSportsCards, setShowAllSportsCards] = useState(false);
  const [feedVisibleCount, setFeedVisibleCount] = useState(6);
  const [track, setTrack] = useState<'srpe' | 'aerobic'>('srpe');

  // Drill-down states
  const [selectedSportKey, setSelectedSportKey] = useState<string | null>(null);
  const [detailMetric, setDetailMetric] = useState<SportTrendMetric>('au');
  const [moreMetricsOpen, setMoreMetricsOpen] = useState(false);
  const [granularityOverride, setGranularityOverride] = useState<SportGranularity | null>(null);
  const [inspectedIdx, setInspectedIdx] = useState<number | null>(null);
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [expandedExercisesForId, setExpandedExercisesForId] = useState<string | null>(null);
  const [detailVisibleCount, setDetailVisibleCount] = useState(15);

  // 365-day fast activity backfill banner state
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [backfilling365, setBackfilling365] = useState(false);
  const [backfillDoneMsg, setBackfillDoneMsg] = useState<string | null>(null);
  const [backfillErrMsg, setBackfillErrMsg] = useState<string | null>(null);

  const sb = bundle.sportBreakdown;
  const latestRecordDate = bundle.records[bundle.records.length - 1]?.date;

  // All-time analytics (used for drill-down sport meta fallback when empty in current window)
  const allTimeAnalytics = useMemo(
    () => computeSportWindowAnalytics(bundle.records, bundle.profile, 'all'),
    [bundle.records, bundle.profile]
  );

  // Current window analytics (with optional keyword search)
  const windowAnalytics = useMemo(
    () =>
      computeSportWindowAnalytics(bundle.records, bundle.profile, timeWindow, {
        searchQuery,
      }),
    [bundle.records, bundle.profile, timeWindow, searchQuery]
  );

  // Quick lookup from (date::id) -> WorkoutSummary for opening the sRPE logger from anywhere
  const workoutLookup = useMemo(() => {
    const map = new Map<string, WorkoutSummary>();
    for (const r of bundle.records) {
      for (const w of r.garmin.workouts) {
        map.set(`${r.date}::${w.id}`, w);
      }
    }
    return map;
  }, [bundle.records]);

  const categories = windowAnalytics.categories;
  const selectedCategory = useMemo(
    () => categories.find((c) => c.key === selectedSportKey) ?? null,
    [categories, selectedSportKey]
  );
  const selectedAllTimeCategory = useMemo(
    () => allTimeAnalytics.categories.find((c) => c.key === selectedSportKey) ?? null,
    [allTimeAnalytics.categories, selectedSportKey]
  );

  // Coverage check using activityCoverageStartDate (Architect fix: never use records.length for sparse history!)
  const needsCoverageBackfill = useMemo(() => {
    if (bannerDismissed || !latestRecordDate) return false;
    if (timeWindow === 7) return false;
    const targetDays = timeWindow === 'all' ? 365 : timeWindow;
    const targetStart = shiftIsoDate(latestRecordDate, -(targetDays - 1));
    const coveredFrom =
      bundle.syncStatus?.activityCoverageStartDate ?? windowAnalytics.earliestVaultDate;
    if (!coveredFrom) return true;
    // Allow 10-day grace tolerance
    const graceTarget = shiftIsoDate(targetStart, 10);
    return coveredFrom > graceTarget;
  }, [
    bannerDismissed,
    latestRecordDate,
    timeWindow,
    bundle.syncStatus?.activityCoverageStartDate,
    windowAnalytics.earliestVaultDate,
  ]);

  const handleChangeWindow = (next: SportTimeWindow) => {
    setTimeWindow(next);
    setInspectedIdx(null);
    setGranularityOverride(null);
    setFeedVisibleCount(6);
    setDetailVisibleCount(15);
  };

  const openSportDetail = (cat: SportCategoryAnalytics) => {
    setSelectedSportKey(cat.key);
    setDetailMetric(getDefaultMetricForCategory(cat));
    setMoreMetricsOpen(false);
    setGranularityOverride(null);
    setInspectedIdx(null);
    setExpandedSessionId(null);
    setDetailVisibleCount(15);
  };

  const handleTriggerBackfill365 = async () => {
    if (!onSyncActivities365 || backfilling365) return;
    setBackfilling365(true);
    setBackfillErrMsg(null);
    setBackfillDoneMsg(null);
    try {
      const res = await onSyncActivities365();
      setBackfillDoneMsg(
        `已補齊 ${res.activitiesFetched} 筆運動（最早 ${res.start ?? '近一年'}）${
          res.driveSyncQueued ? ' · Drive 備份將在背景完成' : ''
        }`
      );
    } catch (err) {
      setBackfillErrMsg(err instanceof Error ? err.message : '活動補抓失敗，請稍後再試');
    } finally {
      setBackfilling365(false);
    }
  };

  // Dual-track load chart slice synchronized to timeWindow (7d uses 30d background with 7d highlight)
  const loadChartDays = timeWindow === 7 ? 30 : timeWindow === 'all' ? 365 : timeWindow;
  const loadCutoff = latestRecordDate ? shiftIsoDate(latestRecordDate, -(loadChartDays - 1)) : '';
  const srpeSlice = useMemo(
    () => (loadCutoff ? bundle.srpeTrack.filter((d) => d.date >= loadCutoff) : bundle.srpeTrack.slice(-30)),
    [bundle.srpeTrack, loadCutoff]
  );
  const pmcSlice = useMemo(
    () => (loadCutoff ? bundle.pmcTrack.filter((d) => d.date >= loadCutoff) : bundle.pmcTrack.slice(-30)),
    [bundle.pmcTrack, loadCutoff]
  );
  const latestSrpe = srpeSlice[srpeSlice.length - 1];
  const latestPmc = pmcSlice[pmcSlice.length - 1];

  const renderTimeWindowBar = (compact = false) => (
    <div
      role="tablist"
      aria-label="運動統計時間範圍"
      className="p-1 rounded-2xl bg-[var(--card)] border-2 border-[var(--border)] border-b-[3px] border-b-[var(--border-lip)] grid grid-cols-5 gap-1"
    >
      {TIME_WINDOWS.map((tw) => {
        const active = timeWindow === tw.id;
        return (
          <button
            key={String(tw.id)}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => handleChangeWindow(tw.id)}
            className={`${
              compact ? 'py-1 text-[10px]' : 'py-1.5 text-[11px]'
            } rounded-xl font-black whitespace-nowrap cursor-pointer transition-all ${
              active
                ? 'bg-[var(--primary)] text-[var(--primary-fg)] shadow-[0_2px_0_var(--primary-lip)]'
                : 'text-[var(--muted)] hover:bg-[var(--bg)]'
            }`}
          >
            {tw.label}
          </button>
        );
      })}
    </div>
  );

  const renderCoverageBanner = () => {
    if (!needsCoverageBackfill && !backfilling365 && !backfillDoneMsg && !backfillErrMsg) {
      return null;
    }

    if (backfillDoneMsg) {
      return (
        <div className="cartoon-card px-3.5 py-2.5 bg-[var(--success-soft)] border-[var(--success)] flex items-center justify-between gap-2 text-xs font-extrabold">
          <span className="text-[var(--success-lip)]">✓ {backfillDoneMsg}</span>
          <button
            type="button"
            onClick={() => setBackfillDoneMsg(null)}
            className="text-[var(--success-lip)] font-black px-1.5 cursor-pointer"
            aria-label="關閉提示"
          >
            ✕
          </button>
        </div>
      );
    }

    if (!isCloudMode || !onSyncActivities365) {
      return (
        <div className="px-3 py-2 rounded-xl bg-[var(--card)] border border-[var(--border)] flex items-center justify-between gap-2 text-[11px] font-bold text-[var(--muted)]">
          <span>
            📦 目前涵蓋最早至 {windowAnalytics.earliestVaultDate ?? '—'}（連結雲端 Garmin 可一鍵補抓 365 天活動）
          </span>
          <button
            type="button"
            onClick={() => setBannerDismissed(true)}
            className="px-1.5 font-black cursor-pointer"
            aria-label="收合提示"
          >
            ✕
          </button>
        </div>
      );
    }

    return (
      <div className="cartoon-card p-3 bg-[var(--secondary)]/75 border-[var(--primary)]/45 space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-[var(--secondary-fg)] leading-snug">
            {backfilling365 ? (
              <span className="inline-flex items-center gap-1.5 animate-pulse">
                ⚡ 正在從 Garmin 快抓過去 365 天運動活動（約 3 秒）…
              </span>
            ) : (
              <span>
                📦 目前活動紀錄最早至{' '}
                <span className="tabular-nums">{windowAnalytics.earliestVaultDate ?? '—'}</span>
                ，補抓後可完整看半年／一年專項趨勢
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={backfilling365}
              onClick={handleTriggerBackfill365}
              className="btn-3d btn-3d-primary px-3 py-1.5 text-xs"
            >
              {backfilling365 ? '快抓中…' : '⚡ 補抓 365 天活動'}
            </button>
            {!backfilling365 && (
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                className="btn-3d btn-3d-ghost w-8 h-8 text-xs"
                aria-label="暫時收合"
              >
                ✕
              </button>
            )}
          </div>
        </div>
        {backfillErrMsg && (
          <div className="text-[11px] font-extrabold text-[var(--error)]">✕ {backfillErrMsg}</div>
        )}
      </div>
    );
  };

  const renderAcwrSvg = () => {
    if (srpeSlice.length < 2) return null;
    const w = 340;
    const h = 152;
    const xStart = 30;
    const xEnd = 328;
    const n = srpeSlice.length;
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const mapY = (v: number) => 126 - (Math.max(0, Math.min(2.0, v)) / 2.0) * 106;

    let pathD = '';
    srpeSlice.forEach((d, i) => {
      if (d.uncoupledAcwr === null) return;
      const prevNull = i === 0 || srpeSlice[i - 1]!.uncoupledAcwr === null;
      pathD += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapY(d.uncoupledAcwr).toFixed(1)} `;
    });

    const highlight7Start = timeWindow === 7 && n > 7 ? scaleX(n - 7) : null;

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" role="img" aria-label="ACWR 走勢圖">
        {highlight7Start !== null && (
          <rect
            x={highlight7Start}
            y="18"
            width={xEnd - highlight7Start}
            height="108"
            fill="var(--primary)"
            opacity="0.1"
            rx="6"
          />
        )}
        <rect
          x={xStart}
          y={mapY(1.3)}
          width={xEnd - xStart}
          height={mapY(0.8) - mapY(1.3)}
          fill="var(--success)"
          opacity="0.16"
          rx="4"
        />
        <line
          x1={xStart}
          y1={mapY(1.5)}
          x2={xEnd}
          y2={mapY(1.5)}
          stroke="var(--error)"
          strokeWidth="1.4"
          strokeDasharray="4 3"
        />
        <text x="26" y={mapY(1.5) + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--error)">
          1.5
        </text>
        <text x="26" y={mapY(1.3) + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--success)">
          1.3
        </text>
        <text x="26" y={mapY(0.8) + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--success)">
          0.8
        </text>
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke="var(--chart-6)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        <text x={xStart} y="144" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          {srpeSlice[0]?.date.slice(5)}
        </text>
        <text x={xEnd} y="144" textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          {srpeSlice[srpeSlice.length - 1]?.date.slice(5)}
        </text>
      </svg>
    );
  };

  const renderPmcSvg = () => {
    if (pmcSlice.length < 2) return null;
    const w = 340;
    const h = 152;
    const xStart = 30;
    const xEnd = 328;
    const n = pmcSlice.length;
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const maxLoad = Math.max(...pmcSlice.map((p) => Math.max(p.ctl42d, p.atl7d)), 30) * 1.15;
    const mapLoadY = (v: number) => 126 - (v / (maxLoad || 1)) * 104;
    const mapTsbY = (v: number) => 106 - Math.max(-30, Math.min(25, v)) * 0.9;

    const ctlPts = pmcSlice
      .map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.ctl42d).toFixed(1)}`)
      .join(' ');
    const atlPts = pmcSlice
      .map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.atl7d).toFixed(1)}`)
      .join(' ');

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" role="img" aria-label="有氧 PMC 圖表">
        <line x1={xStart} y1="106" x2={xEnd} y2="106" stroke="var(--border)" strokeDasharray="3 3" />
        <text x="26" y="26" textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          {Math.round(maxLoad)}
        </text>
        <text x="26" y="128" textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          0
        </text>
        {pmcSlice.map((p, i) => {
          const y0 = 106;
          const y1 = mapTsbY(p.tsb);
          const barW = Math.max(2, Math.min(8, (xEnd - xStart) / n - 1.5));
          return (
            <rect
              key={p.date}
              x={scaleX(i) - barW / 2}
              y={Math.min(y0, y1)}
              width={barW}
              height={Math.max(1.5, Math.abs(y1 - y0))}
              rx="1.5"
              fill={p.tsb >= 0 ? 'var(--success)' : 'var(--warning)'}
              opacity="0.32"
            />
          );
        })}
        <polyline
          points={ctlPts}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={atlPts}
          fill="none"
          stroke="var(--chart-5)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text x={xStart} y="144" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          {pmcSlice[0]?.date.slice(5)}
        </text>
        <text x={xEnd} y="144" textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
          {pmcSlice[pmcSlice.length - 1]?.date.slice(5)}
        </text>
      </svg>
    );
  };

  // Interactive per-sport SVG chart (340x176 crisp mobile viewBox + docked callout + touch scrub!)
  const renderInteractiveSportTrend = (
    cat: SportCategoryAnalytics,
    metricMeta: MetricSemantics,
    effectiveGranularity: SportGranularity,
    series: SportSeriesBucket[]
  ) => {
    const accent = ACCENT_STYLES[cat.accent];
    const metric = metricMeta.id;
    const isInverted = metricMeta.invertYAxis;

    if (series.length === 0) {
      return (
        <div className="p-6 text-center text-xs font-bold text-[var(--muted)] rounded-2xl bg-[var(--bg)]">
          此指標在{windowLabel(timeWindow)}尚無足夠數據，請切換其他指標查看。
        </div>
      );
    }

    const vals = series.map((s) => s.value);
    const minRaw = Math.min(...vals);
    const maxRaw = Math.max(...vals);
    const avgVal = vals.reduce((a, b) => a + b, 0) / vals.length;
    const bestVal = isInverted ? minRaw : maxRaw;

    const w = 340;
    const h = 176;
    const xStart = 38;
    const xEnd = 326;
    const yTop = 22;
    const yBottom = 144;

    const yMin = isInverted
      ? Math.max(0, minRaw - Math.max(12, (maxRaw - minRaw) * 0.2))
      : metric === 'hr' || metric === 'maxHr' || metric === 'cadence' || metric === 'ef'
        ? Math.max(0, minRaw - Math.max(5, (maxRaw - minRaw) * 0.25))
        : 0;
    const yMax = isInverted
      ? maxRaw + Math.max(12, (maxRaw - minRaw) * 0.2)
      : maxRaw + Math.max(1, (maxRaw - yMin) * 0.18);
    const span = Math.max(0.01, yMax - yMin);

    const mapY = (v: number) => {
      const ratio = (v - yMin) / span;
      return isInverted ? yTop + ratio * (yBottom - yTop) : yBottom - ratio * (yBottom - yTop);
    };

    const n = series.length;
    const scaleX = (i: number) =>
      n === 1 ? (xStart + xEnd) / 2 : xStart + (i / (n - 1)) * (xEnd - xStart);
    const barW = Math.min(26, Math.max(5, ((xEnd - xStart) / Math.max(n, 4)) * 0.48));
    const avgY = mapY(avgVal);

    const activeIdx =
      inspectedIdx !== null && inspectedIdx >= 0 && inspectedIdx < n ? inspectedIdx : null;
    const activeBucket = activeIdx !== null ? series[activeIdx]! : null;

    const linePoints = series
      .map((s, i) => `${scaleX(i).toFixed(1)},${mapY(s.value).toFixed(1)}`)
      .join(' ');
    const areaPath =
      n >= 2
        ? `M${scaleX(0).toFixed(1)},${yBottom} L${series
            .map((s, i) => `${scaleX(i).toFixed(1)},${mapY(s.value).toFixed(1)}`)
            .join(' L')} L${scaleX(n - 1).toFixed(1)},${yBottom} Z`
        : '';

    const handleScrub = (e: ReactPointerEvent<SVGSVGElement>) => {
      if (n === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const relX = ((e.clientX - rect.left) / rect.width) * w;
      if (n === 1) {
        setInspectedIdx(0);
        return;
      }
      const clamped = Math.max(xStart, Math.min(xEnd, relX));
      const idx = Math.round(((clamped - xStart) / (xEnd - xStart)) * (n - 1));
      setInspectedIdx(Math.max(0, Math.min(n - 1, idx)));
    };

    const unitSuffix = metricMeta.unit ? ` ${metricMeta.unit}` : '';
    const granUnit =
      effectiveGranularity === 'session' ? '次' : effectiveGranularity === 'week' ? '週' : '個月';

    // Pick at most 5 evenly spaced X-axis date ticks
    const tickIndices = new Set<number>();
    if (n <= 5) {
      for (let i = 0; i < n; i++) tickIndices.add(i);
    } else {
      tickIndices.add(0);
      tickIndices.add(n - 1);
      const step = (n - 1) / 3;
      tickIndices.add(Math.round(step));
      tickIndices.add(Math.round(step * 2));
    }

    return (
      <div className="space-y-2">
        {/* Docked Inspect Callout Bar (Fixed height, zero clipping on 360px phones) */}
        <div
          aria-live="polite"
          className="min-h-[44px] px-3 py-1.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] flex items-center justify-between gap-2 text-xs"
        >
          {activeBucket ? (
            <>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-black text-[var(--fg)] tabular-nums">
                    {activeBucket.dateRangeLabel}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full font-black tabular-nums text-[11px]"
                    style={{ background: accent.soft, color: accent.fg }}
                  >
                    {formatMetricValue(metric, activeBucket.value)}
                    {unitSuffix}
                  </span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] truncate tabular-nums">
                  {effectiveGranularity === 'session' && activeBucket.samplePoint
                    ? `${activeBucket.samplePoint.name}${activeBucket.avgHr ? ` · 均心率 ${activeBucket.avgHr}` : ''}`
                    : `${activeBucket.sessionCount} 次 · 總時長 ${formatMinutesCompact(activeBucket.totalMinutes)}${
                        activeBucket.avgHr ? ` · 均心率 ${activeBucket.avgHr}` : ''
                      }`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedIdx(null)}
                className="w-7 h-7 rounded-xl bg-[var(--card)] border border-[var(--border)] text-[11px] font-black text-[var(--muted)] shrink-0 cursor-pointer"
                aria-label="取消選取"
              >
                ✕
              </button>
            </>
          ) : (
            <>
              <div className="min-w-0 tabular-nums">
                <span className="font-extrabold text-[var(--fg)]">
                  均值 {formatMetricValue(metric, avgVal)}
                  {unitSuffix}
                </span>
                <span className="text-[var(--muted)] font-bold">
                  {' '}
                  · {isInverted ? '最快' : '最高'} {formatMetricValue(metric, bestVal)}
                  {unitSuffix} · {n} {granUnit}
                </span>
              </div>
              <span className="text-[10px] font-extrabold text-[var(--primary)] shrink-0">
                點擊看明細
              </span>
            </>
          )}
        </div>

        {/* Crisp 340x176 Touch-Scrubbable SVG */}
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="w-full h-auto select-none cursor-crosshair"
          style={{ touchAction: 'pan-y' }}
          role="img"
          aria-label={`${cat.label} ${metricMeta.label} 趨勢圖，均值 ${formatMetricValue(metric, avgVal)}${unitSuffix}`}
          onPointerDown={handleScrub}
          onPointerMove={(e) => {
            if (e.buttons === 1) handleScrub(e);
          }}
        >
          {/* Baseline */}
          <line x1={xStart} y1={yBottom} x2={xEnd} y2={yBottom} stroke="var(--border)" strokeWidth="1.2" />

          {/* Average Reference Line */}
          {n >= 2 && (
            <line
              x1={xStart}
              y1={avgY}
              x2={xEnd}
              y2={avgY}
              stroke={accent.stroke}
              strokeWidth="1.2"
              strokeDasharray="4 3"
              opacity="0.5"
            />
          )}

          {/* Y-Axis Labels */}
          <text x={xStart - 5} y={yTop + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
            {formatMetricValue(metric, isInverted ? yMin : yMax)}
          </text>
          <text x={xStart - 5} y={yBottom + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
            {formatMetricValue(metric, isInverted ? yMax : yMin)}
          </text>
          {isInverted && (
            <text x={xEnd} y={13} textAnchor="end" fontSize="9" fontWeight="800" fill={accent.fg}>
              ▲ 較快
            </text>
          )}

          {/* Bars (for non-inverted metrics) OR soft area fill (for inverted pace) */}
          {!isInverted &&
            series.map((s, i) => {
              const cx = scaleX(i);
              const cy = mapY(s.value);
              const isSel = activeIdx === i;
              return (
                <rect
                  key={`b-${s.key}`}
                  x={cx - barW / 2}
                  y={cy}
                  width={barW}
                  height={Math.max(3, yBottom - cy)}
                  rx={Math.min(5, barW / 2)}
                  fill={accent.stroke}
                  opacity={isSel ? 0.55 : 0.22}
                />
              );
            })}
          {isInverted && areaPath && <path d={areaPath} fill={accent.stroke} opacity="0.1" />}

          {/* Connecting Trendline */}
          {n >= 2 && (
            <polyline
              points={linePoints}
              fill="none"
              stroke={accent.stroke}
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Active Inspection Crosshair */}
          {activeIdx !== null && (
            <line
              x1={scaleX(activeIdx)}
              y1={yTop - 4}
              x2={scaleX(activeIdx)}
              y2={yBottom}
              stroke={accent.stroke}
              strokeWidth="1.2"
              strokeDasharray="3 2"
              opacity="0.7"
            />
          )}

          {/* Data Points (hide clutter dots when > 24 points unless selected) */}
          {series.map((s, i) => {
            const cx = scaleX(i);
            const cy = mapY(s.value);
            const isSel = activeIdx === i;
            const showDot = n <= 24 || isSel || i === 0 || i === n - 1;
            const showVal =
              isSel || (activeIdx === null && (n <= 7 || i === n - 1 || (s.value === bestVal && n <= 16)));
            return (
              <g key={`p-${s.key}`}>
                {showDot && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isSel ? 5.5 : 3.6}
                    fill="var(--card)"
                    stroke={accent.stroke}
                    strokeWidth={isSel ? 2.8 : 2.2}
                  />
                )}
                {showVal && (
                  <text
                    x={cx}
                    y={Math.max(12, cy - 8)}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="800"
                    fill="var(--fg)"
                  >
                    {formatMetricValue(metric, s.value)}
                  </text>
                )}
                {tickIndices.has(i) && (
                  <text
                    x={cx}
                    y={h - 10}
                    textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                    fontSize="9.5"
                    fontWeight="700"
                    fill="var(--muted)"
                  >
                    {s.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {metric === 'garminLoad' && (
          <div className="text-[10px] font-bold text-[var(--muted)] px-1">
            ℹ️ Garmin EPOC 負荷依心率推估，與全身主觀負荷 sRPE (AU) 獨立計算，大重量低次數重訓時可能偏低。
          </div>
        )}
      </div>
    );
  };

  // Intensity Shift Stacked Bars (Coach-approved colors: Z1-2 Blue, Z3 Amber, Z4-5 Orange-Red)
  const renderHrIntensityShiftSvg = (cat: SportCategoryAnalytics) => {
    const zonePts = cat.points
      .filter((p) => p.hrZoneSeconds && p.hrZoneSeconds.reduce((a, b) => a + b, 0) > 60)
      .slice(-14);
    if (zonePts.length < 3) return null;

    const w = 340;
    const h = 104;
    const xStart = 12;
    const xEnd = 328;
    const barTop = 10;
    const barHeight = 68;
    const n = zonePts.length;
    const slotW = (xEnd - xStart) / n;
    const barW = Math.min(18, Math.max(6, slotW - 5));

    return (
      <div className="space-y-1.5 pt-2 border-t-2 border-[var(--bg)]">
        <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--muted)]">
          <span>近期強度結構變化（近 {zonePts.length} 次）</span>
          <span className="flex items-center gap-2 text-[10px]">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#38bdf8]" />
              Z1–2
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#f59e0b]" />
              Z3
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#ef4444]" />
              Z4–5
            </span>
          </span>
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" role="img" aria-label="心率強度結構走勢">
          {zonePts.map((p, i) => {
            const z = p.hrZoneSeconds!;
            const z12 = (z[0] ?? 0) + (z[1] ?? 0);
            const z3 = z[2] ?? 0;
            const z45 = (z[3] ?? 0) + (z[4] ?? 0);
            const tot = z12 + z3 + z45 || 1;
            const h12 = (z12 / tot) * barHeight;
            const h3 = (z3 / tot) * barHeight;
            const h45 = (z45 / tot) * barHeight;
            const cx = xStart + i * slotW + slotW / 2;
            const showLabel = i === 0 || i === n - 1 || (n <= 7 && i % 2 === 0);
            return (
              <g key={`hz-${p.id}`}>
                <rect x={cx - barW / 2} y={barTop} width={barW} height={h45} fill="#ef4444" rx="2" />
                <rect x={cx - barW / 2} y={barTop + h45} width={barW} height={h3} fill="#f59e0b" />
                <rect
                  x={cx - barW / 2}
                  y={barTop + h45 + h3}
                  width={barW}
                  height={h12}
                  fill="#38bdf8"
                  rx="2"
                />
                {showLabel && (
                  <text
                    x={cx}
                    y={h - 6}
                    textAnchor="middle"
                    fontSize="9"
                    fontWeight="700"
                    fill="var(--muted)"
                  >
                    {p.date.slice(5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    );
  };

  // Expandable Session Row (shared by Drill-Down & Overview feed)
  const renderSessionRow = (p: SportSessionPoint, showSportIcon = false) => {
    const matchedWorkout = workoutLookup.get(`${p.date}::${p.id}`);
    const isManual = p.isManualSrpe || loggedWorkoutIds.has(p.id);
    const isExpanded = expandedSessionId === `${p.date}-${p.id}`;
    const accent = ACCENT_STYLES[p.sportAccent];

    // Collapsed line: max 3 crisp KPIs
    const summaryParts: string[] = [formatMinutesCompact(p.durationMinutes)];
    if (p.distanceKm && p.distanceKm > 0) summaryParts.push(`${p.distanceKm} km`);
    if (p.sportFamily === 'running' && p.avgPaceSecPerKm) {
      summaryParts.push(formatPaceMinSec(p.avgPaceSecPerKm));
    } else if (p.sportFamily === 'snow' && p.elevationLossM) {
      summaryParts.push(`落差 ${p.elevationLossM}m`);
    } else if (p.avgHr) {
      summaryParts.push(`♥ ${p.avgHr}`);
    } else if (p.activeCalories) {
      summaryParts.push(`${Math.round(p.activeCalories)} kcal`);
    }

    const rowKey = `${p.date}-${p.id}`;
    const exercises = p.exerciseSetsSummary ?? [];
    const showAllEx = expandedExercisesForId === rowKey;
    const visibleExercises = showAllEx ? exercises : exercises.slice(0, 4);

    return (
      <div key={rowKey} className="cartoon-card overflow-hidden">
        <div className="px-3.5 py-2.5 flex items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => setExpandedSessionId(isExpanded ? null : rowKey)}
            className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
          >
            {showSportIcon && (
              <span
                className="w-9 h-9 rounded-xl border border-[var(--border)] flex items-center justify-center text-lg shrink-0"
                style={{ background: accent.soft }}
              >
                {p.sportIcon}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-black text-sm truncate">{p.name}</span>
                <span className="text-[11px] font-bold text-[var(--muted)] tabular-nums shrink-0">
                  {p.date.slice(5)}
                </span>
                {p.locationName && (
                  <span className="hidden sm:inline px-1.5 py-0.5 rounded-full bg-[var(--bg)] text-[10px] font-bold text-[var(--muted)] truncate max-w-[110px]">
                    📍{p.locationName}
                  </span>
                )}
              </div>
              <div className="text-xs font-bold text-[var(--muted)] truncate tabular-nums mt-0.5">
                {summaryParts.slice(0, 3).join(' · ')}{' '}
                <span className="text-[10px] text-[var(--primary)]">{isExpanded ? '▲' : '▾'}</span>
              </div>
            </div>
          </button>

          {matchedWorkout && (
            <button
              type="button"
              onClick={() => onOpenWorkoutLogger(matchedWorkout)}
              className={`btn-3d px-2.5 py-1.5 text-[11px] shrink-0 tabular-nums ${
                isManual ? 'btn-3d-soft' : 'btn-3d-ghost'
              }`}
            >
              {isManual ? `✓ ${p.au} AU` : `🤖 ${p.au} AU`}
            </button>
          )}
        </div>

        {isExpanded && (
          <div className="px-3.5 pb-3 pt-2 border-t-2 border-[var(--bg)] bg-[var(--bg)]/45 space-y-2 text-xs">
            {/* Row 1: Core telemetry chips */}
            <div className="flex flex-wrap gap-1.5 text-[11px] font-extrabold tabular-nums">
              {p.rawActivityType && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)] text-[var(--muted)]">
                  {p.sportIcon} {p.sportLabel} ({p.rawActivityType})
                </span>
              )}
              {p.movingDurationMinutes && p.movingDurationMinutes !== p.durationMinutes && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                  實際移動 {formatMinutesCompact(p.movingDurationMinutes)}
                </span>
              )}
              {p.avgHr && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                  ❤️ 均 {p.avgHr}
                  {p.maxHr ? ` / 峰 ${p.maxHr}` : ''} bpm
                </span>
              )}
              {p.activeCalories && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                  🔥 {Math.round(p.activeCalories)} kcal
                </span>
              )}
              {p.bodyBatteryDelta !== null && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                  ⚡ 電量 {p.bodyBatteryDelta > 0 ? `+${p.bodyBatteryDelta}` : p.bodyBatteryDelta}
                </span>
              )}
              {p.activityTrainingLoad && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                  EPOC {p.activityTrainingLoad}
                </span>
              )}
              {p.aerobicTe && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)]">
                  有氧 TE {p.aerobicTe}
                </span>
              )}
              {p.anaerobicTe && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)]">
                  無氧 TE {p.anaerobicTe}
                </span>
              )}
            </div>

            {/* Row 2: Sport-specific dynamics */}
            {(p.avgSpeedKmh ||
              p.maxSpeedKmh ||
              p.elevationGainM ||
              p.elevationLossM ||
              p.avgCadence ||
              p.avgPowerW ||
              p.avgStrideLengthCm ||
              p.lapCount ||
              p.totalSets ||
              p.totalReps ||
              p.volumeLoadKg ||
              p.waterEstimatedMl) && (
              <div className="flex flex-wrap gap-1.5 text-[11px] font-bold text-[var(--muted)] tabular-nums">
                {p.avgSpeedKmh && <span>均速 {p.avgSpeedKmh} km/h</span>}
                {p.maxSpeedKmh && <span>· 極速 {p.maxSpeedKmh} km/h</span>}
                {p.elevationGainM && <span>· 爬升 +{p.elevationGainM}m</span>}
                {p.elevationLossM && <span>· 滑降 -{p.elevationLossM}m</span>}
                {p.lapCount && <span>· {p.lapCount} 趟</span>}
                {p.avgCadence && <span>· 步頻 {p.avgCadence} {p.cadenceUnit ?? 'spm'}</span>}
                {p.avgStrideLengthCm && <span>· 步幅 {p.avgStrideLengthCm} cm</span>}
                {p.avgPowerW && <span>· 跑力 {p.avgPowerW} W</span>}
                {p.avgGroundContactTimeMs && <span>· 觸地 {p.avgGroundContactTimeMs} ms</span>}
                {p.totalSets && <span>· {p.totalSets} 組</span>}
                {p.totalReps && <span>· {p.totalReps} 下</span>}
                {p.volumeLoadKg && <span>· 噸數 {p.volumeLoadKg.toLocaleString()} kg</span>}
                {p.rir !== undefined && <span>· RIR {p.rir}</span>}
                {p.waterEstimatedMl && <span>· 補水 ~{p.waterEstimatedMl} ml</span>}
                {p.muscleGroups?.length ? <span>· 肌群 {p.muscleGroups.join('／')}</span> : null}
              </div>
            )}

            {/* Row 3: Exercise sets summary (capped at 4 + expand) */}
            {exercises.length > 0 && (
              <div className="space-y-1">
                <div className="flex flex-wrap gap-1.5">
                  {visibleExercises.map((ex, idx) => (
                    <span
                      key={`${ex.category}-${idx}`}
                      className="px-2 py-0.5 rounded-lg bg-[var(--card)] border border-[var(--border)] text-[10px] font-bold tabular-nums"
                    >
                      {formatExerciseLabel(ex.category, ex.subCategory)} {ex.sets}組/{ex.reps}下
                      {ex.maxWeightKg ? ` · ${ex.maxWeightKg}kg` : ''}
                    </span>
                  ))}
                </div>
                {exercises.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setExpandedExercisesForId(showAllEx ? null : rowKey)}
                    className="text-[11px] font-extrabold text-[var(--primary)] cursor-pointer"
                  >
                    {showAllEx ? '收合動作清單 ▲' : `展開其餘 ${exercises.length - 4} 個動作 ▾`}
                  </button>
                )}
              </div>
            )}

            {/* Optional quick link to drill-down from Overview */}
            {showSportIcon && (
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const cat = categories.find((c) => c.key === p.sportKey);
                    if (cat) openSportDetail(cat);
                  }}
                  className="text-[11px] font-black text-[var(--primary)] cursor-pointer"
                >
                  看「{p.sportLabel}」完整趨勢 ›
                </button>
                {matchedWorkout && (
                  <button
                    type="button"
                    onClick={() => onOpenWorkoutLogger(matchedWorkout)}
                    className="text-[11px] font-extrabold text-[var(--muted)] cursor-pointer"
                  >
                    調整體感／肌群 ✎
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // =========================================================================
  // DRILL-DOWN VIEW: Detailed Trend & Sports-Science Analysis for Selected Sport
  // =========================================================================
  if (selectedSportKey) {
    // Graceful empty state if switching time window leaves 0 sessions for this sport (never kick user out!)
    if (!selectedCategory) {
      const fallbackMeta = selectedAllTimeCategory;
      return (
        <div className="space-y-4">
          <div className="sticky top-0 z-20 -mx-4 px-4 py-2 bg-[var(--bg)]/95 backdrop-blur border-b-2 border-[var(--border)] space-y-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedSportKey(null)}
                className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs shrink-0"
              >
                ‹ 全部運動
              </button>
              <span className="font-black text-sm truncate">
                {fallbackMeta ? `${fallbackMeta.icon} ${fallbackMeta.label}` : '專項分析'}
              </span>
            </div>
            {renderTimeWindowBar(true)}
          </div>

          <div className="cartoon-card p-6 text-center space-y-3">
            <div className="text-3xl">{fallbackMeta?.icon ?? '🏅'}</div>
            <div className="text-sm font-black">
              「{fallbackMeta?.label ?? selectedSportKey}」在{windowLabel(timeWindow)}尚無紀錄
            </div>
            {fallbackMeta?.lastDate && (
              <div className="text-xs font-bold text-[var(--muted)] tabular-nums">
                最近一次紀錄在 {fallbackMeta.lastDate}（全時段累計 {fallbackMeta.sessions} 次）
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleChangeWindow('all')}
                className="btn-3d btn-3d-primary px-4 py-2 text-xs"
              >
                切到全時段查看
              </button>
              <button
                type="button"
                onClick={() => setSelectedSportKey(null)}
                className="btn-3d btn-3d-ghost px-4 py-2 text-xs"
              >
                回全部運動
              </button>
            </div>
          </div>
        </div>
      );
    }

    const cat = selectedCategory;
    const accent = ACCENT_STYLES[cat.accent];
    const isRestorative = cat.loadTrack === 'recovery';
    const zoneTotalSec = cat.hrZoneTotalsSec.reduce((a, b) => a + b, 0);

    const availableMetrics = getAvailableMetricsForCategory(cat);
    const activeMetricMeta =
      availableMetrics.find((m) => m.id === detailMetric) ?? availableMetrics[0]!;
    const primaryMetrics = availableMetrics.slice(0, 5);
    const secondaryMetrics = availableMetrics.slice(5);
    const activeInSecondary = secondaryMetrics.some((m) => m.id === activeMetricMeta.id);

    // Auto granularity: <=20 pts -> session, 21..60 -> week, >60 -> month
    const autoGranularity: SportGranularity =
      cat.points.length > 60 || timeWindow === 365 || timeWindow === 'all'
        ? cat.points.length > 24
          ? cat.points.length > 60
            ? 'month'
            : 'week'
          : 'session'
        : cat.points.length > 20 || timeWindow === 180
          ? cat.points.length > 16
            ? 'week'
            : 'session'
          : 'session';
    const effectiveGranularity: SportGranularity = granularityOverride ?? autoGranularity;
    const trendSeries = aggregateSportMetricSeries(
      cat.points,
      activeMetricMeta.id,
      effectiveGranularity
    );
    const canAggregate = cat.points.length >= 3;

    const reversedPoints = [...cat.points].reverse();
    const visiblePoints = reversedPoints.slice(0, detailVisibleCount);

    // Pace PoP delta (Coach polarity: faster = negative sec = green)
    const paceDeltaSec = cat.periodComparison?.paceDeltaSec ?? null;

    return (
      <div className="space-y-4">
        {/* Sticky Drill-Down Header + Synchronized Time Window */}
        <div className="sticky top-0 z-20 -mx-4 px-4 py-2 bg-[var(--bg)]/95 backdrop-blur border-b-2 border-[var(--border)] space-y-2">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setSelectedSportKey(null)}
              className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs shrink-0"
            >
              ‹ 全部
            </button>
            <div className="flex items-center gap-1.5">
              {categories.map((c) => {
                const active = c.key === cat.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => openSportDetail(c)}
                    className={`btn-3d px-2.5 py-1.5 text-xs shrink-0 ${
                      active ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                    }`}
                  >
                    <span>{c.icon}</span>
                    <span>{c.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {renderTimeWindowBar(true)}
        </div>

        {/* Sport Hero Header + 4 KPI Grid */}
        <section className="cartoon-hero p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="w-12 h-12 rounded-2xl border-2 border-[var(--ink)] flex items-center justify-center text-2xl shrink-0"
                style={{ background: accent.soft }}
              >
                {cat.icon}
              </span>
              <div className="min-w-0">
                <h2 className="text-lg sm:text-xl font-black tracking-tight truncate">
                  {cat.label}
                </h2>
                <div className="text-[11px] font-bold text-[var(--muted)] tabular-nums">
                  {windowLabel(timeWindow)} · 共 {cat.sessions} 次 · 最近 {cat.lastDate}
                </div>
              </div>
            </div>
            {!isRestorative && cat.periodComparison && cat.periodComparison.prevSessions > 0 && (
              <div className="shrink-0">
                {renderVolumeDeltaPill(cat.periodComparison.loadPct, false)}
              </div>
            )}
            {isRestorative && (
              <span
                className="px-2.5 py-1 rounded-full text-[11px] font-black shrink-0"
                style={{ background: accent.soft, color: accent.fg }}
              >
                主動恢復
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {/* KPI 1: Duration */}
            <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-bold text-[var(--muted)]">⏱ 累計時長</span>
                {renderVolumeDeltaPill(cat.periodComparison?.durationPct ?? null, isRestorative)}
              </div>
              <div className="text-xl font-black tabular-nums mt-0.5">
                {formatMinutesCompact(cat.totalMinutes)}
              </div>
              <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                均 {cat.avgMinutes}分 · 最長 {cat.longestMinutes}分
              </div>
            </div>

            {/* KPI 2: Sport-specific primary volume/performance */}
            {cat.family === 'snow' && cat.totalElevationLossM > 0 ? (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">⛷️ 總滑降落差</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.totalElevationLossM.toLocaleString()} <span className="text-xs font-bold">m</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  {cat.maxSpeedKmh ? `極速 ${cat.maxSpeedKmh} km/h` : `${cat.totalDistanceKm} km`}
                  {cat.totalLaps > 0 ? ` · ${cat.totalLaps} 趟` : ''}
                </div>
              </div>
            ) : cat.family === 'strength' && cat.totalSets > 0 ? (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">🏋️ 累計組數</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.totalSets} <span className="text-xs font-bold">組</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  週均 {cat.weeklySets} 組{cat.totalReps > 0 ? ` · ${cat.totalReps} 下` : ''}
                </div>
              </div>
            ) : cat.totalDistanceKm > 0 ? (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-bold text-[var(--muted)]">🗺️ 總里程</span>
                  {renderVolumeDeltaPill(cat.periodComparison?.distancePct ?? null, isRestorative)}
                </div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.family === 'swimming'
                    ? `${Math.round(cat.totalDistanceKm * 1000).toLocaleString()}`
                    : cat.totalDistanceKm}{' '}
                  <span className="text-xs font-bold">{cat.family === 'swimming' ? 'm' : 'km'}</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  {cat.family === 'running' && cat.avgPaceSecPerKm
                    ? `均配速 ${formatPaceMinSec(cat.avgPaceSecPerKm)}`
                    : cat.family === 'swimming' && cat.swimPaceSecPer100m
                      ? formatSwimPace100m(cat.swimPaceSecPer100m)
                      : cat.avgSpeedKmh
                        ? `均速 ${cat.avgSpeedKmh} km/h`
                        : `消耗 ${cat.totalCalories.toLocaleString()} kcal`}
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">🔥 累計消耗</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.totalCalories > 0 ? cat.totalCalories.toLocaleString() : '—'}{' '}
                  <span className="text-xs font-bold">kcal</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  {cat.sessions > 0 && cat.totalCalories > 0
                    ? `單次均 ${Math.round(cat.totalCalories / cat.sessions)} kcal`
                    : '活動熱量'}
                </div>
              </div>
            )}

            {/* KPI 3: Heart Rate (strictly neutral polarity) */}
            <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">❤️ 平均心率</div>
              <div className="text-xl font-black tabular-nums mt-0.5">
                {cat.avgHr ?? '—'} <span className="text-xs font-bold">bpm</span>
              </div>
              <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                峰值 {cat.peakHr ?? '—'}
                {cat.periodComparison?.hrDelta !== null && cat.periodComparison?.hrDelta !== undefined
                  ? ` · 較前期 ${cat.periodComparison.hrDelta > 0 ? '+' : ''}${cat.periodComparison.hrDelta}`
                  : ''}
              </div>
            </div>

            {/* KPI 4: Load / Recovery */}
            {isRestorative ? (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">🧘 完成頻率</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.sessions} <span className="text-xs font-bold">次</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  {cat.totalCalories > 0 ? `累計 ${cat.totalCalories} kcal` : '穩定副交感恢復'}
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">⚡ 單次均負荷</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.avgAuPerSession} <span className="text-xs font-bold">AU</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  累計 {cat.srpeTotalAu.toLocaleString()} AU
                  {cat.totalBbDrain > 0 ? ` · 耗電 ${cat.totalBbDrain}⚡` : ''}
                </div>
              </div>
            )}
          </div>

          {/* Sport-specific bonus telemetry chips */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-extrabold tabular-nums">
            {cat.family === 'running' && cat.key !== 'trail_running' && cat.efficiencyFactor !== null && (
              <span
                className={`px-2.5 py-1 rounded-full ${
                  cat.efTrendPct !== null && cat.efTrendPct > 0
                    ? 'bg-[var(--success-soft)] text-[var(--success-lip)]'
                    : 'bg-[var(--secondary)] text-[var(--secondary-fg)]'
                }`}
              >
                有氧效率 EF {cat.efficiencyFactor}
                {cat.efTrendPct !== null
                  ? ` (${cat.efTrendPct >= 0 ? '+' : ''}${cat.efTrendPct}%)`
                  : ''}
              </span>
            )}
            {cat.family === 'running' && paceDeltaSec !== null && Math.abs(paceDeltaSec) >= 2 && (
              <span
                className={`px-2.5 py-1 rounded-full ${
                  paceDeltaSec < 0
                    ? 'bg-[var(--success-soft)] text-[var(--success-lip)]'
                    : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)]'
                }`}
              >
                較前期配速{paceDeltaSec < 0 ? `快 ${Math.abs(paceDeltaSec)}"/km` : `慢 ${paceDeltaSec}"/km`}
              </span>
            )}
            {cat.avgPowerW !== null && (
              <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]">
                ⚡ 均功率 {cat.avgPowerW} W
              </span>
            )}
            {cat.avgCadence !== null && (
              <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]">
                👟 均步頻 {cat.avgCadence} {cat.cadenceUnit ?? 'spm'}
              </span>
            )}
            {cat.totalElevationGainM > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]">
                ⛰️ 累計爬升 +{cat.totalElevationGainM.toLocaleString()} m
              </span>
            )}
            {cat.totalVolumeLoadKg > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-[var(--success-soft)] text-[var(--success-lip)]">
                🏋️ 總噸數 {cat.totalVolumeLoadKg.toLocaleString()} kg
              </span>
            )}
            {cat.avgRir !== null && (
              <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]">
                均 RIR {cat.avgRir}
              </span>
            )}
            {cat.locations.map((loc) => (
              <span
                key={loc}
                className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]"
              >
                📍 {loc}
              </span>
            ))}
            {cat.recentMuscleGroups72h.map((mg) => (
              <span
                key={mg}
                className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]"
              >
                72h {mg}
              </span>
            ))}
          </div>

          {cat.topExercises.length > 0 && (
            <div className="pt-2 border-t-2 border-[var(--bg)] space-y-1">
              <div className="text-[11px] font-extrabold text-[var(--muted)]">常見動作分佈</div>
              <div className="flex flex-wrap gap-1.5">
                {cat.topExercises.map((ex) => (
                  <span
                    key={ex.category}
                    className="px-2 py-0.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-[10px] font-bold tabular-nums"
                  >
                    {formatExerciseLabel(ex.category)} · {ex.sets}組/{ex.reps}下
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Core Interactive Multi-Metric Trend Chart (4-5 primary chips + More drawer + Adaptive Granularity) */}
        <section className="cartoon-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-black">📈 {cat.label}趨勢走勢</h3>
            {/* Granularity 3-way switch */}
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-[var(--bg)] border border-[var(--border)]">
              {(
                [
                  { id: 'session', label: '逐次' },
                  { id: 'week', label: '每週' },
                  { id: 'month', label: '每月' },
                ] as const
              ).map((g) => {
                const active = effectiveGranularity === g.id;
                const disabled = g.id !== 'session' && !canAggregate;
                return (
                  <button
                    key={g.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setGranularityOverride(g.id);
                      setInspectedIdx(null);
                    }}
                    className={`px-2 py-1 rounded-lg text-[10px] font-black cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                        : 'text-[var(--muted)]'
                    }`}
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Primary 4-5 Metric Chips + More Drawer Toggle */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {primaryMetrics.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setDetailMetric(m.id);
                  setInspectedIdx(null);
                }}
                className={`btn-3d px-2.5 py-1 text-[11px] shrink-0 ${
                  activeMetricMeta.id === m.id
                    ? 'btn-3d-primary'
                    : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                {m.shortLabel}
              </button>
            ))}
            {activeInSecondary && (
              <button
                type="button"
                onClick={() => setMoreMetricsOpen((v) => !v)}
                className="btn-3d btn-3d-primary px-2.5 py-1 text-[11px] shrink-0"
              >
                {activeMetricMeta.shortLabel}
              </button>
            )}
            {secondaryMetrics.length > 0 && (
              <button
                type="button"
                onClick={() => setMoreMetricsOpen((v) => !v)}
                className="btn-3d btn-3d-soft px-2.5 py-1 text-[11px] shrink-0"
              >
                {moreMetricsOpen ? '收合 ▲' : `更多 (${secondaryMetrics.length}) ▾`}
              </button>
            )}
          </div>

          {moreMetricsOpen && secondaryMetrics.length > 0 && (
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {secondaryMetrics.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setDetailMetric(m.id);
                    setInspectedIdx(null);
                    setMoreMetricsOpen(false);
                  }}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold text-left cursor-pointer border ${
                    activeMetricMeta.id === m.id
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary-lip)]'
                      : 'bg-[var(--card)] text-[var(--fg)] border-[var(--border)]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}

          {renderInteractiveSportTrend(cat, activeMetricMeta, effectiveGranularity, trendSeries)}

          {cat.points.length === 1 && (
            <div className="text-[11px] font-bold text-[var(--muted)] text-center">
              此區間累積 1 次紀錄，再完成 1 次即可呈現前後期走勢曲線！
            </div>
          )}
        </section>

        {/* Heart Rate Zone Distribution + Intensity Shift Trend + TE */}
        {(zoneTotalSec > 0 || cat.avgAerobicTe !== null || cat.avgAnaerobicTe !== null) && (
          <section className="cartoon-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black">💓 心率區間與訓練效果</h3>
              {!isRestorative && cat.highIntensityZ45Minutes > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-[11px] font-black tabular-nums">
                  Z4–Z5 高強度 {cat.highIntensityZ45Minutes} 分
                </span>
              )}
            </div>

            {(cat.family === 'strength' || cat.family === 'mobility') && (
              <div className="text-[11px] font-bold text-[var(--muted)]">
                ℹ️ 心率僅反映心肺代謝與組間休息密度，肌力與活動度成效請以組數、RIR 與動作控制為主。
              </div>
            )}

            {zoneTotalSec > 0 && (
              <div className="space-y-2">
                <div className="w-full h-4 rounded-full overflow-hidden flex border-2 border-[var(--ink)] bg-[var(--bg)]">
                  {cat.hrZoneTotalsSec.map((sec, idx) => {
                    const pct = (sec / zoneTotalSec) * 100;
                    if (pct < 1) return null;
                    return (
                      <div
                        key={HR_ZONE_META[idx]!.label}
                        style={{ width: `${pct}%`, background: HR_ZONE_META[idx]!.color }}
                        title={`${HR_ZONE_META[idx]!.label}: ${Math.round(sec / 60)}分 (${Math.round(pct)}%)`}
                      />
                    );
                  })}
                </div>
                <div className="grid grid-cols-5 gap-1 text-center text-[10px] font-extrabold tabular-nums">
                  {cat.hrZoneTotalsSec.map((sec, idx) => {
                    const pct = Math.round((sec / zoneTotalSec) * 100);
                    return (
                      <div
                        key={HR_ZONE_META[idx]!.label}
                        className="p-1.5 rounded-xl bg-[var(--bg)] border border-[var(--border)]"
                      >
                        <div className="flex items-center justify-center gap-1 text-[var(--muted)]">
                          <span
                            className="w-2 h-2 rounded-full inline-block"
                            style={{ background: HR_ZONE_META[idx]!.color }}
                          />
                          Z{idx + 1}
                        </div>
                        <div className="text-xs font-black mt-0.5">{pct}%</div>
                        <div className="text-[9px] text-[var(--muted)]">{Math.round(sec / 60)}分</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {renderHrIntensityShiftSvg(cat)}

            {(cat.avgAerobicTe !== null || cat.avgAnaerobicTe !== null) && (
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="p-2.5 rounded-2xl bg-[var(--secondary)]/65 border border-[var(--primary)]/30">
                  <div className="text-[11px] font-extrabold text-[var(--secondary-fg)]">
                    🫁 平均有氧效果 (TE)
                  </div>
                  <div className="text-lg font-black text-[var(--secondary-fg)] tabular-nums">
                    {cat.avgAerobicTe ?? '—'} <span className="text-[11px] font-bold">/ 5.0</span>
                  </div>
                </div>
                <div className="p-2.5 rounded-2xl bg-[var(--warning-soft)] border border-[var(--warning)]/35">
                  <div className="text-[11px] font-extrabold text-[var(--warning-lip)]">
                    ⚡ 平均無氧效果 (TE)
                  </div>
                  <div className="text-lg font-black text-[var(--warning-lip)] tabular-nums">
                    {cat.avgAnaerobicTe ?? '—'} <span className="text-[11px] font-bold">/ 5.0</span>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Fox Coach Sport-Specific Insights */}
        {cat.insights.length > 0 && (
          <section className="cartoon-card p-4 space-y-2.5">
            <h3 className="text-sm font-black">🦊 狐狸教練專項分析</h3>
            <ul className="space-y-2">
              {cat.insights.map((line, i) => (
                <li
                  key={i}
                  className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-bold leading-relaxed text-[var(--fg)]"
                >
                  {line}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Full History List for This Sport (Expandable + Paginated) */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-sm font-black">
              📋 {cat.label}紀錄（{cat.points.length} 筆）
            </h3>
            <span className="text-[11px] font-bold text-[var(--muted)]">點左側展開明細 · 右側調負荷</span>
          </div>

          <div className="space-y-2">{visiblePoints.map((p) => renderSessionRow(p, false))}</div>

          {reversedPoints.length > detailVisibleCount && (
            <button
              type="button"
              onClick={() => setDetailVisibleCount((c) => c + 15)}
              className="btn-3d btn-3d-ghost w-full py-2.5 text-xs"
            >
              載入更多（剩餘 {reversedPoints.length - detailVisibleCount} 筆）▾
            </button>
          )}
        </section>
      </div>
    );
  }

  // =========================================================================
  // OVERVIEW VIEW: Sticky Control Dock + Mix Bar + Active Sports + Feed + Load
  // =========================================================================
  const hasQuery = searchQuery.trim().length > 0;
  const visibleCategories =
    hasQuery || showAllSportsCards ? categories : categories.slice(0, 6);

  // Build SportMixStackedBar segments (Top 5 + Other)
  const mixMetricVal = (c: SportCategoryAnalytics) =>
    mixMode === 'sessions' ? c.sessions : mixMode === 'au' ? c.srpeTotalAu : c.totalMinutes;
  const sortedForMix = [...categories].sort((a, b) => mixMetricVal(b) - mixMetricVal(a));
  const totalMixVal = sortedForMix.reduce((s, c) => s + mixMetricVal(c), 0);
  const top5Mix = sortedForMix.slice(0, 5);
  const restMixVal = sortedForMix.slice(5).reduce((s, c) => s + mixMetricVal(c), 0);
  const mixSegments = [
    ...top5Mix.map((c) => ({
      key: c.key,
      label: c.label,
      icon: c.icon,
      color: ACCENT_STYLES[c.accent].stroke,
      val: mixMetricVal(c),
      pct: totalMixVal > 0 ? Math.round((mixMetricVal(c) / totalMixVal) * 100) : 0,
      cat: c as SportCategoryAnalytics | null,
    })),
    ...(restMixVal > 0
      ? [
          {
            key: '__other__',
            label: `其他 ${sortedForMix.length - 5} 項`,
            icon: '🏅',
            color: 'var(--border-lip)',
            val: restMixVal,
            pct: totalMixVal > 0 ? Math.max(1, Math.round((restMixVal / totalMixVal) * 100)) : 0,
            cat: null,
          },
        ]
      : []),
  ];

  const feedReversed = [...windowAnalytics.sessions].reverse();
  const visibleFeed = feedReversed.slice(0, feedVisibleCount);

  return (
    <div className="space-y-4">
      {/* 1. Sticky Control Dock: 5 Time Windows + Compact Keyword Search */}
      <div className="sticky top-0 z-20 -mx-4 px-4 py-2 bg-[var(--bg)]/95 backdrop-blur border-b-2 border-[var(--border)]/60 space-y-2">
        {renderTimeWindowBar(false)}

        <div className="h-9 px-3 rounded-xl bg-[var(--card)] border-2 border-[var(--border)] focus-within:border-[var(--primary)] flex items-center gap-2 transition-colors">
          <svg
            viewBox="0 0 20 20"
            className="w-3.5 h-3.5 text-[var(--muted)] shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="6" />
            <path d="M13.5 13.5L17.5 17.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setFeedVisibleCount(6);
            }}
            placeholder="搜尋運動細項、名稱、雪場、肌群…"
            aria-label="搜尋運動與紀錄"
            className="w-full bg-transparent text-xs font-bold text-[var(--fg)] placeholder:text-[var(--muted)] outline-none"
          />
          {hasQuery && (
            <div className="flex items-center gap-1 shrink-0">
              <span className="px-1.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[10px] font-black tabular-nums">
                {categories.length}項·{windowAnalytics.totalSessions}筆
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="w-6 h-6 rounded-lg text-[11px] font-black text-[var(--muted)] hover:bg-[var(--bg)] cursor-pointer"
                aria-label="清除搜尋關鍵字"
              >
                ✕
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 2. Fast 365d Activity Backfill Banner */}
      {renderCoverageBanner()}

      {/* 3. Lower-body overlap compact alert */}
      {sb?.lowerBodyOverlapWarning && (
        <div className="cartoon-card p-3.5 bg-[var(--warning-soft)] border-[var(--warning)] flex items-center gap-3">
          <span className="text-2xl shrink-0">🦵</span>
          <div className="text-xs font-bold leading-snug">
            <div className="text-[var(--warning-lip)] font-black text-sm">下肢負荷重疊提醒</div>
            <div className="text-[var(--fg)]/85 mt-0.5">{sb.lowerBodyOverlapWarning}</div>
          </div>
        </div>
      )}

      {/* 4. Period Summary Hero + Sport Mix Stacked Bar */}
      {windowAnalytics.totalSessions > 0 && (
        <section className="cartoon-hero p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-black text-[var(--muted)]">
                {windowLabel(timeWindow)}運動總覽
                {windowAnalytics.startDate && windowAnalytics.endDate
                  ? `（${windowAnalytics.startDate.slice(5)} ~ ${windowAnalytics.endDate.slice(5)}）`
                  : ''}
              </div>
              <div className="text-[11px] font-bold text-[var(--muted)]">
                共 {categories.length} 種原始運動細項 · 點任一張卡片進入專項趨勢
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                onShowInfo(
                  '全運動原始細項與多區間分析',
                  '系統會依照 Garmin 原始活動細項（如戶外跑步、跑步機、越野跑、雪場單板、肌力訓練、羽球、活動度等）自動分類統計。\n\n切換頂部 7天 / 30天 / 180天 / 365天 / 全時段僅顯示該區間做過的項目；點任一張卡片可切換逐次／每週／每月趨勢圖與多維專項指標！'
                )
              }
              className="btn-3d btn-3d-ghost w-7 h-7 text-xs rounded-full shrink-0"
              aria-label="運動分析說明"
            >
              ?
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold text-[var(--muted)]">總次數</span>
                {windowAnalytics.periodComparison &&
                  windowAnalytics.periodComparison.prevSessions > 0 && (
                    <span className="text-[10px] font-black text-[var(--muted)] tabular-nums">
                      {windowAnalytics.periodComparison.sessionsDelta >= 0 ? '+' : ''}
                      {windowAnalytics.periodComparison.sessionsDelta}
                    </span>
                  )}
              </div>
              <div className="text-lg font-black tabular-nums mt-0.5">
                {windowAnalytics.totalSessions} <span className="text-[11px] font-bold">次</span>
              </div>
            </div>

            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold text-[var(--muted)]">累計時長</span>
                {renderVolumeDeltaPill(windowAnalytics.periodComparison?.durationPct ?? null)}
              </div>
              <div className="text-lg font-black tabular-nums mt-0.5">
                {formatMinutesCompact(windowAnalytics.totalMinutes)}
              </div>
            </div>

            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold text-[var(--muted)]">總負荷 AU</span>
                {renderVolumeDeltaPill(windowAnalytics.periodComparison?.loadPct ?? null)}
              </div>
              <div className="text-lg font-black tabular-nums mt-0.5">
                {windowAnalytics.totalAu.toLocaleString()}
              </div>
            </div>

            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold text-[var(--muted)]">
                  {windowAnalytics.totalCalories > 0 ? '活動消耗' : '總里程'}
                </span>
                {renderVolumeDeltaPill(
                  windowAnalytics.totalCalories > 0
                    ? (windowAnalytics.periodComparison?.caloriesPct ?? null)
                    : (windowAnalytics.periodComparison?.distancePct ?? null)
                )}
              </div>
              <div className="text-lg font-black tabular-nums mt-0.5">
                {windowAnalytics.totalCalories > 0 ? (
                  <>
                    {windowAnalytics.totalCalories.toLocaleString()}{' '}
                    <span className="text-[11px] font-bold">kcal</span>
                  </>
                ) : (
                  <>
                    {windowAnalytics.totalDistanceKm}{' '}
                    <span className="text-[11px] font-bold">km</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Sport Mix Stacked Bar (Top 5 + Other, clickable legend) */}
          {mixSegments.length > 0 && totalMixVal > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-black text-[var(--muted)]">
                  運動配比{mixMode === 'au' ? '（軌道 A sRPE 負荷）' : ''}
                </span>
                <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-[var(--bg)] border border-[var(--border)]">
                  {(
                    [
                      { id: 'minutes', label: '時長' },
                      { id: 'sessions', label: '次數' },
                      { id: 'au', label: '負荷' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setMixMode(m.id)}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-black cursor-pointer ${
                        mixMode === m.id
                          ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="w-full h-3.5 rounded-full overflow-hidden flex border-2 border-[var(--ink)] bg-[var(--bg)]">
                {mixSegments.map((seg) => (
                  <div
                    key={seg.key}
                    style={{ width: `${Math.max(4, seg.pct)}%`, background: seg.color }}
                    title={`${seg.label}: ${seg.pct}%`}
                  />
                ))}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {mixSegments.map((seg) => (
                  <button
                    key={seg.key}
                    type="button"
                    disabled={!seg.cat}
                    onClick={() => seg.cat && openSportDetail(seg.cat)}
                    className="px-2 py-0.5 rounded-full bg-[var(--bg)] border border-[var(--border)] text-[10px] font-extrabold inline-flex items-center gap-1 tabular-nums cursor-pointer hover:border-[var(--primary)] disabled:cursor-default"
                  >
                    <span
                      className="w-2 h-2 rounded-full inline-block shrink-0"
                      style={{ background: seg.color }}
                    />
                    <span>{seg.label}</span>
                    <span className="text-[var(--muted)]">{seg.pct}%</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 5. Active Sports Grid (ONLY sports performed in selected window, with Mini Sparkline) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-black">
            🏅 {windowLabel(timeWindow)}做過的運動（{categories.length}）
          </h2>
          {hasQuery && (
            <span className="text-[11px] font-bold text-[var(--primary)]">
              篩選：「{searchQuery.trim()}」
            </span>
          )}
        </div>

        {visibleCategories.length > 0 ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {visibleCategories.map((cat) => {
                const accent = ACCENT_STYLES[cat.accent];
                const isRestorative = cat.loadTrack === 'recovery';

                // Sport-specific 2 KPIs
                let kpi1Label = '累計時長';
                let kpi1Value = formatMinutesCompact(cat.totalMinutes);
                let kpi1Unit = '';
                let kpi2Label = '平均心率';
                let kpi2Value = cat.avgHr !== null ? `${cat.avgHr}` : '—';
                let kpi2Unit = cat.avgHr !== null ? 'bpm' : '';

                if (cat.family === 'running') {
                  kpi1Label = '總里程';
                  kpi1Value = `${cat.totalDistanceKm}`;
                  kpi1Unit = 'km';
                  if (cat.key === 'trail_running' && cat.totalElevationGainM > 0) {
                    kpi2Label = '累計爬升';
                    kpi2Value = `${cat.totalElevationGainM}`;
                    kpi2Unit = 'm';
                  } else if (cat.avgPaceSecPerKm) {
                    kpi2Label = '均配速';
                    kpi2Value = formatPaceMinSec(cat.avgPaceSecPerKm).replace(' /km', '');
                    kpi2Unit = '/km';
                  }
                } else if (cat.family === 'snow') {
                  if (cat.totalElevationLossM > 0) {
                    kpi1Label = '滑降落差';
                    kpi1Value = cat.totalElevationLossM.toLocaleString();
                    kpi1Unit = 'm';
                  } else if (cat.totalDistanceKm > 0) {
                    kpi1Label = '總滑距';
                    kpi1Value = `${cat.totalDistanceKm}`;
                    kpi1Unit = 'km';
                  }
                  if (cat.maxSpeedKmh) {
                    kpi2Label = '最高滑速';
                    kpi2Value = `${cat.maxSpeedKmh}`;
                    kpi2Unit = 'km/h';
                  } else {
                    kpi2Label = '累計時長';
                    kpi2Value = formatMinutesCompact(cat.totalMinutes);
                    kpi2Unit = '';
                  }
                } else if (cat.family === 'racket') {
                  kpi1Label = '累計時長';
                  kpi1Value = formatMinutesCompact(cat.totalMinutes);
                  kpi1Unit = '';
                  kpi2Label = cat.highIntensityZ45Minutes > 0 ? 'Z4–5 高強度' : '無氧 TE';
                  kpi2Value =
                    cat.highIntensityZ45Minutes > 0
                      ? `${cat.highIntensityZ45Minutes}`
                      : cat.avgAnaerobicTe !== null
                        ? `${cat.avgAnaerobicTe}`
                        : `${cat.avgHr ?? '—'}`;
                  kpi2Unit = cat.highIntensityZ45Minutes > 0 ? '分' : '';
                } else if (cat.family === 'strength') {
                  kpi1Label = '累計時長';
                  kpi1Value = formatMinutesCompact(cat.totalMinutes);
                  kpi1Unit = '';
                  if (cat.totalSets > 0) {
                    kpi2Label = '累計組數';
                    kpi2Value = `${cat.totalSets}`;
                    kpi2Unit = '組';
                  } else {
                    kpi2Label = '總負荷';
                    kpi2Value = cat.srpeTotalAu.toLocaleString();
                    kpi2Unit = 'AU';
                  }
                } else if (cat.family === 'swimming') {
                  kpi1Label = '總距離';
                  kpi1Value = `${Math.round(cat.totalDistanceKm * 1000).toLocaleString()}`;
                  kpi1Unit = 'm';
                  kpi2Label = '百米配速';
                  kpi2Value = cat.swimPaceSecPer100m
                    ? formatSwimPace100m(cat.swimPaceSecPer100m).replace(' /100m', '')
                    : '—';
                  kpi2Unit = cat.swimPaceSecPer100m ? '/100m' : '';
                } else if (cat.isDistanceSport && cat.totalDistanceKm > 0) {
                  kpi1Label = '總距離';
                  kpi1Value = `${cat.totalDistanceKm}`;
                  kpi1Unit = 'km';
                  kpi2Label = cat.avgSpeedKmh ? '均速' : '累計時長';
                  kpi2Value = cat.avgSpeedKmh
                    ? `${cat.avgSpeedKmh}`
                    : formatMinutesCompact(cat.totalMinutes);
                  kpi2Unit = cat.avgSpeedKmh ? 'km/h' : '';
                } else if (isRestorative) {
                  kpi1Label = '累計舒緩';
                  kpi1Value = formatMinutesCompact(cat.totalMinutes);
                  kpi1Unit = '';
                  kpi2Label = '單次平均';
                  kpi2Value = `${cat.avgMinutes}`;
                  kpi2Unit = '分';
                }

                // Mini sparkline series (uses sport default metric)
                const defMetric = getDefaultMetricForCategory(cat);
                const sparkPts = aggregateSportMetricSeries(cat.points, defMetric, 'session').map(
                  (b) => b.value
                );

                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => openSportDetail(cat)}
                    className="cartoon-card p-3.5 space-y-2.5 text-left cursor-pointer hover:border-[var(--primary)] active:translate-y-0.5 transition-all w-full"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-9 h-9 rounded-xl flex items-center justify-center text-lg shrink-0"
                          style={{ background: accent.soft }}
                        >
                          {cat.icon}
                        </span>
                        <span className="font-black text-sm sm:text-base truncate">{cat.label}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {!isRestorative &&
                          renderVolumeDeltaPill(cat.periodComparison?.loadPct ?? null, false)}
                        <span
                          className="px-2 py-0.5 rounded-full text-[11px] font-extrabold tabular-nums"
                          style={{ background: accent.soft, color: accent.fg }}
                        >
                          {cat.sessions} 次
                        </span>
                      </div>
                    </div>

                    <div className="flex items-end justify-between gap-2">
                      <div className="grid grid-cols-2 gap-3 flex-1 min-w-0">
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold text-[var(--muted)]">{kpi1Label}</div>
                          <div className="text-lg font-black tabular-nums leading-tight mt-0.5 truncate">
                            {kpi1Value}{' '}
                            {kpi1Unit && <span className="text-[11px] font-bold">{kpi1Unit}</span>}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[10px] font-bold text-[var(--muted)]">{kpi2Label}</div>
                          <div className="text-lg font-black tabular-nums leading-tight mt-0.5 truncate">
                            {kpi2Value}{' '}
                            {kpi2Unit && <span className="text-[11px] font-bold">{kpi2Unit}</span>}
                          </div>
                        </div>
                      </div>
                      <MiniCardSparkline
                        points={sparkPts}
                        color={accent.stroke}
                        invertY={METRIC_SEMANTICS[defMetric].invertYAxis}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] font-bold text-[var(--muted)] pt-2 border-t-2 border-[var(--bg)] tabular-nums">
                      <span className="truncate">
                        最近 {cat.lastDate.slice(5)}
                        {!isRestorative ? ` · ${cat.srpeTotalAu.toLocaleString()} AU` : ''}
                      </span>
                      <span className="font-black shrink-0" style={{ color: accent.fg }}>
                        看趨勢 ›
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {!hasQuery && categories.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllSportsCards((v) => !v)}
                className="btn-3d btn-3d-ghost w-full py-2 text-xs"
              >
                {showAllSportsCards
                  ? '收合運動卡片 ▲'
                  : `顯示其餘 ${categories.length - 6} 種運動 ▾`}
              </button>
            )}
          </>
        ) : (
          <div className="cartoon-card p-6 text-center space-y-3">
            <div className="text-2xl">{hasQuery ? '🔍' : '🏃'}</div>
            <div className="text-sm font-black">
              {hasQuery
                ? `${windowLabel(timeWindow)}找不到符合「${searchQuery.trim()}」的紀錄`
                : `${windowLabel(timeWindow)}尚無有效運動紀錄`}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {timeWindow !== 'all' && allTimeAnalytics.totalSessions > 0 && (
                <button
                  type="button"
                  onClick={() => handleChangeWindow('all')}
                  className="btn-3d btn-3d-primary px-3.5 py-2 text-xs"
                >
                  {hasQuery ? '擴大到「全時段」搜尋' : `改看全時段（${allTimeAnalytics.totalSessions} 筆）`}
                </button>
              )}
              {hasQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="btn-3d btn-3d-ghost px-3.5 py-2 text-xs"
                >
                  清除關鍵字
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 6. Window Session Feed (Expandable + Paginated) */}
      {visibleFeed.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-black">
              {windowLabel(timeWindow)}運動明細（{feedReversed.length}）
            </h2>
            <span className="text-[11px] font-bold text-[var(--muted)]">點左側展開 · 右側調負荷</span>
          </div>

          <div className="space-y-2">{visibleFeed.map((p) => renderSessionRow(p, true))}</div>

          {feedReversed.length > feedVisibleCount && (
            <button
              type="button"
              onClick={() => setFeedVisibleCount((c) => c + 10)}
              className="btn-3d btn-3d-ghost w-full py-2 text-xs"
            >
              展開更多紀錄（剩餘 {feedReversed.length - feedVisibleCount} 筆）▾
            </button>
          )}
        </section>
      )}

      {/* 7. Dual-Track Load Card (Track A Whole-body vs Track B Aerobic) */}
      {latestSrpe && latestPmc && (
        <section className="cartoon-card p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-black">訓練負荷走勢</h2>
              <div className="text-[10px] font-bold text-[var(--muted)]">
                {timeWindow === 7
                  ? '近 30 天背景（藍底框為近 7 天）'
                  : `同步顯示${windowLabel(timeWindow)}走勢`}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setTrack('srpe')}
                className={`btn-3d px-3 py-1.5 text-xs ${
                  track === 'srpe' ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                全身負荷
              </button>
              <button
                type="button"
                onClick={() => setTrack('aerobic')}
                className={`btn-3d px-3 py-1.5 text-xs ${
                  track === 'aerobic' ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                耐力 PMC
              </button>
            </div>
          </div>

          {track === 'srpe' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">負荷比 (ACWR)</div>
                  <div className="text-lg font-black tabular-nums">
                    {latestSrpe.uncoupledAcwr !== null
                      ? latestSrpe.uncoupledAcwr.toFixed(2)
                      : '累積中'}
                  </div>
                </div>
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">本週總負荷</div>
                  <div className="text-lg font-black tabular-nums">{latestSrpe.weeklyTotalAu} AU</div>
                </div>
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">訓練變化度</div>
                  <div className="text-lg font-black tabular-nums">
                    {latestSrpe.monotony !== null ? latestSrpe.monotony.toFixed(2) : '—'}
                  </div>
                </div>
              </div>
              {renderAcwrSvg()}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">長期體能 (CTL)</div>
                  <div className="text-lg font-black tabular-nums">{latestPmc.ctl42d}</div>
                </div>
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">短期疲勞 (ATL)</div>
                  <div className="text-lg font-black tabular-nums">{latestPmc.atl7d}</div>
                </div>
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">比賽狀態 (TSB)</div>
                  <div className="text-lg font-black tabular-nums">
                    {latestPmc.tsb > 0 ? `+${latestPmc.tsb}` : latestPmc.tsb}
                  </div>
                </div>
              </div>
              {renderPmcSvg()}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
