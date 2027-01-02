import { useState } from 'react';
import type { DashboardBundle } from '../api';
import { QuadrantChart } from './QuadrantChart';

export type AnalyticsSubView = 'autonomic' | 'sleep' | 'lag' | 'body';

interface Props {
  bundle: DashboardBundle;
  subView: AnalyticsSubView;
  onChangeSubView: (s: AnalyticsSubView) => void;
  onShowInfo: (title: string, body: string) => void;
  onSaveBodyPulse: (pulse: {
    date: string;
    waistCm?: number;
    bodyFatPct?: number;
    proteinHit: boolean;
    hydrationOk: boolean;
    creatineActive: boolean;
  }) => void;
}

const SUB_TABS: Array<{ id: AnalyticsSubView; icon: string; label: string }> = [
  { id: 'autonomic', icon: '❤️', label: '恢復力' },
  { id: 'sleep', icon: '🌙', label: '睡眠' },
  { id: 'lag', icon: '🧠', label: '壓力習慣' },
  { id: 'body', icon: '🔥', label: '熱量體態' },
];

export function AnalyticsView({
  bundle,
  subView,
  onChangeSubView,
  onShowInfo,
  onSaveBodyPulse,
}: Props) {
  const [range, setRange] = useState<14 | 30 | 90 | 180>(30);

  const latestRec = bundle.records[bundle.records.length - 1];
  const [waistInput, setWaistInput] = useState(
    bundle.body.latestWaistCm ? String(bundle.body.latestWaistCm) : ''
  );
  const [bfInput, setBfInput] = useState(
    bundle.body.latestBodyFatPct ? String(bundle.body.latestBodyFatPct) : ''
  );
  const [proteinHit, setProteinHit] = useState(latestRec?.bodyPulse?.proteinHit ?? true);
  const [hydrationOk, setHydrationOk] = useState(latestRec?.bodyPulse?.hydrationOk ?? true);
  const [creatineActive, setCreatineActive] = useState(bundle.body.creatineActive);
  const [pulseSaved, setPulseSaved] = useState(false);
  const [inspectedSleepDate, setInspectedSleepDate] = useState<string | null>(null);
  const [showAllNaps, setShowAllNaps] = useState(false);

  if (!latestRec || bundle.hrvSeries.length === 0) {
    return (
      <div className="cartoon-card p-8 text-center space-y-2">
        <div className="text-3xl">📈</div>
        <h2 className="text-base font-black">尚未有歷史趨勢數據</h2>
        <p className="text-xs font-bold text-[var(--muted)]">
          點右上角 ⚙️ 完成 Garmin 或 Health Connect 同步即可查看。
        </p>
      </div>
    );
  }

  const hrvSlice = bundle.hrvSeries.slice(-range);
  const recSlice = bundle.records.slice(-range);

  // 1. Autonomic 3-Track SVG (HRV SWC + RHR + CV%)
  const renderAutonomicSvg = () => {
    const w = 640;
    const xStart = 44;
    const xEnd = 620;
    const n = Math.max(2, hrvSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);

    const hrvVals = hrvSlice.map((d) => d.hrvMs).filter((v): v is number => v !== null);
    const hrvMin = Math.min(...hrvVals, 35) - 6;
    const hrvMax = Math.max(...hrvVals, 85) + 6;
    const mapHrvY = (v: number) => 104 - ((v - hrvMin) / (hrvMax - hrvMin || 1)) * 76;

    const rhrVals = hrvSlice.map((d) => d.rhr).filter((v): v is number => v !== null);
    const rhrMin = Math.min(...rhrVals, 44) - 3;
    const rhrMax = Math.max(...rhrVals, 62) + 3;
    const mapRhrY = (v: number) => 182 - ((v - rhrMin) / (rhrMax - rhrMin || 1)) * 54;

    let hrvPath = '';
    let rhrPath = '';
    hrvSlice.forEach((d, i) => {
      if (d.rolling7dMs !== null) {
        const prevNull = i === 0 || hrvSlice[i - 1]!.rolling7dMs === null;
        hrvPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapHrvY(d.rolling7dMs).toFixed(1)} `;
      }
      if (d.rhr !== null) {
        const prevNull = i === 0 || hrvSlice[i - 1]!.rhr === null;
        rhrPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapRhrY(d.rhr).toFixed(1)} `;
      }
    });

    const swcBandTop = hrvSlice
      .map((d, i) => (d.swcHighMs ? `${scaleX(i).toFixed(1)},${mapHrvY(d.swcHighMs).toFixed(1)}` : null))
      .filter(Boolean);
    const swcBandBot = [...hrvSlice]
      .reverse()
      .map((d, idx) => {
        const i = hrvSlice.length - 1 - idx;
        return d.swcLowMs ? `${scaleX(i).toFixed(1)},${mapHrvY(d.swcLowMs).toFixed(1)}` : null;
      })
      .filter(Boolean);

    return (
      <svg viewBox={`0 0 ${w} 270`} className="w-full h-auto" role="img" aria-label="自律神經三軌圖">
        {hrvSlice.map((d, i) =>
          d.quadrant === 'q2_sympathetic_load' ? (
            <rect
              key={`warn-${d.date}`}
              x={scaleX(i) - 5}
              y="22"
              width="10"
              height="226"
              fill="var(--error)"
              opacity="0.1"
              rx="3"
            />
          ) : null
        )}

        <text x="6" y="16" fontSize="11" fill="var(--fg)" fontWeight="800">
          HRV 7日均線 ＋ 60d SWC 帶 (ms)
        </text>
        <text x="38" y="34" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {Math.round(hrvMax)}
        </text>
        <text x="38" y="106" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {Math.round(hrvMin)}
        </text>
        {swcBandTop.length > 2 && (
          <polygon points={[...swcBandTop, ...swcBandBot].join(' ')} fill="var(--chart-1)" opacity="0.16" />
        )}
        {hrvPath && (
          <path d={hrvPath} fill="none" stroke="var(--chart-1)" strokeWidth="3" strokeLinecap="round" />
        )}
        {hrvSlice.map((d, i) =>
          d.hrvMs !== null ? (
            <circle key={`h-${d.date}`} cx={scaleX(i)} cy={mapHrvY(d.hrvMs)} r="2.8" fill="var(--chart-1)" />
          ) : null
        )}

        <text x="6" y="124" fontSize="11" fill="var(--fg)" fontWeight="800">
          靜息心率 RHR (bpm)
        </text>
        <text x="38" y="138" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {Math.round(rhrMax)}
        </text>
        <text x="38" y="184" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {Math.round(rhrMin)}
        </text>
        {rhrPath && (
          <path d={rhrPath} fill="none" stroke="var(--chart-2)" strokeWidth="2.6" strokeLinecap="round" />
        )}

        <text x="6" y="200" fontSize="11" fill="var(--fg)" fontWeight="800">
          HRV 穩定度 CV%
        </text>
        <line x1={xStart} y1="216" x2={xEnd} y2="216" stroke="var(--warning)" strokeDasharray="4 3" />
        <text x="38" y="219" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--warning)">
          8%
        </text>
        {hrvSlice.map((d, i) => {
          if (d.cv7dPct === null) return null;
          const h = Math.min(44, (d.cv7dPct / 12) * 44);
          const barW = Math.max(4, Math.min(14, (xEnd - xStart) / n - 2));
          return (
            <rect
              key={`cv-${d.date}`}
              x={scaleX(i) - barW / 2}
              y={248 - h}
              width={barW}
              height={h}
              fill={d.cv7dPct > 8 ? 'var(--warning)' : 'var(--chart-5)'}
              opacity="0.78"
              rx="2.5"
            />
          );
        })}

        <text x={xStart} y="264" fontSize="11" fontWeight="700" fill="var(--muted)">
          {hrvSlice[0]?.date.slice(5)}
        </text>
        <text x={xEnd} y="264" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {hrvSlice[hrvSlice.length - 1]?.date.slice(5)}
        </text>
      </svg>
    );
  };

  const formatClockMin = (min: number) => {
    const norm = ((Math.round(min) % 1440) + 1440) % 1440;
    return `${Math.floor(norm / 60).toString().padStart(2, '0')}:${(norm % 60).toString().padStart(2, '0')}`;
  };

  // 2. Sleep Stacked Bars (14d) + Floating Nap / Inferred Daytime Recharge Caps + Tap-to-Inspect
  const renderSleepSvg = () => {
    const last14 = bundle.records.slice(-14);
    const w = 340;
    const h = 184;
    const xStart = 30;
    const xEnd = 330;
    const yBottom = 152;
    const slotW = (xEnd - xStart) / Math.max(1, last14.length);
    const barW = Math.max(10, Math.min(18, slotW - 5));
    const maxMin = 600;
    const mapH = (min: number) => (Math.min(maxMin, Math.max(0, min)) / maxMin) * 126;
    const targetY = yBottom - mapH(bundle.profile.sleepTargetMinutes);

    const inspectedRec = inspectedSleepDate
      ? last14.find((r) => r.date === inspectedSleepDate) ?? null
      : null;

    return (
      <div className="space-y-2">
        {inspectedRec && (
          <div className="px-3 py-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0 font-bold tabular-nums">
              <span className="font-black text-[var(--fg)]">{inspectedRec.date.slice(5)}</span>
              {' · '}
              <span>
                夜間{' '}
                {inspectedRec.garmin.sleep.totalMinutes
                  ? `${Math.floor(inspectedRec.garmin.sleep.totalMinutes / 60)}h${inspectedRec.garmin.sleep.totalMinutes % 60}m`
                  : '未記錄'}
                {inspectedRec.garmin.sleep.score ? `（評分 ${inspectedRec.garmin.sleep.score}）` : ''}
              </span>
              {(inspectedRec.garmin.sleep.napMinutes ?? 0) > 0 ? (
                <span className="text-[var(--accent-teal-fg)] font-black">
                  {' '}
                  ＋ 💤 午睡 {inspectedRec.garmin.sleep.napMinutes}分
                </span>
              ) : inspectedRec.garmin.sleep.daytimeRestRecharge &&
                inspectedRec.garmin.sleep.daytimeRestRecharge.totalMinutes > 0 ? (
                <span className="text-[var(--accent-teal-fg)] font-black">
                  {' '}
                  ＋ 🔋 日間回充 ~{inspectedRec.garmin.sleep.daytimeRestRecharge.totalMinutes}分 (+
                  {inspectedRec.garmin.sleep.daytimeRestRecharge.bbGain}⚡)
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setInspectedSleepDate(null)}
              className="w-6 h-6 rounded-lg bg-[var(--card)] border border-[var(--border)] text-[10px] font-black text-[var(--muted)] shrink-0 cursor-pointer"
              aria-label="關閉當日明細"
            >
              ✕
            </button>
          </div>
        )}

        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="w-full h-auto"
          role="img"
          aria-label="近 14 日睡眠與日間小睡回充柱狀圖"
        >
          <line
            x1={xStart}
            y1={targetY}
            x2={xEnd}
            y2={targetY}
            stroke="var(--primary)"
            strokeWidth="1.4"
            strokeDasharray="4 3"
          />
          <text x="26" y={targetY + 3} textAnchor="end" fontSize="9.5" fontWeight="800" fill="var(--primary)">
            {(bundle.profile.sleepTargetMinutes / 60).toFixed(1)}h
          </text>
          <text x="26" y={yBottom + 3} textAnchor="end" fontSize="9.5" fontWeight="700" fill="var(--muted)">
            0h
          </text>

          {last14.map((r, i) => {
            const cx = xStart + i * slotW + slotW / 2;
            const s = r.garmin.sleep;
            const isSel = inspectedSleepDate === r.date;
            const confirmedNap = typeof s.napMinutes === 'number' && s.napMinutes > 0 ? s.napMinutes : 0;
            const inferredRecharge =
              confirmedNap === 0 && s.daytimeRestRecharge && s.daytimeRestRecharge.totalMinutes > 0
                ? s.daytimeRestRecharge.totalMinutes
                : 0;
            const capMin = confirmedNap || inferredRecharge;
            const capH = capMin > 0 ? Math.max(5, mapH(capMin)) : 0;

            if (!r.garmin.dataQuality.validNight || !s.totalMinutes) {
              return (
                <g
                  key={r.date}
                  onClick={() => setInspectedSleepDate(isSel ? null : r.date)}
                  className="cursor-pointer"
                >
                  <text x={cx} y={yBottom - 6} textAnchor="middle" fontSize="11" fill="var(--muted)">
                    ○
                  </text>
                  {i % 3 === 0 && (
                    <text x={cx} y={h - 10} textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--muted)">
                      {r.date.slice(5)}
                    </text>
                  )}
                </g>
              );
            }
            const hDeep = mapH(s.deepMinutes ?? 0);
            const hRem = mapH(s.remMinutes ?? 0);
            const hLight = mapH(
              s.lightMinutes ?? Math.max(0, s.totalMinutes - (s.deepMinutes ?? 0) - (s.remMinutes ?? 0))
            );
            let y = yBottom;
            const yDeep = (y -= hDeep);
            const yRem = (y -= hRem);
            const yLight = (y -= hLight);
            const capY = Math.max(8, yLight - 2.5 - capH);

            return (
              <g
                key={r.date}
                onClick={() => setInspectedSleepDate(isSel ? null : r.date)}
                className="cursor-pointer"
              >
                {isSel && (
                  <rect
                    x={cx - slotW / 2 + 1}
                    y="6"
                    width={slotW - 2}
                    height={yBottom - 4}
                    rx="5"
                    fill="var(--primary)"
                    opacity="0.1"
                  />
                )}
                <rect x={cx - barW / 2} y={yDeep} width={barW} height={hDeep} fill="var(--chart-6)" rx="2.5" />
                <rect x={cx - barW / 2} y={yRem} width={barW} height={hRem} fill="var(--chart-1)" rx="2" />
                <rect
                  x={cx - barW / 2}
                  y={yLight}
                  width={barW}
                  height={hLight}
                  fill="var(--chart-4)"
                  opacity="0.45"
                  rx="2.5"
                />
                {/* Floating Daytime Cap (Solid Mint = Garmin Confirmed Nap; Dashed Mint = BB+Stress Inferred Recharge) */}
                {capH > 0 && confirmedNap > 0 && (
                  <rect
                    x={cx - barW / 2}
                    y={capY}
                    width={barW}
                    height={capH}
                    fill="var(--accent-teal-stroke)"
                    rx="2.5"
                  />
                )}
                {capH > 0 && inferredRecharge > 0 && (
                  <rect
                    x={cx - barW / 2}
                    y={capY}
                    width={barW}
                    height={capH}
                    fill="var(--accent-teal-stroke)"
                    fillOpacity="0.2"
                    stroke="var(--accent-teal-stroke)"
                    strokeWidth="1.2"
                    strokeDasharray="2.5 1.8"
                    rx="2.5"
                  />
                )}
                {(i === 0 || i === last14.length - 1 || i % 3 === 0) && (
                  <text x={cx} y={h - 10} textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--muted)">
                    {r.date.slice(5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] font-extrabold text-[var(--muted)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--chart-6)]" />
            深睡
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--chart-1)]" />
            REM
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--chart-4)] opacity-55" />
            淺睡
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--accent-teal-stroke)]" />
            手錶午睡
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm border border-dashed border-[var(--accent-teal-stroke)] bg-[var(--accent-teal-soft)]" />
            推論回充
          </span>
        </div>
      </div>
    );
  };

  // 3. Night Stress vs Hooper Stress SVG
  const renderStressDualSvg = () => {
    const w = 640;
    const xStart = 44;
    const xEnd = 620;
    const n = Math.max(2, recSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const mapObjY = (v: number) => 144 - (Math.min(60, Math.max(0, v)) / 60) * 116;
    const mapSubjY = (v: number) => 144 - ((v - 1) / 6) * 116;

    let objPath = '';
    let subjPath = '';
    recSlice.forEach((r, i) => {
      if (r.garmin.stress.nightAvg !== null) {
        const prevNull = i === 0 || recSlice[i - 1]!.garmin.stress.nightAvg === null;
        objPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapObjY(r.garmin.stress.nightAvg).toFixed(1)} `;
      }
      if (r.hooper) {
        const prevNull = i === 0 || !recSlice[i - 1]!.hooper;
        subjPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapSubjY(r.hooper.stress).toFixed(1)} `;
      }
    });

    return (
      <svg viewBox={`0 0 ${w} 170`} className="w-full h-auto" role="img" aria-label="主客觀壓力對照">
        <text x="38" y="34" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--chart-5)">
          60
        </text>
        <text x="38" y="146" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          0
        </text>
        {objPath && (
          <path d={objPath} fill="none" stroke="var(--chart-5)" strokeWidth="3" strokeLinecap="round" />
        )}
        {subjPath && (
          <path
            d={subjPath}
            fill="none"
            stroke="var(--chart-6)"
            strokeWidth="2.4"
            strokeDasharray="5 4"
            strokeLinecap="round"
          />
        )}
        <text x={xStart} y="164" fontSize="11" fontWeight="700" fill="var(--muted)">
          橘線：客觀夜壓 · 紫虛線：主觀壓力
        </text>
      </svg>
    );
  };

  // 4. Daily Calories Stacked Bar SVG (14d: BMR + Active)
  const renderCaloriesSvg = () => {
    const last14 = bundle.records.slice(-14);
    const w = 640;
    const xStart = 46;
    const xEnd = 620;
    const slotW = (xEnd - xStart) / Math.max(1, last14.length);
    const barW = Math.max(14, slotW - 10);
    const maxKcal = Math.max(
      ...last14.map((r) => r.garmin.calories?.total ?? 0),
      2600
    );
    const niceMax = Math.ceil(maxKcal / 500) * 500;
    const mapH = (kcal: number) => (Math.max(0, kcal) / (niceMax || 1)) * 122;

    return (
      <svg viewBox={`0 0 ${w} 178`} className="w-full h-auto" role="img" aria-label="近 14 天每日熱量消耗">
        <line x1={xStart} y1="26" x2={xEnd} y2="26" stroke="var(--border)" strokeDasharray="4 4" />
        <line x1={xStart} y1="87" x2={xEnd} y2="87" stroke="var(--border)" strokeDasharray="4 4" />
        <text x="40" y="30" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--muted)">
          {niceMax}
        </text>
        <text x="40" y="91" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--muted)">
          {Math.round(niceMax / 2)}
        </text>
        <text x="40" y="150" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--muted)">
          0
        </text>

        {last14.map((r, i) => {
          const cx = xStart + i * slotW + slotW / 2;
          const total = r.garmin.calories?.total ?? null;
          if (!total || total <= 0) {
            return (
              <text key={r.date} x={cx} y="142" textAnchor="middle" fontSize="11" fill="var(--muted)">
                ·
              </text>
            );
          }
          const active = Math.max(0, r.garmin.calories?.active ?? 0);
          const bmr = Math.max(0, r.garmin.calories?.bmr ?? Math.max(0, total - active));
          const hBmr = mapH(bmr);
          const hActive = mapH(active);
          let y = 148;
          return (
            <g key={r.date}>
              <rect
                x={cx - barW / 2}
                y={(y -= hBmr)}
                width={barW}
                height={hBmr}
                fill="var(--chart-1)"
                opacity="0.45"
                rx="3"
              />
              {hActive > 0 && (
                <rect
                  x={cx - barW / 2}
                  y={(y -= hActive)}
                  width={barW}
                  height={hActive}
                  fill="var(--fox)"
                  rx="3"
                />
              )}
              {i % 2 === 0 && (
                <text x={cx} y="168" textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--muted)">
                  {r.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  // 5. Body EWMA + NEAT SVG
  const renderBodyNeatSvg = () => {
    const w = 640;
    const xStart = 44;
    const xEnd = 598;
    const n = Math.max(2, recSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);

    const wVals = recSlice
      .map((r) => r.garmin.weightKg)
      .filter((v): v is number => typeof v === 'number');
    const wMin = Math.min(...wVals, 65) - 1;
    const wMax = Math.max(...wVals, 75) + 1;
    const mapWY = (v: number) => 110 - ((v - wMin) / (wMax - wMin || 1)) * 84;

    const bfPoints: Array<{ idx: number; val: number }> = [];
    recSlice.forEach((r, i) => {
      const bf = r.bodyPulse?.bodyFatPct ?? r.garmin.bodyFatPct;
      if (typeof bf === 'number' && bf > 2 && bf < 70) {
        bfPoints.push({ idx: i, val: bf });
      }
    });
    const bfMin = bfPoints.length ? Math.min(...bfPoints.map((p) => p.val)) - 1.5 : 10;
    const bfMax = bfPoints.length ? Math.max(...bfPoints.map((p) => p.val)) + 1.5 : 30;
    const mapBfY = (v: number) => 110 - ((v - bfMin) / (bfMax - bfMin || 1)) * 84;
    const bfPath = bfPoints
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${scaleX(p.idx).toFixed(1)},${mapBfY(p.val).toFixed(1)}`)
      .join(' ');

    const maxNeat = Math.max(...recSlice.map((r) => r.garmin.steps.neatSteps), 9000);

    let ewma: number | null = null;
    let ewmaPath = '';
    recSlice.forEach((r, i) => {
      const wt = r.garmin.weightKg;
      if (wt !== null && wt !== undefined) {
        ewma = ewma === null ? wt : 0.25 * wt + 0.75 * ewma;
        ewmaPath += `${ewmaPath ? 'L' : 'M'}${scaleX(i).toFixed(1)},${mapWY(ewma).toFixed(1)} `;
      }
    });

    return (
      <svg viewBox={`0 0 ${w} 195`} className="w-full h-auto" role="img" aria-label="體重、體脂與日常步數趨勢">
        <text x="38" y="30" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {wMax.toFixed(0)}
        </text>
        <text x="38" y="112" textAnchor="end" fontSize="11" fontWeight="700" fill="var(--muted)">
          {wMin.toFixed(0)}
        </text>
        {bfPoints.length > 0 && (
          <>
            <text x="604" y="30" textAnchor="start" fontSize="11" fontWeight="800" fill="#F97316">
              {bfMax.toFixed(0)}%
            </text>
            <text x="604" y="112" textAnchor="start" fontSize="11" fontWeight="800" fill="#F97316">
              {bfMin.toFixed(0)}%
            </text>
          </>
        )}
        {ewmaPath && (
          <path d={ewmaPath} fill="none" stroke="var(--chart-1)" strokeWidth="3.2" strokeLinecap="round" />
        )}
        {bfPoints.length >= 2 && (
          <path
            d={bfPath}
            fill="none"
            stroke="#F97316"
            strokeWidth="2.6"
            strokeDasharray="5 4"
            strokeLinecap="round"
          />
        )}
        {bfPoints.map((p) => (
          <circle
            key={`bf-${p.idx}`}
            cx={scaleX(p.idx)}
            cy={mapBfY(p.val)}
            r="4"
            fill="#F97316"
            stroke="#fff"
            strokeWidth="1.5"
          />
        ))}
        {recSlice.map((r, i) => {
          const h = (r.garmin.steps.neatSteps / (maxNeat || 1)) * 52;
          const barW = Math.max(4, Math.min(14, (xEnd - xStart) / n - 2));
          return (
            <rect
              key={`neat-${r.date}`}
              x={scaleX(i) - barW / 2}
              y={176 - h}
              width={barW}
              height={h}
              fill={r.garmin.steps.neatSteps < bundle.profile.dailyNeatStepGoal ? 'var(--warning)' : 'var(--success)'}
              opacity="0.72"
              rx="2.5"
            />
          );
        })}
        <text x={xStart} y="191" fontSize="11" fontWeight="700" fill="var(--muted)">
          藍線：體重 (kg) · 橘線：體脂率 (%) · 柱狀：日常步數
        </text>
      </svg>
    );
  };

  const dailyEnergy = bundle.sportBreakdown?.dailyEnergy;
  const whoPct = dailyEnergy
    ? Math.min(100, Math.round((dailyEnergy.weeklyIntensityMinutes / dailyEnergy.weeklyIntensityGoal) * 100))
    : 0;

  return (
    <div className="space-y-4">
      {/* Sub-view 3D Pill Switch + Range */}
      <div className="space-y-2">
        <div className="grid grid-cols-4 gap-1.5">
          {SUB_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onChangeSubView(t.id)}
              className={`btn-3d px-1.5 py-2 text-xs whitespace-nowrap ${
                subView === t.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
              }`}
            >
              <span className="hidden sm:inline">{t.icon}</span>
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center justify-end gap-1">
          {([14, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setRange(d)}
              className={`btn-3d px-2.5 py-1 text-[11px] tabular-nums ${
                range === d ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
              }`}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* 1. Autonomic / Recovery (Plain-Chinese explainer + Quadrant + 3-Track) */}
      {subView === 'autonomic' && (
        <div className="space-y-4">
          <div className="cartoon-card px-4 py-3 bg-[var(--secondary)]/60 border-[var(--primary)] text-xs font-bold leading-relaxed">
            <span className="font-black text-[var(--secondary-fg)]">💡 什麼是 HRV（恢復力）？</span>{' '}
            它代表身體的修復與抗壓餘裕，沒有絕對標準，只跟「自己平常的藍帶範圍」比——越高代表恢復越好！
          </div>
          <QuadrantChart series={bundle.hrvSeries} onOpenInfo={onShowInfo} />
          <div className="cartoon-card p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black">恢復力與靜息心率走勢（近 {hrvSlice.length} 天）</h3>
              <button
                type="button"
                onClick={() =>
                  onShowInfo(
                    '恢復力三軌解讀',
                    '藍帶為個人 60 天正常區間 (SWC)；紅底直條代表壓力偏高日；最下方波動度 (CV%) > 8% 代表近期恢復起伏較大。'
                  )
                }
                className="btn-3d btn-3d-ghost w-7 h-7 rounded-full text-xs"
              >
                ?
              </button>
            </div>
            {renderAutonomicSvg()}
          </div>
        </div>
      )}

      {/* 2. Sleep (Score + Duration + Respiration + Stages) */}
      {subView === 'sleep' && (
        <div className="cartoon-card p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-black">睡眠品質與睡眠債</h3>
            <span className="px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs font-extrabold tabular-nums">
              14d 債 {(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h
            </span>
          </div>
          {renderSleepSvg()}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">昨夜睡眠評分</div>
              <div className="text-base font-black tabular-nums mt-0.5">
                {latestRec.garmin.sleep.score !== null ? `${latestRec.garmin.sleep.score} 分` : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">14 天均睡</div>
              <div className="text-base font-black tabular-nums mt-0.5">
                {bundle.sleep.tier1.avgTstMinutes14d
                  ? `${(bundle.sleep.tier1.avgTstMinutes14d / 60).toFixed(1)}h`
                  : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">夜間呼吸率</div>
              <div className="text-base font-black tabular-nums mt-0.5">
                {typeof latestRec.garmin.respirationNightBrpm === 'number'
                  ? `${latestRec.garmin.respirationNightBrpm.toFixed(1)} 次/分`
                  : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
              <div className="text-[11px] font-bold text-[var(--muted)]">深睡 / REM</div>
              <div className="text-base font-black tabular-nums mt-0.5">
                {bundle.sleep.tier2Reference.avgDeepPct14d ?? '—'}/{bundle.sleep.tier2Reference.avgRemPct14d ?? '—'}%
              </div>
            </div>
          </div>
          <div className="text-[11px] font-bold text-[var(--muted)] text-center tabular-nums">
            入睡作息波動：±{bundle.sleep.tier1.midSleepSdMinutes14d ?? '—'} 分鐘（越低代表作息越規律）
          </div>

          {/* Daytime Nap & Zero-Manual Passive Recharge Card (14d) */}
          {(() => {
            const fmtClock = (min: number) => {
              const clamped = Math.max(0, Math.min(1439, Math.round(min)));
              const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
              const mm = String(clamped % 60).padStart(2, '0');
              return `${hh}:${mm}`;
            };
            const last14 = bundle.records.slice(-14);
            const events = last14
              .map((r) => {
                const s = r.garmin.sleep;
                const napMin = typeof s.napMinutes === 'number' && s.napMinutes > 0 ? s.napMinutes : 0;
                const dr = s.daytimeRestRecharge;
                const totalMin = napMin > 0 ? napMin : (dr?.totalMinutes ?? 0);
                if (totalMin <= 0) return null;
                const isConfirmed = napMin > 0 || dr?.confidence === 'confirmed_nap';
                const primarySeg = dr?.segments?.[0];
                const windowLabel = primarySeg
                  ? `${fmtClock(primarySeg.startMinFromMidnight)}–${fmtClock(primarySeg.endMinFromMidnight)}`
                  : null;
                return {
                  date: r.date,
                  totalMin,
                  isConfirmed,
                  bbGain: dr?.bbGain ?? 0,
                  lateWarning: Boolean(dr?.lateNapWarning || totalMin > 45),
                  windowLabel,
                  segCount: dr?.segments?.length ?? 1,
                };
              })
              .filter((e): e is NonNullable<typeof e> => e !== null)
              .reverse();

            const confirmed = events.filter((e) => e.isConfirmed);
            const inferred = events.filter((e) => !e.isConfirmed);
            const avgConfirmed =
              confirmed.length > 0
                ? Math.round(confirmed.reduce((a, b) => a + b.totalMin, 0) / confirmed.length)
                : 0;
            const avgInferred =
              inferred.length > 0
                ? Math.round(inferred.reduce((a, b) => a + b.totalMin, 0) / inferred.length)
                : 0;
            const visibleEvents = showAllNaps ? events : events.slice(0, 3);

            return (
              <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm">☀️</span>
                    <span className="text-xs font-black">近 14 天日間小睡與回充</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onShowInfo(
                        '零手動日間小睡與回充偵測',
                        'Garmin 自動午睡常漏抓 15–30 分鐘短睡或姿勢不符的閉目養神。本系統免手動設定，同時整合兩層訊號：① 手錶原生偵測午睡（實心青綠）；② 從白天 Body Battery 靜息上升＋低壓力（<25）＋低心率自動推論副交感回充（虛線青綠）。為維護科學嚴謹度，日間小睡／回充不扣抵夜間睡眠債，並於 15:30 後或超過 45 分鐘提示「偏晚」。'
                      )
                    }
                    className="btn-3d btn-3d-ghost w-6 h-6 rounded-full text-[11px] shrink-0"
                    aria-label="日間小睡偵測說明"
                  >
                    ?
                  </button>
                </div>

                {events.length === 0 ? (
                  <p className="text-[11px] font-bold text-[var(--muted)] leading-relaxed">
                    近 14 天未偵測到日間午睡或顯著副交感回充段（系統會自動融合手錶午睡與白天電量／低壓力回充，無須手動輸入）。
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-extrabold tabular-nums">
                      {confirmed.length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-[var(--accent-teal-soft)] text-[var(--accent-teal-fg)] border border-[var(--accent-teal-stroke)]/40">
                          💤 手錶午睡 {confirmed.length} 天 · 均 {avgConfirmed} 分
                        </span>
                      )}
                      {inferred.length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-[var(--accent-teal-soft)]/70 text-[var(--accent-teal-fg)] border border-dashed border-[var(--accent-teal-stroke)]">
                          🔋 推論回充 {inferred.length} 天 · 均 {avgInferred} 分
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {visibleEvents.map((ev) => (
                        <div
                          key={ev.date}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--card)] border border-[var(--border)] text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-black tabular-nums text-[var(--fg)]">
                              {ev.date.slice(5)}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold shrink-0 ${
                                ev.isConfirmed
                                  ? 'bg-[var(--accent-teal-soft)] text-[var(--accent-teal-fg)]'
                                  : 'bg-[var(--accent-teal-soft)]/60 text-[var(--accent-teal-fg)] border border-dashed border-[var(--accent-teal-stroke)]'
                              }`}
                            >
                              {ev.isConfirmed ? '💤 午睡' : '🔋 回充'}
                            </span>
                            {ev.windowLabel && (
                              <span className="font-bold text-[var(--muted)] tabular-nums truncate">
                                {ev.windowLabel}
                                {ev.segCount > 1 ? ` (+${ev.segCount - 1})` : ''}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                            <span className="font-black text-[var(--accent-teal-fg)]">
                              {ev.isConfirmed ? `${ev.totalMin}分` : `~${ev.totalMin}分`}
                            </span>
                            {ev.bbGain > 0 && (
                              <span className="font-extrabold text-[var(--muted)]">
                                +{ev.bbGain}⚡
                              </span>
                            )}
                            {ev.lateWarning && (
                              <span
                                className="px-1.5 py-0.5 rounded-md bg-[var(--warn-bg)] text-[var(--warn)] text-[10px] font-black"
                                title="15:30 後結束或超過 45 分鐘可能延後夜間入睡"
                              >
                                ⚠️ 偏晚
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {events.length > 3 && (
                      <button
                        type="button"
                        onClick={() => setShowAllNaps((v) => !v)}
                        className="w-full py-1 rounded-xl text-[11px] font-extrabold text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--card)] transition cursor-pointer"
                      >
                        {showAllNaps ? '收合紀錄 ▴' : `展開全部 ${events.length} 筆紀錄 ▾`}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* 3. Stress & T+1 Behavior Attribution */}
      {subView === 'lag' && (
        <div className="space-y-4">
          <div className="cartoon-card p-4 space-y-2">
            <h3 className="text-sm font-black">主客觀壓力對照（近 {recSlice.length} 天）</h3>
            {renderStressDualSvg()}
          </div>

          <div className="cartoon-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black">昨夜習慣 → 隔日恢復力影響</h3>
              <button
                type="button"
                onClick={() =>
                  onShowInfo(
                    '習慣關聯門檻',
                    '計算相對 28 天基線殘差：累積少於 5 次暫不顯示數字；5–14 次為參考；達 15 次以上才屬穩定個人規律。'
                  )
                }
                className="btn-3d btn-3d-ghost w-7 h-7 rounded-full text-xs"
              >
                ?
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              {bundle.attribution.map((item) => {
                const pct = item.medianHrvDeltaPct ?? 0;
                const barW = Math.min(50, Math.abs(pct) * 2.5);
                return (
                  <div
                    key={item.tag}
                    className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-black">#{item.tag}</span>
                        <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)] text-[11px] font-extrabold tabular-nums">
                          {item.sampleSize} 次
                        </span>
                      </div>
                      {item.medianHrvDeltaPct !== null && (
                        <span
                          className={`font-black tabular-nums ${
                            pct < 0 ? 'text-[var(--error)]' : 'text-[var(--success)]'
                          }`}
                        >
                          {pct > 0 ? '+' : ''}
                          {pct}% 恢復力
                        </span>
                      )}
                    </div>
                    {item.medianHrvDeltaPct !== null && (
                      <div className="relative h-2.5 bg-[var(--card)] rounded-full overflow-hidden border border-[var(--border)]">
                        <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-[var(--border)]" />
                        <div
                          className="absolute top-0 bottom-0 rounded-full"
                          style={{
                            left: pct < 0 ? `${50 - barW}%` : '50%',
                            width: `${barW}%`,
                            background: pct < 0 ? 'var(--error)' : 'var(--success)',
                            opacity: item.confidenceTier === 'low_5_14' ? 0.5 : 0.9,
                          }}
                        />
                      </div>
                    )}
                    {item.coOccurrenceWarnings.length > 0 && (
                      <div className="text-[11px] font-bold text-[var(--warning)]">
                        ⚠ 常與 #{item.coOccurrenceWarnings[0]!.otherTag} 同時發生
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 4. Calories, WHO Intensity Minutes, Body Weight & NEAT */}
      {subView === 'body' && (
        <div className="space-y-4">
          {/* Daily Calories & WHO Intensity Minutes Card */}
          <div className="cartoon-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black">🔥 每日熱量消耗（近 14 天）</h3>
              <span className="px-2.5 py-1 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-xs font-extrabold tabular-nums">
                7d 均 {dailyEnergy?.avgTotalKcal7d?.toLocaleString() ?? '—'} kcal
              </span>
            </div>
            {renderCaloriesSvg()}
            <div className="flex items-center justify-center gap-4 text-[11px] font-bold text-[var(--muted)]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[var(--fox)] inline-block" /> 活動消耗
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[var(--chart-1)] opacity-50 inline-block" /> 基礎代謝 (BMR)
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">7 日均總消耗</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {dailyEnergy?.avgTotalKcal7d?.toLocaleString() ?? '—'} <span className="text-[10px]">kcal</span>
                </div>
              </div>
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">7 日均活動</div>
                <div className="text-sm font-black tabular-nums mt-0.5 text-[var(--fox)]">
                  +{dailyEnergy?.avgActiveKcal7d?.toLocaleString() ?? '—'} <span className="text-[10px]">kcal</span>
                </div>
              </div>
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">基礎代謝</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {dailyEnergy?.avgBmrKcal7d?.toLocaleString() ?? '—'} <span className="text-[10px]">kcal</span>
                </div>
              </div>
            </div>

            {dailyEnergy && (
              <div className="pt-1 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-extrabold tabular-nums">
                  <span>🏅 WHO 每週中高強度活動</span>
                  <span className={whoPct >= 100 ? 'text-[var(--success)]' : 'text-[var(--primary)]'}>
                    {dailyEnergy.weeklyIntensityMinutes} / {dailyEnergy.weeklyIntensityGoal} 分
                    {whoPct >= 100 ? ' · 已達標 ✓' : ''}
                  </span>
                </div>
                <div className="w-full h-3 rounded-full overflow-hidden border-2 border-[var(--ink)] bg-[var(--bg)]">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${whoPct}%`,
                      background: whoPct >= 100 ? 'var(--success)' : 'var(--primary)',
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="cartoon-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black">體重、體脂趨勢與日常步數 (NEAT)</h3>
              <span className="px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs font-extrabold tabular-nums">
                {bundle.body.weeklyChangePct !== null ? `${bundle.body.weeklyChangePct}%/週` : '—'}
              </span>
            </div>
            {renderBodyNeatSvg()}
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">
                  ⚖️ 體重{bundle.body.latestWeightDate ? ` (${bundle.body.latestWeightDate.slice(5)})` : ''}
                </div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {bundle.body.latestWeightKg !== null ? `${bundle.body.latestWeightKg} kg` : '尚未記錄'}
                </div>
              </div>
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">
                  🔥 體脂率{bundle.body.latestBodyFatDate ? ` (${bundle.body.latestBodyFatDate.slice(5)})` : ''}
                </div>
                <div className="text-sm font-black tabular-nums mt-0.5 text-[#EA580C]">
                  {bundle.body.latestBodyFatPct !== null ? `${bundle.body.latestBodyFatPct}%` : '尚未記錄'}
                </div>
              </div>
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">
                  {bundle.body.latestMuscleMassKg !== null ? '💪 肌肉量 · 📏 腰圍' : '📏 腰圍 · 🥩 蛋白'}
                </div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {bundle.body.latestMuscleMassKg !== null
                    ? `${bundle.body.latestMuscleMassKg}kg · ${bundle.body.latestWaistCm ?? '—'}cm`
                    : `${bundle.body.latestWaistCm ?? '—'}cm · ${bundle.body.proteinHitDays7d}/7 天`}
                </div>
              </div>
              <div className="p-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)]">
                <div className="text-[11px] font-bold text-[var(--muted)]">👟 日常步數</div>
                <div className="text-sm font-black tabular-nums mt-0.5">
                  {bundle.body.avgNeatSteps14d?.toLocaleString() ?? '—'} 步
                </div>
              </div>
            </div>
          </div>

          <div className="cartoon-card p-4 space-y-3 text-xs">
            <h3 className="text-sm font-black">快速記錄體態脈動</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="number"
                step="0.1"
                placeholder="腰圍 (cm)"
                value={waistInput}
                onChange={(e) => setWaistInput(e.target.value)}
                className="px-3 py-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold tabular-nums"
              />
              <input
                type="number"
                step="0.1"
                placeholder="體脂率 (%)"
                value={bfInput}
                onChange={(e) => setBfInput(e.target.value)}
                className="px-3 py-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold tabular-nums"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setProteinHit((v) => !v)}
                className={`btn-3d px-3 py-1.5 text-xs ${
                  proteinHit ? 'btn-3d-green' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                🥩 蛋白達標
              </button>
              <button
                type="button"
                onClick={() => setHydrationOk((v) => !v)}
                className={`btn-3d px-3 py-1.5 text-xs ${
                  hydrationOk ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                💧 水分充足
              </button>
              <button
                type="button"
                onClick={() => setCreatineActive((v) => !v)}
                className={`btn-3d px-3 py-1.5 text-xs ${
                  creatineActive ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                ⚡ 肌酸中
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                onSaveBodyPulse({
                  date: latestRec.date,
                  waistCm: waistInput ? Number(waistInput) : undefined,
                  bodyFatPct: bfInput ? Number(bfInput) : undefined,
                  proteinHit,
                  hydrationOk,
                  creatineActive,
                });
                setPulseSaved(true);
                setTimeout(() => setPulseSaved(false), 1600);
              }}
              className="btn-3d btn-3d-primary w-full py-2.5 text-sm"
            >
              {pulseSaved ? '已儲存體態紀錄 ✓' : '儲存體態脈動'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
