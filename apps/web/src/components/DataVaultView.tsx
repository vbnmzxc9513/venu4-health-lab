import { useEffect, useRef, useState } from 'react';
import { formatPaceMinSec } from '@venu4/shared';
import type { DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  onOpenSettings?: () => void;
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'] as const;

function formatLocalTimeShort(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hh = d.getHours().toString().padStart(2, '0');
  const mm = d.getMinutes().toString().padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatClockFromMidnight(minFromMidnight: number | null | undefined): string {
  if (minFromMidnight === null || minFromMidnight === undefined || !Number.isFinite(minFromMidnight)) {
    return '—';
  }
  const normalized = ((Math.round(minFromMidnight) % 1440) + 1440) % 1440;
  const hh = Math.floor(normalized / 60);
  const mm = normalized % 60;
  return `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')}`;
}

function formatDurationHm(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) {
    return '—';
  }
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}分`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function getWeekdayLabel(isoDate: string): string {
  const d = new Date(isoDate + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return '';
  return WEEKDAY_ZH[d.getUTCDay()] ?? '';
}

function getStressLabel(avg: number | null): { text: string; bg: string; fg: string } {
  if (avg === null) return { text: '無資料', bg: 'var(--bg)', fg: 'var(--muted)' };
  if (avg <= 25) return { text: '輕鬆平穩', bg: 'var(--success-soft)', fg: 'var(--success-lip)' };
  if (avg <= 45) return { text: '適中正常', bg: 'var(--secondary)', fg: 'var(--secondary-fg)' };
  return { text: '壓力偏高', bg: 'var(--warning-soft)', fg: 'var(--warning-lip)' };
}

function getHrvBadge(
  point: DashboardBundle['hrvSeries'][number] | undefined
): { label: string; bg: string; fg: string } {
  if (!point || point.hrvMs === null || point.quadrant === 'missing_data') {
    return { label: '昨夜未記錄', bg: 'var(--bg)', fg: 'var(--muted)' };
  }
  if (point.swcLowMs === null) {
    return { label: '認識基線中', bg: 'var(--secondary)', fg: 'var(--secondary-fg)' };
  }
  switch (point.quadrant) {
    case 'q1_positive_adaptation':
      return { label: '充飽電', bg: 'var(--success-soft)', fg: 'var(--success-lip)' };
    case 'swc_homeostasis':
      return { label: '正常穩態', bg: 'var(--success-soft)', fg: 'var(--success-lip)' };
    case 'q2_sympathetic_load':
      return { label: '壓力偏高', bg: 'var(--error-soft)', fg: 'var(--error-lip)' };
    default:
      return { label: '留意恢復', bg: 'var(--warning-soft)', fg: 'var(--warning-lip)' };
  }
}

export function DataVaultView({ bundle, onOpenSettings }: Props) {
  const records = bundle.records;
  const [selectedIdx, setSelectedIdx] = useState(() => Math.max(0, records.length - 1));
  const prevLenRef = useRef(records.length);

  useEffect(() => {
    const prevLen = prevLenRef.current;
    prevLenRef.current = records.length;
    setSelectedIdx((prev) => {
      if (records.length === 0) return 0;
      const wasAtLatest = prevLen === 0 || prev >= prevLen - 1;
      if (wasAtLatest || prev >= records.length) return records.length - 1;
      return prev;
    });
  }, [records.length]);

  if (records.length === 0) {
    return (
      <div className="cartoon-card p-8 text-center space-y-3">
        <div className="text-4xl">📊</div>
        <h2 className="text-base font-black">尚未同步到手錶數據</h2>
        <p className="text-xs font-bold text-[var(--muted)]">
          請點右上角「↻ 同步」或進入設定連接你的 Garmin 雲端伺服器。
        </p>
        {onOpenSettings && (
          <button type="button" onClick={onOpenSettings} className="btn-3d btn-3d-primary px-4 py-2 text-xs">
            開啟連線設定
          </button>
        )}
      </div>
    );
  }

  const safeIdx = Math.max(0, Math.min(records.length - 1, selectedIdx));
  const rec = records[safeIdx]!;
  const g = rec.garmin;
  const hrvPoint = bundle.hrvSeries.find((h) => h.date === rec.date);
  const isLatest = safeIdx === records.length - 1;
  const isYesterday = safeIdx === records.length - 2;

  // 7-day window anchored around selected day (ending at latest if near the end)
  const windowEnd = Math.min(records.length, Math.max(7, safeIdx + 1));
  const windowStart = Math.max(0, windowEnd - 7);
  const weekSlice = records.slice(windowStart, windowEnd);

  // 1. Steps & Activity calculations
  const stepGoal = Math.max(6000, (bundle.profile.dailyNeatStepGoal || 7500) + 2500);
  const stepGoalShort = `${(stepGoal / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  const totalSteps = g.steps.total ?? 0;
  const workoutSteps = g.steps.workoutSteps ?? 0;
  const neatSteps = g.steps.neatSteps ?? Math.max(0, totalSteps - workoutSteps);
  const stepPct = Math.min(100, Math.round((totalSteps / stepGoal) * 100));
  const neatBarPct =
    totalSteps > 0 ? Math.round((neatSteps / totalSteps) * stepPct) : 0;
  const workoutBarPct = Math.max(0, stepPct - neatBarPct);
  const maxWeekSteps = Math.max(...weekSlice.map((r) => r.garmin.steps.total), stepGoal);

  // 2. Calories breakdown
  const totalKcal = g.calories?.total ?? null;
  const activeKcal = g.calories?.active ?? null;
  const bmrKcal =
    g.calories?.bmr ?? (totalKcal !== null && activeKcal !== null ? Math.max(0, totalKcal - activeKcal) : null);
  const bmrPct =
    totalKcal && totalKcal > 0 && bmrKcal !== null
      ? Math.max(10, Math.min(95, Math.round((bmrKcal / totalKcal) * 100)))
      : 75;
  const activePct = 100 - bmrPct;

  // 3. Body Battery span + live current level
  const bbCurrent = g.bodyBattery.current ?? null;
  const bbCurrentTime = formatLocalTimeShort(g.bodyBattery.currentAt);
  const bbWake = g.bodyBattery.wake;
  const bbLow = g.bodyBattery.low;
  const bbHigh = g.bodyBattery.high ?? g.bodyBattery.wake;
  const effectiveLow =
    bbLow !== null && bbCurrent !== null ? Math.min(bbLow, bbCurrent) : bbLow ?? bbCurrent;
  const effectiveHigh =
    bbHigh !== null && bbCurrent !== null ? Math.max(bbHigh, bbCurrent) : bbHigh ?? bbCurrent;
  const bbRangeStart = effectiveLow !== null ? Math.max(0, Math.min(100, effectiveLow)) : 20;
  const bbRangeEnd =
    effectiveHigh !== null ? Math.max(bbRangeStart + 6, Math.min(100, effectiveHigh)) : 80;
  const bbCurrentPct = bbCurrent !== null ? Math.max(3, Math.min(97, bbCurrent)) : null;

  // 4. Stress & Rest
  const stressInfo = getStressLabel(g.stress.avg);
  const restMin = g.stress.restMinutes ?? 0;
  const highStressMin = g.stress.highMinutes ?? 0;
  const restSharePct =
    restMin + highStressMin > 0
      ? Math.max(15, Math.min(98, Math.round((restMin / (restMin + highStressMin)) * 100)))
      : 85;

  // 5. Sleep stages
  const sleepTotal = g.sleep.totalMinutes ?? 0;
  const deepM = g.sleep.deepMinutes ?? 0;
  const remM = g.sleep.remMinutes ?? 0;
  const lightM = g.sleep.lightMinutes ?? Math.max(0, sleepTotal - deepM - remM);
  const awakeM = g.sleep.awakeMinutes ?? 0;
  const stageSum = Math.max(1, deepM + remM + lightM + awakeM);
  const deepPct = Math.round((deepM / stageSum) * 100);
  const remPct = Math.round((remM / stageSum) * 100);
  const lightPct = Math.round((lightM / stageSum) * 100);
  const awakePct = Math.max(0, 100 - deepPct - remPct - lightPct);

  // 6. Heart Rate Range (40..200 bpm visual gauge)
  const hrMin = g.heartRateRange?.min ?? g.restingHr;
  const hrMax = g.heartRateRange?.max ?? (g.workouts.length > 0 ? Math.max(...g.workouts.map((w) => w.maxHr ?? 0)) || null : null);
  const rhr = g.restingHr;
  const mapHrPct = (bpm: number) => Math.max(0, Math.min(100, ((bpm - 35) / 165) * 100));
  const hrStartPct = hrMin !== null ? mapHrPct(hrMin) : 10;
  const hrEndPct = hrMax !== null ? Math.max(hrStartPct + 8, mapHrPct(hrMax)) : 65;
  const rhrDotPct = rhr !== null ? mapHrPct(rhr) : null;
  const hrvBadge = getHrvBadge(hrvPoint);

  // 7. Valid workouts (>= 3 min)
  const validWorkouts = g.workouts.filter((w) => w.durationMinutes >= 3);

  return (
    <div className="space-y-4">
      {/* Sticky-feel Date Switcher + 7-Day Quick Pills */}
      <section className="cartoon-card p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={safeIdx <= 0}
            onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
            className="btn-3d btn-3d-ghost w-9 h-9 text-sm"
            aria-label="前一天"
          >
            ‹
          </button>

          <div className="text-center">
            <div className="flex items-center justify-center gap-1.5">
              <span className="text-base font-black tabular-nums">{rec.date}</span>
              <span className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[10px] font-black">
                週{getWeekdayLabel(rec.date)}
                {isLatest ? ' · 最新' : isYesterday ? ' · 昨天' : ''}
              </span>
            </div>
            <div className="text-[11px] font-bold text-[var(--muted)]">
              點下方日期可切換近 7 天完整紀錄
            </div>
          </div>

          <button
            type="button"
            disabled={safeIdx >= records.length - 1}
            onClick={() => setSelectedIdx((i) => Math.min(records.length - 1, i + 1))}
            className="btn-3d btn-3d-ghost w-9 h-9 text-sm"
            aria-label="後一天"
          >
            ›
          </button>
        </div>

        {/* 7-Day Compact Selector Strip */}
        <div className="grid grid-cols-7 gap-1">
          {weekSlice.map((item, offset) => {
            const actualIdx = windowStart + offset;
            const active = actualIdx === safeIdx;
            const hasWorkout = item.garmin.workouts.some((w) => w.durationMinutes >= 3);
            return (
              <button
                key={item.date}
                type="button"
                onClick={() => setSelectedIdx(actualIdx)}
                className={`flex flex-col items-center py-1.5 rounded-xl border-2 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--primary)] border-[var(--primary-lip)] text-[var(--primary-fg)]'
                    : 'bg-[var(--bg)] border-transparent text-[var(--muted)] hover:border-[var(--border)]'
                }`}
              >
                <span className="text-[10px] font-bold opacity-85">
                  {getWeekdayLabel(item.date)}
                </span>
                <span className="text-xs font-black tabular-nums">{item.date.slice(8)}</span>
                <span
                  className={`w-1.5 h-1.5 rounded-full mt-0.5 ${
                    hasWorkout
                      ? active
                        ? 'bg-white'
                        : 'bg-[var(--fox)]'
                      : 'bg-transparent'
                  }`}
                />
              </button>
            );
          })}
        </div>
      </section>

      {/* 1. HERO ACTIVITY BENTO CARD: Daily Steps + Distance + Floors + 7d Sparkbar */}
      <section className="cartoon-hero p-4 sm:p-5 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-[var(--muted)]">👟 今日總步數</div>
            <div className="flex items-baseline gap-1.5 mt-0.5">
              <span className="text-3xl sm:text-4xl font-black tracking-tight tabular-nums leading-none">
                {totalSteps.toLocaleString()}
              </span>
              <span className="text-xs font-black text-[var(--muted)]">步</span>
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-black tabular-nums ${
              stepPct >= 100
                ? 'bg-[var(--success-soft)] text-[var(--success-lip)]'
                : 'bg-[var(--secondary)] text-[var(--secondary-fg)]'
            }`}
          >
            {stepPct >= 100 ? '🎉 達標 ✓' : `${stepPct}% / ${stepGoalShort}`}
          </span>
        </div>

        {/* Dual-segment glossy Steps Progress Bar (Daily NEAT + Workout Steps) */}
        <div className="space-y-1.5">
          <div className="energy-track flex">
            {neatBarPct > 0 && (
              <div
                className="h-full transition-all"
                style={{ width: `${neatBarPct}%`, background: 'var(--primary)' }}
              />
            )}
            {workoutBarPct > 0 && (
              <div
                className="h-full transition-all"
                style={{ width: `${workoutBarPct}%`, background: 'var(--success)' }}
              />
            )}
          </div>
          <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--muted)] tabular-nums">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--primary)] inline-block" />
              日常步數 {neatSteps.toLocaleString()}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--success)] inline-block" />
              運動步數 {workoutSteps.toLocaleString()}
            </span>
          </div>
        </div>

        {/* 3 Activity Sub-Metrics: Distance, Floors, Intensity Minutes */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[11px] font-bold text-[var(--muted)]">🗺️ 移動距離</div>
            <div className="text-base font-black tabular-nums mt-0.5">
              {typeof g.steps.distanceMeters === 'number' && g.steps.distanceMeters > 0
                ? `${(g.steps.distanceMeters / 1000).toFixed(1)} km`
                : '—'}
            </div>
          </div>
          <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[11px] font-bold text-[var(--muted)]">🪜 爬樓梯</div>
            <div className="text-base font-black tabular-nums mt-0.5">
              {typeof g.steps.floorsAscended === 'number' ? `${g.steps.floorsAscended} 層` : '—'}
            </div>
          </div>
          <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[11px] font-bold text-[var(--muted)]">🏅 當日強度</div>
            <div className="text-base font-black tabular-nums mt-0.5">
              {g.intensityMinutes ? `${g.intensityMinutes.totalWeighted} 分` : '—'}
            </div>
          </div>
        </div>

        {/* Mini 7-Day Steps Sparkbars (tap bar to jump date) */}
        <div className="pt-2 border-t-2 border-[var(--bg)] space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--muted)]">
            <span>近 7 天步數對比</span>
            <span className="tabular-nums">目標 {stepGoal.toLocaleString()} 步</span>
          </div>
          <div className="grid grid-cols-7 gap-1.5 h-20 pt-1">
            {weekSlice.map((item, offset) => {
              const actualIdx = windowStart + offset;
              const active = actualIdx === safeIdx;
              const val = item.garmin.steps.total;
              const hPct = Math.max(12, Math.round((val / (maxWeekSteps || 1)) * 100));
              return (
                <button
                  key={`bar-${item.date}`}
                  type="button"
                  onClick={() => setSelectedIdx(actualIdx)}
                  className="flex flex-col items-center h-full gap-1 cursor-pointer group"
                  title={`${item.date}: ${val.toLocaleString()} 步`}
                >
                  <div className="w-full flex-1 flex items-end">
                    <div
                      className={`w-full rounded-t-lg border-2 transition-all ${
                        active
                          ? 'bg-[var(--primary)] border-[var(--ink)]'
                          : val >= stepGoal
                            ? 'bg-[var(--success)]/75 border-transparent group-hover:border-[var(--border)]'
                            : 'bg-[var(--primary)]/35 border-transparent group-hover:border-[var(--border)]'
                      }`}
                      style={{ height: `${hPct}%` }}
                    />
                  </div>
                  <span
                    className={`text-[10px] tabular-nums shrink-0 ${
                      active ? 'font-black text-[var(--fg)]' : 'font-bold text-[var(--muted)]'
                    }`}
                  >
                    {item.date.slice(8)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. DAILY CALORIES VISUAL BREAKDOWN */}
      <section className="cartoon-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-black">🔥 當日熱量消耗</h3>
          <span className="text-lg font-black tabular-nums">
            {totalKcal !== null ? `${totalKcal.toLocaleString()} kcal` : '—'}
          </span>
        </div>

        <div className="w-full h-4 rounded-full overflow-hidden flex border-2 border-[var(--ink)] bg-[var(--bg)]">
          <div
            style={{ width: `${bmrPct}%`, background: 'var(--chart-1)', opacity: 0.55 }}
            title="基礎代謝"
          />
          <div
            style={{ width: `${activePct}%`, background: 'var(--fox)' }}
            title="活動消耗"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--muted)]">
              <span className="w-2.5 h-2.5 rounded-sm bg-[var(--chart-1)] opacity-60 inline-block" />
              基礎代謝 (BMR)
            </div>
            <div className="text-lg font-black tabular-nums mt-0.5">
              {bmrKcal !== null ? bmrKcal.toLocaleString() : '—'}{' '}
              <span className="text-[11px] font-bold text-[var(--muted)]">kcal</span>
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--muted)]">
              <span className="w-2.5 h-2.5 rounded-sm bg-[var(--fox)] inline-block" />
              活動消耗
            </div>
            <div className="text-lg font-black tabular-nums mt-0.5 text-[var(--fox)]">
              {activeKcal !== null ? `+${activeKcal.toLocaleString()}` : '—'}{' '}
              <span className="text-[11px] font-bold text-[var(--muted)]">kcal</span>
            </div>
          </div>
        </div>
      </section>

      {/* 3 & 4. ENERGY & STRESS 2-COLUMN BENTO PAIR */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        {/* Body Battery Card */}
        <section className="cartoon-card p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-black">🔋 身體電量</h3>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-2xl font-black tabular-nums leading-none">
                  {bbCurrent !== null ? `${bbCurrent}%` : bbWake !== null ? `${bbWake}%` : '—'}
                </span>
                <span className="text-[11px] font-extrabold text-[var(--muted)]">
                  {bbCurrent !== null
                    ? `${isLatest ? '目前' : '當日收尾'}${bbCurrentTime ? ` · ${bbCurrentTime}` : ''}`
                    : '起床電量'}
                </span>
              </div>
            </div>
            <span className="px-2.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs font-black tabular-nums shrink-0">
              起床 {bbWake !== null ? `${bbWake}%` : '—'}
            </span>
          </div>

          {/* Visual 0..100 Range Gauge with Live Position Dot */}
          <div className="space-y-1.5 pt-1">
            <div className="relative w-full h-4 rounded-full bg-[var(--bg)] border-2 border-[var(--border)]">
              {effectiveLow !== null && effectiveHigh !== null && (
                <div
                  className="absolute top-0 bottom-0 rounded-full"
                  style={{
                    left: `${bbRangeStart}%`,
                    width: `${Math.max(8, bbRangeEnd - bbRangeStart)}%`,
                    background: 'linear-gradient(90deg, var(--warning), var(--success))',
                  }}
                />
              )}
              {bbCurrentPct !== null && (
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-2 border-[var(--ink)] shadow-sm"
                  style={{ left: `${bbCurrentPct}%` }}
                  title={`目前電量 ${bbCurrent}%`}
                />
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--muted)] tabular-nums">
              <span>最低 {bbLow ?? '—'}</span>
              <span>最高 {bbHigh ?? '—'}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="p-2 rounded-2xl bg-[var(--success-soft)] border border-[var(--success)]/40">
              <div className="text-[10px] font-extrabold text-[var(--success-lip)]">⚡ 充電</div>
              <div className="text-base font-black text-[var(--success-lip)] tabular-nums">
                {g.bodyBattery.charged !== null ? `+${g.bodyBattery.charged}` : '—'}
              </div>
            </div>
            <div className="p-2 rounded-2xl bg-[var(--warning-soft)] border border-[var(--warning)]/40">
              <div className="text-[10px] font-extrabold text-[var(--warning-lip)]">🔻 耗電</div>
              <div className="text-base font-black text-[var(--warning-lip)] tabular-nums">
                {g.bodyBattery.drained !== null ? `-${g.bodyBattery.drained}` : '—'}
              </div>
            </div>
          </div>
        </section>

        {/* Stress & Rest Card */}
        <section className="cartoon-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-black">🧘 壓力與放鬆</h3>
            <span
              className="px-2.5 py-0.5 rounded-full text-xs font-black"
              style={{ background: stressInfo.bg, color: stressInfo.fg }}
            >
              {stressInfo.text}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-center">
            <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[10px] font-bold text-[var(--muted)]">全天均壓</div>
              <div className="text-base font-black tabular-nums">{g.stress.avg ?? '—'}</div>
            </div>
            <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[10px] font-bold text-[var(--muted)]">夜間均壓</div>
              <div className="text-base font-black tabular-nums">{g.stress.nightAvg ?? '—'}</div>
            </div>
            <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[10px] font-bold text-[var(--muted)]">高壓時長</div>
              <div className="text-base font-black tabular-nums">
                {g.stress.highMinutes !== null ? `${g.stress.highMinutes}分` : '—'}
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-extrabold tabular-nums">
              <span className="text-[var(--muted)]">🌿 放鬆休息總計</span>
              <span className="text-[var(--success-lip)]">
                {g.stress.restMinutes !== null
                  ? `${(g.stress.restMinutes / 60).toFixed(1)} 小時`
                  : '—'}
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-[var(--bg)] border border-[var(--border)]">
              <div style={{ width: `${restSharePct}%`, background: 'var(--success)' }} />
              <div style={{ width: `${100 - restSharePct}%`, background: 'var(--warning)' }} />
            </div>
          </div>
        </section>
      </div>

      {/* 5. COMPLETE SLEEP REPORT CARD */}
      <section className="cartoon-card p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black">🌙 昨夜睡眠完整報告</h3>
            <div className="text-xl font-black tabular-nums mt-0.5">
              {formatDurationHm(g.sleep.totalMinutes)}
            </div>
          </div>
          {g.sleep.score !== null && (
            <div className="px-3 py-1.5 rounded-2xl bg-[var(--secondary)] border-2 border-[var(--primary)]/40 text-center">
              <div className="text-[10px] font-extrabold text-[var(--secondary-fg)]">睡眠評分</div>
              <div className="text-lg font-black text-[var(--secondary-fg)] tabular-nums leading-none">
                {g.sleep.score}
              </div>
            </div>
          )}
        </div>

        {/* Bedtime -> Wake Timeline */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-extrabold tabular-nums">
          <span>🛏️ {formatClockFromMidnight(g.sleep.bedtimeMinFromMidnight)} 入睡</span>
          <span className="flex-1 h-0.5 bg-[var(--border)] mx-1" />
          <span>☀️ {formatClockFromMidnight(g.sleep.waketimeMinFromMidnight)} 起床</span>
        </div>

        {/* Proportional 4-Stage Sleep Bar */}
        {sleepTotal > 0 && (
          <div className="space-y-2">
            <div className="w-full h-4 rounded-full overflow-hidden flex border-2 border-[var(--ink)] bg-[var(--bg)]">
              <div style={{ width: `${deepPct}%`, background: 'var(--chart-6)' }} title="深睡" />
              <div style={{ width: `${remPct}%`, background: 'var(--chart-1)' }} title="REM" />
              <div
                style={{ width: `${lightPct}%`, background: 'var(--chart-4)', opacity: 0.42 }}
                title="淺睡"
              />
              <div style={{ width: `${awakePct}%`, background: 'var(--warning)' }} title="清醒" />
            </div>
            <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
              <div className="p-2 rounded-xl bg-[var(--bg)]">
                <div className="font-bold text-[var(--chart-6)]">深睡</div>
                <div className="font-black tabular-nums">{formatDurationHm(deepM)}</div>
              </div>
              <div className="p-2 rounded-xl bg-[var(--bg)]">
                <div className="font-bold text-[var(--chart-1)]">REM</div>
                <div className="font-black tabular-nums">{formatDurationHm(remM)}</div>
              </div>
              <div className="p-2 rounded-xl bg-[var(--bg)]">
                <div className="font-bold text-[var(--muted)]">淺睡</div>
                <div className="font-black tabular-nums">{formatDurationHm(lightM)}</div>
              </div>
              <div className="p-2 rounded-xl bg-[var(--bg)]">
                <div className="font-bold text-[var(--warning-lip)]">清醒</div>
                <div className="font-black tabular-nums">{awakeM > 0 ? `${awakeM}分` : '0分'}</div>
              </div>
            </div>
          </div>
        )}

        {/* Respiration + Nap footer strip */}
        <div className="grid grid-cols-2 gap-2 text-center">
          <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[11px] font-bold text-[var(--muted)]">🫁 夜間呼吸率</div>
            <div className="text-sm font-black tabular-nums mt-0.5">
              {typeof g.respirationNightBrpm === 'number'
                ? `${g.respirationNightBrpm.toFixed(1)} 次/分`
                : '—'}
            </div>
          </div>
          <div
            className={`p-2.5 rounded-2xl border-2 ${
              (g.sleep.napMinutes ?? 0) > 0
                ? 'bg-[var(--accent-teal-soft)] border-[var(--accent-teal-stroke)]'
                : g.sleep.daytimeRestRecharge && g.sleep.daytimeRestRecharge.totalMinutes > 0
                  ? 'bg-[var(--bg)] border-dashed border-[var(--accent-teal-stroke)]'
                  : 'bg-[var(--bg)] border-[var(--border)]'
            }`}
          >
            <div className="text-[11px] font-bold text-[var(--muted)]">
              {(g.sleep.napMinutes ?? 0) > 0
                ? '💤 白天午睡'
                : g.sleep.daytimeRestRecharge && g.sleep.daytimeRestRecharge.totalMinutes > 0
                  ? '🔋 日間回充（推論）'
                  : '💤 白天午睡／回充'}
            </div>
            <div className="text-sm font-black tabular-nums mt-0.5">
              {typeof g.sleep.napMinutes === 'number' && g.sleep.napMinutes > 0 ? (
                <span className="text-[var(--accent-teal-fg)]">{g.sleep.napMinutes} 分</span>
              ) : g.sleep.daytimeRestRecharge && g.sleep.daytimeRestRecharge.totalMinutes > 0 ? (
                <span className="text-[var(--accent-teal-fg)]">
                  ~{g.sleep.daytimeRestRecharge.totalMinutes} 分 (+{g.sleep.daytimeRestRecharge.bbGain}⚡)
                </span>
              ) : typeof g.sleep.napMinutes === 'number' ? (
                '無'
              ) : (
                '—'
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 6. HEART RATE SPAN & HRV RECOVERY */}
      <section className="cartoon-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-black">❤️ 心率區間與恢復力</h3>
          <span
            className="px-2.5 py-0.5 rounded-full text-xs font-black"
            style={{ background: hrvBadge.bg, color: hrvBadge.fg }}
          >
            {hrvBadge.label}
          </span>
        </div>

        {/* Visual HR Span Bar (35..200 bpm) */}
        <div className="space-y-1">
          <div className="relative w-full h-4 rounded-full bg-[var(--bg)] border-2 border-[var(--border)]">
            {hrMin !== null && hrMax !== null && (
              <div
                className="absolute top-0 bottom-0 rounded-full"
                style={{
                  left: `${hrStartPct}%`,
                  width: `${Math.max(8, hrEndPct - hrStartPct)}%`,
                  background: 'linear-gradient(90deg, var(--primary), var(--fox), var(--error))',
                }}
              />
            )}
            {rhrDotPct !== null && (
              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[2.5px] border-[var(--ink)]"
                style={{ left: `${rhrDotPct}%` }}
                title={`靜息心率 ${rhr} bpm`}
              />
            )}
          </div>
          <div className="flex justify-between text-[10px] font-bold text-[var(--muted)] tabular-nums">
            <span>40 bpm</span>
            <span>白點＝靜息心率</span>
            <span>200 bpm</span>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1.5 text-center">
          <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[10px] font-bold text-[var(--muted)]">靜息心率</div>
            <div className="text-base font-black tabular-nums">{rhr ?? '—'}</div>
          </div>
          <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[10px] font-bold text-[var(--muted)]">當日最低</div>
            <div className="text-base font-black tabular-nums">{hrMin ?? '—'}</div>
          </div>
          <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[10px] font-bold text-[var(--muted)]">當日最高</div>
            <div className="text-base font-black tabular-nums text-[var(--error)]">{hrMax ?? '—'}</div>
          </div>
          <div className="p-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
            <div className="text-[10px] font-bold text-[var(--muted)]">HRV 恢復</div>
            <div className="text-base font-black tabular-nums">
              {g.hrvNightMs ?? '—'}
              <span className="text-[10px] font-bold text-[var(--muted)]"> ms</span>
            </div>
          </div>
        </div>
      </section>

      {/* 7. DAY WORKOUTS DETAIL */}
      <section className="cartoon-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black">🏅 當日運動明細</h3>
          <span className="text-xs font-extrabold text-[var(--muted)] tabular-nums">
            {validWorkouts.length} 場
          </span>
        </div>

        {validWorkouts.length > 0 ? (
          <div className="space-y-2.5">
            {validWorkouts.map((w) => {
              const icon =
                w.type === 'running'
                  ? '🏃'
                  : w.type === 'badminton'
                    ? '🏸'
                    : w.type === 'strength'
                      ? '🏋️'
                      : '⚡';
              return (
                <div
                  key={w.id}
                  className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-lg">{icon}</span>
                      <span className="font-black text-sm truncate">{w.name}</span>
                      <span className="text-xs font-extrabold text-[var(--muted)] tabular-nums shrink-0">
                        {w.durationMinutes} 分
                      </span>
                    </div>
                    {w.activeCalories !== undefined && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-xs font-black tabular-nums shrink-0">
                        🔥 {Math.round(w.activeCalories)} kcal
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-extrabold text-[var(--muted)] tabular-nums">
                    {w.distanceMeters ? (
                      <span>
                        📍 {(w.distanceMeters / 1000).toFixed(2)} km
                        {w.avgPaceSecPerKm ? ` (${formatPaceMinSec(w.avgPaceSecPerKm)})` : ''}
                      </span>
                    ) : null}
                    {w.avgHr ? (
                      <span>
                        ❤️ 均 {Math.round(w.avgHr)}
                        {w.maxHr ? ` / 最高 ${Math.round(w.maxHr)}` : ''} bpm
                      </span>
                    ) : null}
                    {w.steps && w.steps > 50 ? <span>👟 {w.steps.toLocaleString()} 步</span> : null}
                    {typeof w.aerobicTe === 'number' && w.aerobicTe > 0 ? (
                      <span>
                        ⚡ 有氧 TE {w.aerobicTe.toFixed(1)}
                        {typeof w.anaerobicTe === 'number' && w.anaerobicTe > 0
                          ? ` / 無氧 ${w.anaerobicTe.toFixed(1)}`
                          : ''}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-4 text-center text-xs font-bold text-[var(--muted)]">
            🛌 本日為休息恢復日，無運動紀錄
          </div>
        )}
      </section>

      {/* 8. BODY COMPOSITION & EXTRA SENSORS STATUS */}
      {(() => {
        const dayWeight = typeof g.weightKg === 'number' ? g.weightKg : null;
        const displayWeight = dayWeight ?? bundle.body.latestWeightKg;
        const weightIsFallback = dayWeight === null && displayWeight !== null;

        const dayBodyFat =
          typeof rec.bodyPulse?.bodyFatPct === 'number'
            ? rec.bodyPulse.bodyFatPct
            : typeof g.bodyFatPct === 'number'
              ? g.bodyFatPct
              : null;
        const displayBodyFat = dayBodyFat ?? bundle.body.latestBodyFatPct;
        const bodyFatIsFallback = dayBodyFat === null && displayBodyFat !== null;

        const displayMuscle = g.bodyComposition?.muscleMassKg ?? bundle.body.latestMuscleMassKg;
        const displayBmi = g.bodyComposition?.bmi ?? bundle.body.latestBmi;
        const displayWater = g.bodyComposition?.bodyWaterPct ?? bundle.body.latestBodyWaterPct;
        const displayWaist = rec.bodyPulse?.waistCm ?? bundle.body.latestWaistCm;

        return (
          <section className="cartoon-card p-4 space-y-3">
            <h3 className="text-sm font-black">🧬 體態組成與進階感測器</h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--muted)]">
                  <span>⚖️ 體重</span>
                  {weightIsFallback && bundle.body.latestWeightDate && (
                    <span className="text-[10px] font-extrabold text-[var(--primary)]">
                      {bundle.body.latestWeightDate.slice(5).replace('-', '/')}
                    </span>
                  )}
                </div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {displayWeight !== null ? `${displayWeight} kg` : '尚未記錄'}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--muted)]">
                  <span>🔥 體脂率</span>
                  {bodyFatIsFallback && bundle.body.latestBodyFatDate && (
                    <span className="text-[10px] font-extrabold text-[var(--primary)]">
                      {bundle.body.latestBodyFatDate.slice(5).replace('-', '/')}
                    </span>
                  )}
                </div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {displayBodyFat !== null ? `${displayBodyFat}%` : '尚未記錄'}
                </div>
              </div>

              {displayMuscle !== null && (
                <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">💪 肌肉量</div>
                  <div className="text-sm font-black tabular-nums mt-0.5">{displayMuscle} kg</div>
                </div>
              )}

              {(displayBmi !== null || displayWater !== null) && (
                <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                  <div className="text-[11px] font-bold text-[var(--muted)]">
                    {displayWater !== null ? '💧 體水分' : '📊 BMI'}
                  </div>
                  <div className="text-sm font-black tabular-nums mt-0.5">
                    {displayWater !== null ? `${displayWater}%` : displayBmi}
                    {displayWater !== null && displayBmi !== null ? ` · BMI ${displayBmi}` : ''}
                  </div>
                </div>
              )}

              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">📏 腰圍</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {displayWaist !== null ? `${displayWaist} cm` : '尚未記錄'}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">🩸 夜間血氧 SpO2</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {typeof g.spo2NightAvg === 'number' ? `${g.spo2NightAvg}%` : '手錶未開啟'}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] col-span-2 sm:col-span-1">
                <div className="text-[11px] font-bold text-[var(--muted)]">🌡️ 皮膚溫度變化</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {typeof g.skinTempDeviationC === 'number'
                    ? `${g.skinTempDeviationC >= 0 ? '+' : ''}${g.skinTempDeviationC.toFixed(1)}°C`
                    : '手錶未開啟'}
                </div>
              </div>
            </div>
            {(displayWeight === null || displayBodyFat === null || g.spo2NightAvg === null) && (
              <p className="text-[11px] font-bold text-[var(--muted)] leading-relaxed">
                💡 提示：體重與體脂可從 Garmin Connect 體重計、右上角 ⚙️ 連結 Android Health Connect，或在「📈 趨勢 → 熱量體態」／直接請 Gemini 幫你記錄；血氧與皮膚溫度需於 Garmin 手錶睡眠感測設定開啟。
              </p>
            )}
          </section>
        );
      })()}
    </div>
  );
}
