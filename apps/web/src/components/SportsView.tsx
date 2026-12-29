import { useMemo, useState } from 'react';
import {
  classifyWorkoutSport,
  computeSportBreakdown,
  estimateAutoWorkoutSrpe,
  formatPaceMinSec,
  type SportAccent,
  type SportCategoryAnalytics,
  type SportSessionPoint,
  type WorkoutSummary,
} from '@venu4/shared';
import type { DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  loggedWorkoutIds: Set<string>;
  onOpenWorkoutLogger: (w: WorkoutSummary) => void;
  onShowInfo: (title: string, body: string) => void;
}

type DetailMetric = 'au' | 'duration' | 'hr' | 'distance' | 'pace';

const ACCENT_STYLES: Record<SportAccent, { soft: string; fg: string; stroke: string }> = {
  blue: { soft: 'var(--secondary)', fg: 'var(--secondary-fg)', stroke: 'var(--primary)' },
  orange: { soft: 'var(--warning-soft)', fg: 'var(--warning-lip)', stroke: 'var(--fox)' },
  green: { soft: 'var(--success-soft)', fg: 'var(--success-lip)', stroke: 'var(--success)' },
  cyan: { soft: '#e0f2fe', fg: '#0369a1', stroke: '#0284c7' },
  teal: { soft: '#ccfbf1', fg: '#0f766e', stroke: '#0d9488' },
  purple: { soft: '#f3e8ff', fg: '#7e22ce', stroke: '#9333ea' },
  rose: { soft: 'var(--error-soft)', fg: 'var(--error-lip)', stroke: 'var(--error)' },
};

const HR_ZONE_META = [
  { label: 'Z1 恢復', color: '#94a3b8' },
  { label: 'Z2 有氧', color: '#38bdf8' },
  { label: 'Z3 節奏', color: '#22c55e' },
  { label: 'Z4 閾值', color: '#f59e0b' },
  { label: 'Z5 極限', color: '#ef4444' },
] as const;

function formatMinutesCompact(min: number): string {
  if (min >= 120) return `${(min / 60).toFixed(1)}h`;
  return `${Math.round(min)}分`;
}

function defaultMetricForCategory(cat: SportCategoryAnalytics): DetailMetric {
  if (cat.key === 'running' && cat.points.some((p) => p.avgPaceSecPerKm)) return 'pace';
  if (cat.isDistanceSport && cat.totalDistanceKm > 0) return 'distance';
  if (cat.points.some((p) => p.au > 0)) return 'au';
  return 'duration';
}

