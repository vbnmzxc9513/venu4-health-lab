import { useState } from 'react';
import { estimateAutoWorkoutSrpe, formatPaceMinSec, type WorkoutSummary } from '@venu4/shared';
import type { DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  loggedWorkoutIds: Set<string>;
  onOpenWorkoutLogger: (w: WorkoutSummary) => void;
  onShowInfo: (title: string, body: string) => void;
}

export function SportsView({ bundle, loggedWorkoutIds, onOpenWorkoutLogger, onShowInfo }: Props) {
  const [track, setTrack] = useState<'srpe' | 'aerobic'>('srpe');
  const sb = bundle.sportBreakdown;
  const srpeSlice = bundle.srpeTrack.slice(-30);
  const pmcSlice = bundle.pmcTrack.slice(-30);
  const latestSrpe = srpeSlice[srpeSlice.length - 1];
  const latestPmc = pmcSlice[pmcSlice.length - 1];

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

      {/* Tri-Sport 28d Cards */}
      {sb && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-black">近 {sb.windowDays} 天三項專項</h2>
            <button
              type="button"
              onClick={() =>
                onShowInfo(
                  '三項專項科學分流',
                  '跑步計入 Track B 有氧 hrTSS PMC 與有氧效率 EF；羽球與重訓走 Track A 全身 sRPE-TL，避免間歇心率或重訓干擾純耐力有氧曲線。'
                )
              }
              className="btn-3d btn-3d-ghost w-7 h-7 text-xs rounded-full"
              aria-label="專項說明"
            >
              ?
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Running */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-9 h-9 rounded-xl bg-[var(--secondary)] flex items-center justify-center text-lg">
                    🏃
                  </span>
                  <span className="font-black text-base">跑步</span>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs font-extrabold tabular-nums">
                  {sb.running.sessions} 次
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">里程</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.running.totalDistanceKm} <span className="text-xs font-bold">km</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">有氧效率 EF</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.running.efficiencyFactor ?? '—'}
                    {sb.running.efTrendPct !== null && (
                      <span
                        className={`text-xs ml-1 ${
                          sb.running.efTrendPct >= 0 ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                        }`}
                      >
                        {sb.running.efTrendPct >= 0 ? '+' : ''}
                        {sb.running.efTrendPct}%
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-xs font-bold text-[var(--muted)] pt-2 border-t-2 border-[var(--bg)] tabular-nums">
                <span>配速 {formatPaceMinSec(sb.running.avgPaceSecPerKm)}</span>
                <span>均心率 {sb.running.avgHr ?? '—'}</span>
              </div>
            </div>

            {/* Badminton */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-9 h-9 rounded-xl bg-[var(--warning-soft)] flex items-center justify-center text-lg">
                    🏸
                  </span>
                  <span className="font-black text-base">羽球</span>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-xs font-extrabold tabular-nums">
                  {sb.badminton.sessions} 次
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">Z4–Z5 高強度</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.badminton.highIntensityZ45Minutes} <span className="text-xs font-bold">分</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">無氧 TE</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.badminton.avgAnaerobicTe ?? '—'}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-xs font-bold text-[var(--muted)] pt-2 border-t-2 border-[var(--bg)] tabular-nums">
                <span>
                  心率 {sb.badminton.avgHr ?? '—'}/{sb.badminton.peakHr ?? '—'}
                </span>
                <span>{sb.badminton.srpeTotalAu} AU</span>
              </div>
            </div>

            {/* Strength */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-9 h-9 rounded-xl bg-[var(--success-soft)] flex items-center justify-center text-lg">
                    🏋️
                  </span>
                  <span className="font-black text-base">重訓</span>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success-lip)] text-xs font-extrabold tabular-nums">
                  {sb.strength.sessions} 次
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">週均組數</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.strength.weeklySets} <span className="text-xs font-bold">組</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-bold text-[var(--muted)]">平均 RIR</div>
                  <div className="text-xl font-black tabular-nums">
                    {sb.strength.avgRir !== null ? sb.strength.avgRir : '—'}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1 pt-2 border-t-2 border-[var(--bg)] text-[11px] font-extrabold">
                <span className="text-[var(--muted)] mr-1">72h:</span>
                {sb.strength.recentMuscleGroups72h.length > 0 ? (
                  sb.strength.recentMuscleGroups72h.map((mg) => (
                    <span
                      key={mg}
                      className="px-2 py-0.5 rounded-full bg-[var(--bg)] border border-[var(--border)]"
                    >
                      {mg}
                    </span>
                  ))
                ) : (
                  <span className="text-[var(--muted)]">無紀錄</span>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Recent 7-day Workout Log with watch auto-AU & optional 1-tap adjustment */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-black">近 7 天運動紀錄</h2>
          <span className="text-xs font-bold text-[var(--muted)]">手錶已自動算負荷 · 點一下可微調</span>
        </div>

        <div className="space-y-2.5">
          {recent7Workouts.length > 0 ? (
            recent7Workouts.map(({ workout: w, ctx }) => {
              const icon =
                w.type === 'running'
                  ? '🏃'
                  : w.type === 'badminton'
                    ? '🏸'
                    : w.type === 'strength'
                      ? '🏋️'
                      : '⚡';
              const isManual = Boolean(ctx) || loggedWorkoutIds.has(w.id);
              const autoAu = estimateAutoWorkoutSrpe(w) * w.durationMinutes;
              const detailParts: string[] = [`${w.durationMinutes}分`];
              if (w.distanceMeters) detailParts.push(`${(w.distanceMeters / 1000).toFixed(1)}km`);
              if (w.avgPaceSecPerKm) detailParts.push(formatPaceMinSec(w.avgPaceSecPerKm));
              if (w.avgHr) detailParts.push(`心率 ${w.avgHr}`);
              if (ctx?.muscleGroups?.length) detailParts.push(ctx.muscleGroups.join('/'));
              if (ctx?.totalSets ?? w.totalSets) detailParts.push(`${ctx?.totalSets ?? w.totalSets}組`);

              return (
                <div
                  key={`${w.date}-${w.id}`}
                  className="cartoon-card px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] flex items-center justify-center text-xl shrink-0">
                      {icon}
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
                  </div>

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
                  <div className="text-[11px] font-bold text-[var(--muted)]">新鮮度 (TSB)</div>
                  <div className="text-lg font-black tabular-nums">{latestPmc.tsb}</div>
                </div>
              </div>
              {renderPmcSvg()}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-extrabold tabular-nums">
                  <span>跑步心率區間 ({bundle.zones.weeklyAvgHours}h/週)</span>
                  <span className="text-[var(--muted)]">
                    輕鬆 {bundle.zones.zone12Pct}% · 中等 {bundle.zones.zone3Pct}% · 高強{' '}
                    {bundle.zones.zone45Pct}%
                  </span>
                </div>
                <div className="w-full h-3.5 rounded-full overflow-hidden flex border-2 border-[var(--ink)] bg-[var(--bg)]">
                  <div style={{ width: `${bundle.zones.zone12Pct}%`, background: 'var(--success)' }} />
                  <div style={{ width: `${bundle.zones.zone3Pct}%`, background: 'var(--warning)' }} />
                  <div style={{ width: `${bundle.zones.zone45Pct}%`, background: 'var(--error)' }} />
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