export function SportsView({ bundle, loggedWorkoutIds, onOpenWorkoutLogger, onShowInfo }: Props) {
  const [track, setTrack] = useState<'srpe' | 'aerobic'>('srpe');
  const [selectedSportKey, setSelectedSportKey] = useState<string | null>(null);
  const [detailMetric, setDetailMetric] = useState<DetailMetric>('au');

  const sb = bundle.sportBreakdown;
  const srpeSlice = bundle.srpeTrack.slice(-30);
  const pmcSlice = bundle.pmcTrack.slice(-30);
  const latestSrpe = srpeSlice[srpeSlice.length - 1];
  const latestPmc = pmcSlice[pmcSlice.length - 1];

  // Always compute fallback categories locally if an older cached bundle omitted `categories`
  const categories = useMemo<SportCategoryAnalytics[]>(() => {
    if (sb?.categories && sb.categories.length > 0) return sb.categories;
    return computeSportBreakdown(bundle.records, bundle.profile, 28).categories ?? [];
  }, [sb?.categories, bundle.records, bundle.profile]);

  const totalSessionsAll = useMemo(
    () => categories.reduce((sum, c) => sum + c.sessions, 0),
    [categories]
  );

  // Quick lookup from (date::id) -> WorkoutSummary for opening the sRPE logger from detail view
  const workoutLookup = useMemo(() => {
    const map = new Map<string, WorkoutSummary>();
    for (const r of bundle.records) {
      for (const w of r.garmin.workouts) {
        map.set(`${r.date}::${w.id}`, w);
      }
    }
    return map;
  }, [bundle.records]);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.key === selectedSportKey) ?? null,
    [categories, selectedSportKey]
  );

  const openSportDetail = (cat: SportCategoryAnalytics) => {
    setSelectedSportKey(cat.key);
    setDetailMetric(defaultMetricForCategory(cat));
  };

  // Collect last 7 days of valid workouts (>= 3 min, newest first)
  const recent7Workouts = [...bundle.records.slice(-7)]
    .reverse()
    .flatMap((r) =>
      r.garmin.workouts
        .filter((w) => w.durationMinutes >= 3)
        .map((w) => ({
          workout: w,
          ctx: r.workoutContexts.find((c) => c.activityId === w.id),
        }))
    );

  const renderAcwrSvg = () => {
    if (srpeSlice.length < 2) return null;
    const w = 640;
    const xStart = 44;
    const xEnd = 620;
    const n = srpeSlice.length;
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const mapY = (v: number) => 150 - (Math.max(0, Math.min(2.0, v)) / 2.0) * 128;

    let pathD = '';
    srpeSlice.forEach((d, i) => {
      if (d.uncoupledAcwr === null) return;
      const prevNull = i === 0 || srpeSlice[i - 1]!.uncoupledAcwr === null;
      pathD += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapY(d.uncoupledAcwr).toFixed(1)} `;
    });

    return (
      <svg viewBox={`0 0 ${w} 175`} className="w-full h-auto" role="img" aria-label="ACWR 走勢圖">
        <rect
          x={xStart}
          y={mapY(1.3)}
          width={xEnd - xStart}
          height={mapY(0.8) - mapY(1.3)}
          fill="var(--success)"
          opacity="0.18"
          rx="6"
        />
        <line
          x1={xStart}
          y1={mapY(1.5)}
          x2={xEnd}
          y2={mapY(1.5)}
          stroke="var(--error)"
          strokeWidth="1.8"
          strokeDasharray="5 4"
        />
        <text x="38" y={mapY(1.5) + 4} textAnchor="end" fontSize="12" fontWeight="700" fill="var(--error)">
          1.5
        </text>
        <text x="38" y={mapY(1.3) + 4} textAnchor="end" fontSize="12" fontWeight="700" fill="var(--success)">
          1.3
        </text>
        <text x="38" y={mapY(0.8) + 4} textAnchor="end" fontSize="12" fontWeight="700" fill="var(--success)">
          0.8
        </text>
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke="var(--chart-6)"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        <text x={xStart} y="168" fontSize="11" fontWeight="700" fill="var(--muted)">
          {srpeSlice[0]?.date.slice(5)}
        </text>
        <text x={xEnd} y="168" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {srpeSlice[srpeSlice.length - 1]?.date.slice(5)}
        </text>
      </svg>
    );
  };

  const renderPmcSvg = () => {
    if (pmcSlice.length < 2) return null;
    const w = 640;
    const xStart = 44;
    const xEnd = 600;
    const n = pmcSlice.length;
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const maxLoad = Math.max(...pmcSlice.map((p) => Math.max(p.ctl42d, p.atl7d)), 30) * 1.15;
    const mapLoadY = (v: number) => 150 - (v / (maxLoad || 1)) * 125;
    const mapTsbY = (v: number) => 128 - Math.max(-30, Math.min(25, v)) * 1.1;

    const ctlPts = pmcSlice
      .map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.ctl42d).toFixed(1)}`)
      .join(' ');
    const atlPts = pmcSlice
      .map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.atl7d).toFixed(1)}`)
      .join(' ');

    return (
      <svg viewBox={`0 0 ${w} 175`} className="w-full h-auto" role="img" aria-label="有氧 PMC 圖表">
        <line x1={xStart} y1="128" x2={xEnd} y2="128" stroke="var(--border)" strokeDasharray="4 4" />
        <text x="38" y="30" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {Math.round(maxLoad)}
        </text>
        <text x="38" y="152" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          0
        </text>
        {pmcSlice.map((p, i) => {
          const y0 = 128;
          const y1 = mapTsbY(p.tsb);
          const barW = Math.max(4, (xEnd - xStart) / n - 3);
          return (
            <rect
              key={p.date}
              x={scaleX(i) - barW / 2}
              y={Math.min(y0, y1)}
              width={barW}
              height={Math.max(2, Math.abs(y1 - y0))}
              rx="2"
              fill={p.tsb >= 0 ? 'var(--success)' : 'var(--warning)'}
              opacity="0.32"
            />
          );
        })}
        <polyline
          points={ctlPts}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={atlPts}
          fill="none"
          stroke="var(--chart-5)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text x={xStart} y="168" fontSize="11" fontWeight="700" fill="var(--muted)">
          {pmcSlice[0]?.date.slice(5)}
        </text>
        <text x={xEnd} y="168" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {pmcSlice[pmcSlice.length - 1]?.date.slice(5)}
        </text>
      </svg>
    );
  };

  // Per-sport session trend SVG (bar + line with value labels)
  const renderSportTrendSvg = (cat: SportCategoryAnalytics, metric: DetailMetric) => {
    const accent = ACCENT_STYLES[cat.accent];
    const recentPts = cat.points.slice(-14);

    const getMetricValue = (p: SportSessionPoint): number | null => {
      switch (metric) {
        case 'au':
          return p.au;
        case 'duration':
          return p.durationMinutes;
        case 'hr':
          return p.avgHr;
        case 'distance':
          return p.distanceKm;
        case 'pace':
          return p.avgPaceSecPerKm;
      }
    };

    const formatVal = (v: number): string => {
      switch (metric) {
        case 'au':
          return `${Math.round(v)}`;
        case 'duration':
          return `${Math.round(v)}m`;
        case 'hr':
          return `${Math.round(v)}`;
        case 'distance':
          return `${v >= 10 ? v.toFixed(1) : v.toFixed(2)}`;
        case 'pace': {
          const m = Math.floor(v / 60);
          const s = Math.round(v % 60);
          return `${m}:${s.toString().padStart(2, '0')}`;
        }
      }
    };

    const validSeries = recentPts
      .map((p) => ({ point: p, val: getMetricValue(p) }))
      .filter((item): item is { point: SportSessionPoint; val: number } => item.val !== null && item.val > 0);

    if (validSeries.length === 0) {
      return (
        <div className="p-6 text-center text-xs font-bold text-[var(--muted)] rounded-2xl bg-[var(--bg)]">
          此指標尚無足夠數據，請切換上方其他指標查看。
        </div>
      );
    }

    const w = 640;
    const h = 195;
    const xStart = 48;
    const xEnd = 612;
    const yTop = 28;
    const yBottom = 154;
    const vals = validSeries.map((s) => s.val);
    const minRaw = Math.min(...vals);
    const maxRaw = Math.max(...vals);
    const isPace = metric === 'pace';

    // For pace, lower sec/km is faster (higher on chart); for others, higher value is higher
    const yMin = isPace ? Math.max(0, minRaw - 25) : metric === 'hr' ? Math.max(40, minRaw - 12) : 0;
    const yMax = isPace ? maxRaw + 25 : maxRaw * 1.18 || 10;
    const span = Math.max(1, yMax - yMin);

    const mapY = (v: number) => {
      const ratio = (v - yMin) / span;
      return isPace ? yTop + ratio * (yBottom - yTop) : yBottom - ratio * (yBottom - yTop);
    };

    const n = validSeries.length;
    const scaleX = (i: number) =>
      n === 1 ? (xStart + xEnd) / 2 : xStart + (i / (n - 1)) * (xEnd - xStart);
    const barW = Math.min(36, Math.max(12, ((xEnd - xStart) / Math.max(n, 4)) * 0.45));

    const linePoints = validSeries
      .map((s, i) => `${scaleX(i).toFixed(1)},${mapY(s.val).toFixed(1)}`)
      .join(' ');
    const avgVal = vals.reduce((a, b) => a + b, 0) / vals.length;
    const avgY = mapY(avgVal);

    return (
      <div className="space-y-1.5">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" role="img" aria-label={`${cat.label} 趨勢圖`}>
          {/* Baseline & Average Reference Line */}
          <line x1={xStart} y1={yBottom} x2={xEnd} y2={yBottom} stroke="var(--border)" strokeWidth="1.5" />
          <line
            x1={xStart}
            y1={avgY}
            x2={xEnd}
            y2={avgY}
            stroke={accent.stroke}
            strokeWidth="1.5"
            strokeDasharray="5 4"
            opacity="0.45"
          />
          <text x={xStart - 6} y={yTop + 4} textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
            {formatVal(isPace ? yMin : yMax)}
          </text>
          <text x={xStart - 6} y={yBottom + 4} textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
            {formatVal(isPace ? yMax : yMin)}
          </text>

          {/* Soft rounded bars */}
          {!isPace &&
            validSeries.map((s, i) => {
              const cx = scaleX(i);
              const cy = mapY(s.val);
              return (
                <rect
                  key={`bar-${s.point.id}-${i}`}
                  x={cx - barW / 2}
                  y={cy}
                  width={barW}
                  height={Math.max(4, yBottom - cy)}
                  rx="6"
                  fill={accent.stroke}
                  opacity="0.22"
                />
              );
            })}

          {/* Connecting trendline */}
          {n >= 2 && (
            <polyline
              points={linePoints}
              fill="none"
              stroke={accent.stroke}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Data dots, values, and dates */}
          {validSeries.map((s, i) => {
            const cx = scaleX(i);
            const cy = mapY(s.val);
            const showDate = n <= 7 || i === 0 || i === n - 1 || i % Math.ceil(n / 6) === 0;
            return (
              <g key={`pt-${s.point.id}-${i}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="6"
                  fill="#ffffff"
                  stroke={accent.stroke}
                  strokeWidth="3"
                />
                {(n <= 8 || i === 0 || i === n - 1 || s.val === maxRaw) && (
                  <text
                    x={cx}
                    y={Math.max(14, cy - 11)}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="800"
                    fill="var(--fg)"
                  >
                    {formatVal(s.val)}
                  </text>
                )}
                {showDate && (
                  <text
                    x={cx}
                    y={h - 12}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill="var(--muted)"
                  >
                    {s.point.date.slice(5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <div className="flex items-center justify-between text-[11px] font-bold text-[var(--muted)] px-1 tabular-nums">
          <span>
            虛線為平均：{formatVal(avgVal)}
            {metric === 'au'
              ? ' AU'
              : metric === 'duration'
                ? ''
                : metric === 'hr'
                  ? ' bpm'
                  : metric === 'distance'
                    ? ' km'
                    : ' /km'}
          </span>
          <span>顯示最近 {validSeries.length} 次紀錄</span>
        </div>
      </div>
    );
  };

  // =========================================================================
  // DRILL-DOWN VIEW: Detailed Trend & Sports-Science Analysis for Selected Sport
  // =========================================================================
  if (selectedCategory) {
    const cat = selectedCategory;
    const accent = ACCENT_STYLES[cat.accent];
    const zoneTotalSec = cat.hrZoneTotalsSec.reduce((a, b) => a + b, 0);
    const hasHrData = cat.points.some((p) => p.avgHr !== null);
    const hasDistData = cat.points.some((p) => p.distanceKm !== null && p.distanceKm > 0);
    const hasPaceData = cat.key === 'running' && cat.points.some((p) => p.avgPaceSecPerKm !== null);

    const metricTabs: Array<{ id: DetailMetric; label: string }> = [
      { id: 'au', label: '負荷 AU' },
      { id: 'duration', label: '時長' },
      ...(hasDistData ? [{ id: 'distance' as const, label: '距離 km' }] : []),
      ...(hasPaceData ? [{ id: 'pace' as const, label: '配速' }] : []),
      ...(hasHrData ? [{ id: 'hr' as const, label: '心率' }] : []),
    ];

    const activeMetric: DetailMetric = metricTabs.some((t) => t.id === detailMetric)
      ? detailMetric
      : metricTabs[0]!.id;

    return (
      <div className="space-y-4">
        {/* Back Button + Quick Sport Switcher Strip */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedSportKey(null)}
            className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs shrink-0"
          >
            ‹ 全部運動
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
                <h2 className="text-xl font-black tracking-tight truncate">{cat.label}</h2>
                <div className="text-xs font-bold text-[var(--muted)] tabular-nums">
                  共 {cat.sessions} 次（近 28 天 {cat.sessions28d} 次）· 最近 {cat.lastDate}
                </div>
              </div>
            </div>
            {cat.loadTrendPct !== null && (
              <span
                className="px-2.5 py-1 rounded-full text-xs font-black tabular-nums shrink-0"
                style={{ background: accent.soft, color: accent.fg }}
              >
                負荷 {cat.loadTrendPct >= 0 ? '+' : ''}
                {cat.loadTrendPct}%
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">⏱ 累計時長</div>
              <div className="text-xl font-black tabular-nums mt-0.5">
                {formatMinutesCompact(cat.totalMinutes)}
              </div>
              <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                均 {cat.avgMinutes}分 · 最長 {cat.longestMinutes}分
              </div>
            </div>

            {cat.totalDistanceKm > 0 ? (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">🗺️ 總里程</div>
                <div className="text-xl font-black tabular-nums mt-0.5">
                  {cat.totalDistanceKm} <span className="text-xs font-bold">km</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                  {cat.key === 'running' && cat.avgPaceSecPerKm
                    ? `均配速 ${formatPaceMinSec(cat.avgPaceSecPerKm)}`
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

            <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">❤️ 平均心率</div>
              <div className="text-xl font-black tabular-nums mt-0.5">
                {cat.avgHr ?? '—'} <span className="text-xs font-bold">bpm</span>
              </div>
              <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                峰值 {cat.peakHr ?? '—'}
                {cat.hrTrendDelta !== null
                  ? ` · ${cat.hrTrendDelta > 0 ? '+' : ''}${cat.hrTrendDelta} bpm`
                  : ''}
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">⚡ 單次均負荷</div>
              <div className="text-xl font-black tabular-nums mt-0.5">
                {cat.avgAuPerSession} <span className="text-xs font-bold">AU</span>
              </div>
              <div className="text-[10px] font-bold text-[var(--muted)] tabular-nums">
                累計 {cat.srpeTotalAu.toLocaleString()} AU
              </div>
            </div>
          </div>

          {/* Sport-specific bonus telemetry row */}
          {cat.key === 'running' && (cat.efficiencyFactor !== null || cat.avgPaceSecPerKm !== null) && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-extrabold">
              <span className="px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                有氧效率 EF：{cat.efficiencyFactor ?? '—'}
                {cat.efTrendPct !== null
                  ? ` (${cat.efTrendPct >= 0 ? '+' : ''}${cat.efTrendPct}%)`
                  : ''}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)] tabular-nums">
                平均配速：{formatPaceMinSec(cat.avgPaceSecPerKm)}
              </span>
            </div>
          )}

          {cat.key === 'strength' && (cat.weeklySets > 0 || cat.recentMuscleGroups72h.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-extrabold">
              {cat.weeklySets > 0 && (
                <span className="px-2.5 py-1 rounded-full bg-[var(--success-soft)] text-[var(--success-lip)] tabular-nums">
                  週均組數：{cat.weeklySets} 組
                </span>
              )}
              {cat.avgRir !== null && (
                <span className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)] tabular-nums">
                  平均 RIR：{cat.avgRir}
                </span>
              )}
              {cat.recentMuscleGroups72h.map((mg) => (
                <span
                  key={mg}
                  className="px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)]"
                >
                  72h {mg}
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Per-Sport Interactive Trend Chart */}
        <section className="cartoon-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black">📈 {cat.label}趨勢走勢</h3>
            <div className="flex flex-wrap gap-1.5">
              {metricTabs.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setDetailMetric(m.id)}
                  className={`btn-3d px-2.5 py-1 text-[11px] ${
                    activeMetric === m.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {renderSportTrendSvg(cat, activeMetric)}

          {cat.points.length === 1 && (
            <div className="text-[11px] font-bold text-[var(--muted)] text-center">
              目前累積 1 次紀錄，再完成 1 次即可呈現前後期走勢曲線！
            </div>
          )}
        </section>

        {/* Heart Rate Zone Distribution & Training Effect */}
        {(zoneTotalSec > 0 || cat.avgAerobicTe !== null || cat.avgAnaerobicTe !== null) && (
          <section className="cartoon-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black">💓 心率區間與訓練效果</h3>
              {cat.highIntensityZ45Minutes > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-[11px] font-black tabular-nums">
                  Z4–Z5 高強度 {cat.highIntensityZ45Minutes} 分
                </span>
              )}
            </div>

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

        {/* Full History List for This Sport */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-sm font-black">📋 {cat.label}全部紀錄（{cat.points.length} 筆）</h3>
            <span className="text-[11px] font-bold text-[var(--muted)]">點右側可微調體感負荷</span>
          </div>

          <div className="space-y-2">
            {[...cat.points].reverse().map((p) => {
              const matchedWorkout = workoutLookup.get(`${p.date}::${p.id}`);
              const isManual = p.isManualSrpe || loggedWorkoutIds.has(p.id);
              const details: string[] = [formatMinutesCompact(p.durationMinutes)];
              if (p.distanceKm) details.push(`${p.distanceKm} km`);
              if (p.avgPaceSecPerKm && cat.key === 'running') {
                details.push(formatPaceMinSec(p.avgPaceSecPerKm));
              }
              if (p.avgHr) {
                details.push(`心率 ${p.avgHr}${p.maxHr ? `/${p.maxHr}` : ''}`);
              }
              if (p.activeCalories) details.push(`${Math.round(p.activeCalories)} kcal`);
              if (p.aerobicTe) details.push(`有氧 ${p.aerobicTe}`);
              if (p.anaerobicTe) details.push(`無氧 ${p.anaerobicTe}`);
              if (p.muscleGroups?.length) details.push(p.muscleGroups.join('/'));
              if (p.totalSets) details.push(`${p.totalSets}組`);

              return (
                <div
                  key={`${p.date}-${p.id}`}
                  className="cartoon-card px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="font-black text-sm truncate">
                      {p.name}{' '}
                      <span className="text-xs font-bold text-[var(--muted)]">{p.date}</span>
                    </div>
                    <div className="text-xs font-bold text-[var(--muted)] truncate tabular-nums mt-0.5">
                      {details.join(' · ')}
                    </div>
                  </div>

                  {matchedWorkout && (
                    <button
                      type="button"
                      onClick={() => onOpenWorkoutLogger(matchedWorkout)}
                      className={`btn-3d px-3 py-1.5 text-xs shrink-0 tabular-nums ${
                        isManual ? 'btn-3d-soft' : 'btn-3d-ghost'
                      }`}
                    >
                      {isManual ? `✓ ${p.au} AU` : `🤖 ${p.au} AU`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    );
  }

  // =========================================================================
  // OVERVIEW VIEW: All Recorded Sports Grid + Recent 7-Day Log + Dual-Track Load
  // =========================================================================
  return (
    <div className="space-y-5">
      {/* Lower-body overlap compact alert */}
      {sb?.lowerBodyOverlapWarning && (
        <div className="cartoon-card p-3.5 bg-[var(--warning-soft)] border-[var(--warning)] flex items-center gap-3">
          <span className="text-2xl shrink-0">🦵</span>
          <div className="text-xs font-bold leading-snug">
            <div className="text-[var(--warning-lip)] font-black text-sm">下肢負荷重疊提醒</div>
            <div className="text-[var(--fg)]/85 mt-0.5">{sb.lowerBodyOverlapWarning}</div>
          </div>
        </div>
      )}

      {/* ALL Recorded Sports Cards (Tap any card for detailed trend & analysis!) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <div>
            <h2 className="text-base font-black">🏅 做過的全部運動</h2>
            <p className="text-[11px] font-bold text-[var(--muted)]">
              {categories.length > 0
                ? `共 ${categories.length} 種運動 · ${totalSessionsAll} 次紀錄 · 點任一卡片看詳細趨勢與分析`
                : '同步手錶或 Health Connect 後會自動分類顯示'}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onShowInfo(
                '全運動自動分類與趨勢分析',
                '系統會自動把你手錶同步過的每一種運動（包含單板滑雪、活動度、重訓、羽球、跑步與未來任何新項目）分組統計。\n\n點進任一張運動卡片即可查看：單項負荷／時長／距離／心率走勢圖、5 區間心率分佈、有氧／無氧訓練效果，以及狐狸教練專項分析！'
              )
            }
            className="btn-3d btn-3d-ghost w-7 h-7 text-xs rounded-full shrink-0"
            aria-label="運動分析說明"
          >
            ?
          </button>
        </div>

        {categories.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {categories.map((cat) => {
              const accent = ACCENT_STYLES[cat.accent];

              // Pick the 2 most meaningful KPIs per sport type
              let kpi1Label = '累計時長';
              let kpi1Value = formatMinutesCompact(cat.totalMinutes);
              let kpi1Unit = '';
              let kpi2Label = '平均心率';
              let kpi2Value = cat.avgHr !== null ? `${cat.avgHr}` : '—';
              let kpi2Unit = cat.avgHr !== null ? 'bpm' : '';

              if (cat.key === 'running') {
                kpi1Label = '總里程';
                kpi1Value = `${cat.totalDistanceKm}`;
                kpi1Unit = 'km';
                kpi2Label = '有氧效率 EF';
                kpi2Value = cat.efficiencyFactor !== null ? `${cat.efficiencyFactor}` : formatMinutesCompact(cat.totalMinutes);
                kpi2Unit = '';
              } else if (cat.isDistanceSport && cat.totalDistanceKm > 0) {
                kpi1Label = '總里程';
                kpi1Value = `${cat.totalDistanceKm}`;
                kpi1Unit = 'km';
                kpi2Label = '累計時長';
                kpi2Value = formatMinutesCompact(cat.totalMinutes);
                kpi2Unit = '';
              } else if (cat.key === 'badminton' || cat.key === 'racket_other') {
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
              } else if (cat.key === 'strength') {
                kpi1Label = '累計時長';
                kpi1Value = formatMinutesCompact(cat.totalMinutes);
                kpi1Unit = '';
                if (cat.weeklySets > 0) {
                  kpi2Label = '週均組數';
                  kpi2Value = `${cat.weeklySets}`;
                  kpi2Unit = '組';
                } else {
                  kpi2Label = '累計消耗';
                  kpi2Value = cat.totalCalories > 0 ? cat.totalCalories.toLocaleString() : '—';
                  kpi2Unit = cat.totalCalories > 0 ? 'kcal' : '';
                }
              } else if (cat.avgHr === null && cat.totalCalories > 0) {
                kpi2Label = '累計消耗';
                kpi2Value = cat.totalCalories.toLocaleString();
                kpi2Unit = 'kcal';
              }

              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => openSportDetail(cat)}
                  className="cartoon-card p-4 space-y-3 text-left cursor-pointer hover:border-[var(--primary)] active:translate-y-0.5 transition-all w-full"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-9 h-9 rounded-xl flex items-center justify-center text-lg shrink-0"
                        style={{ background: accent.soft }}
                      >
                        {cat.icon}
                      </span>
                      <span className="font-black text-base truncate">{cat.label}</span>
                    </div>
                    <span
                      className="px-2.5 py-0.5 rounded-full text-xs font-extrabold tabular-nums shrink-0"
                      style={{ background: accent.soft, color: accent.fg }}
                    >
                      {cat.sessions} 次
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <div className="text-[11px] font-bold text-[var(--muted)]">{kpi1Label}</div>
                      <div className="text-xl font-black tabular-nums leading-tight mt-0.5">
                        {kpi1Value}{' '}
                        {kpi1Unit && <span className="text-xs font-bold">{kpi1Unit}</span>}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] font-bold text-[var(--muted)]">{kpi2Label}</div>
                      <div className="text-xl font-black tabular-nums leading-tight mt-0.5">
                        {kpi2Value}{' '}
                        {kpi2Unit && <span className="text-xs font-bold">{kpi2Unit}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs font-bold text-[var(--muted)] pt-2 border-t-2 border-[var(--bg)] tabular-nums">
                    <span>
                      最近 {cat.lastDate.slice(5)}
                      {cat.totalCalories > 0 ? ` · ${cat.totalCalories.toLocaleString()} kcal` : ''}
                    </span>
                    <span className="font-black" style={{ color: accent.fg }}>
                      看分析 ›
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="cartoon-card p-6 text-center text-sm font-bold text-[var(--muted)]">
            尚未同步到任何運動紀錄，請點右上角「↻ 同步」從 Garmin 匯入。
          </div>
        )}
      </section>

      {/* Recent 7-day Workout Log with watch auto-AU & optional 1-tap adjustment */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-black">近 7 天運動紀錄</h2>
          <span className="text-xs font-bold text-[var(--muted)]">點項目看分析 · 右側可微調負荷</span>
        </div>

        <div className="space-y-2.5">
          {recent7Workouts.length > 0 ? (
            recent7Workouts.map(({ workout: w, ctx }) => {
              const sportMeta = classifyWorkoutSport(w);
              const matchedCat = categories.find((c) => c.key === sportMeta.key);
              const isManual = Boolean(ctx) || loggedWorkoutIds.has(w.id);
              const autoAu = estimateAutoWorkoutSrpe(w) * w.durationMinutes;
              const detailParts: string[] = [formatMinutesCompact(w.durationMinutes)];
              if (w.distanceMeters) detailParts.push(`${(w.distanceMeters / 1000).toFixed(1)}km`);
              if (w.avgPaceSecPerKm && w.type === 'running') detailParts.push(formatPaceMinSec(w.avgPaceSecPerKm));
              if (w.avgHr) detailParts.push(`心率 ${w.avgHr}`);
              if (w.activeCalories) detailParts.push(`${Math.round(w.activeCalories)} kcal`);
              if (ctx?.muscleGroups?.length) detailParts.push(ctx.muscleGroups.join('/'));
              if (ctx?.totalSets ?? w.totalSets) detailParts.push(`${ctx?.totalSets ?? w.totalSets}組`);

              return (
                <div
                  key={`${w.date}-${w.id}`}
                  className="cartoon-card px-4 py-3 flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => matchedCat && openSportDetail(matchedCat)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <span
                      className="w-10 h-10 rounded-2xl border-2 border-[var(--border)] flex items-center justify-center text-xl shrink-0"
                      style={{ background: ACCENT_STYLES[sportMeta.accent].soft }}
                    >
                      {sportMeta.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="font-black text-sm truncate">
                        {w.name}{' '}
                        <span className="text-xs font-bold text-[var(--muted)]">
                          {w.date.slice(5)}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-[var(--muted)] truncate tabular-nums">
                        {detailParts.join(' · ')}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenWorkoutLogger(w)}
                    className={`btn-3d px-3 py-1.5 text-xs shrink-0 tabular-nums ${
                      isManual ? 'btn-3d-soft' : 'btn-3d-ghost'
                    }`}
                  >
                    {ctx ? `✓ ${ctx.srpe * ctx.durationMinutes} AU` : `🤖 預估 ${autoAu} AU`}
                  </button>
                </div>
              );
            })
          ) : (
            <div className="cartoon-card p-6 text-center text-sm font-bold text-[var(--muted)]">
              近 7 天尚未同步到有效運動紀錄
            </div>
          )}
        </div>
      </section>

      {/* Dual-Track Load Card (Track A Whole-body vs Track B Aerobic) */}
      {latestSrpe && latestPmc && (
        <section className="cartoon-card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-black">訓練負荷走勢</h2>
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
                跑步耐力
              </button>
            </div>
          </div>

          {track === 'srpe' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">負荷比 (ACWR)</div>
                  <div className="text-lg font-black tabular-nums">
                    {latestSrpe.uncoupledAcwr !== null ? latestSrpe.uncoupledAcwr.toFixed(2) : '累積中'}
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
