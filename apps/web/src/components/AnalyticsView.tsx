import { useState } from 'react';
import { formatPaceMinSec } from '@venu4/shared';
import type { DashboardBundle } from '../api';

export type AnalyticsSubView = 'autonomic' | 'pmc' | 'sleep' | 'lag' | 'body';

interface Props {
  bundle: DashboardBundle;
  subView: AnalyticsSubView;
  onChangeSubView: (s: AnalyticsSubView) => void;
  onSaveBodyPulse: (pulse: {
    date: string;
    waistCm?: number;
    bodyFatPct?: number;
    proteinHit: boolean;
    hydrationOk: boolean;
    creatineActive: boolean;
  }) => void;
}

export function AnalyticsView({ bundle, subView, onChangeSubView, onSaveBodyPulse }: Props) {
  const [range, setRange] = useState<14 | 30 | 90 | 180>(30);
  const [loadTrack, setLoadTrack] = useState<'srpe' | 'aerobic'>('srpe');

  const latestRec = bundle.records[bundle.records.length - 1];
  const [waistInput, setWaistInput] = useState(
    bundle.body.latestWaistCm ? String(bundle.body.latestWaistCm) : ''
  );
  const [bfInput, setBfInput] = useState('');
  const [proteinHit, setProteinHit] = useState(latestRec?.bodyPulse?.proteinHit ?? true);
  const [hydrationOk, setHydrationOk] = useState(latestRec?.bodyPulse?.hydrationOk ?? true);
  const [creatineActive, setCreatineActive] = useState(bundle.body.creatineActive);
  const [pulseSaved, setPulseSaved] = useState(false);

  if (!latestRec || bundle.hrvSeries.length === 0 || bundle.srpeTrack.length === 0 || bundle.pmcTrack.length === 0) {
    return (
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-6 text-center space-y-2 text-xs">
        <h2 className="text-sm font-semibold">尚無歷史趨勢資料</h2>
        <p className="text-[var(--muted)]">
          已連線至你的個人資料庫（未混入示範假資料）。請先執行 Garmin 分段同步或 Android Health Connect 匯入，系統即自動繪製 5 大深度分析工作台。
        </p>
      </div>
    );
  }

  const recSlice = bundle.records.slice(-range);
  const hrvSlice = bundle.hrvSeries.slice(-range);
  const srpeSlice = bundle.srpeTrack.slice(-range);
  const pmcSlice = bundle.pmcTrack.slice(-range);
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1]!;
  const latestPmc = bundle.pmcTrack[bundle.pmcTrack.length - 1]!;

  // 1. Autonomic synchronized 3-track SVG
  const renderAutonomicSvg = () => {
    const w = 640, xStart = 48, xEnd = 620;
    const n = Math.max(2, hrvSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);

    const lnVals = hrvSlice.map((d) => d.lnRmssd).filter((v): v is number => v !== null);
    const lnMin = Math.min(...lnVals, 3.5) - 0.1;
    const lnMax = Math.max(...lnVals, 4.2) + 0.1;
    const mapLnY = (v: number) => 86 - ((v - lnMin) / (lnMax - lnMin || 1)) * 56;

    const rhrVals = hrvSlice.map((d) => d.rhr).filter((v): v is number => v !== null);
    const rhrMin = Math.min(...rhrVals, 48) - 2;
    const rhrMax = Math.max(...rhrVals, 60) + 2;
    const mapRhrY = (v: number) => 168 - ((v - rhrMin) / (rhrMax - rhrMin || 1)) * 50;

    const last = hrvSlice[hrvSlice.length - 1];
    const swcLowY = last?.swcLowLn ? mapLnY(last.swcLowLn) : 70;
    const swcHighY = last?.swcHighLn ? mapLnY(last.swcHighLn) : 45;

    let lnPath = '';
    hrvSlice.forEach((d, i) => {
      if (d.rolling7dLn === null) return;
      const prevNull = i === 0 || hrvSlice[i - 1]!.rolling7dLn === null;
      lnPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapLnY(d.rolling7dLn).toFixed(1)} `;
    });

    let rhrPath = '';
    hrvSlice.forEach((d, i) => {
      if (d.rhr === null) return;
      const prevNull = i === 0 || hrvSlice[i - 1]!.rhr === null;
      rhrPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapRhrY(d.rhr).toFixed(1)} `;
    });

    return (
      <svg viewBox={`0 0 ${w} 285`} className="w-full h-auto" role="img" aria-label="Autonomic 3-track chart">
        {hrvSlice.map((d, i) =>
          d.quadrant === 'q2_sympathetic_load' ? (
            <rect key={`alert-${d.date}`} x={scaleX(i) - 6} y="14" width="12" height="244" fill="var(--error)" opacity="0.10" />
          ) : null
        )}
        <text x="6" y="24" fontSize="12" fill="var(--chart-1)" fontWeight="600">ln(rMSSD) 7d均線 + 60d SWC</text>
        <rect
          x={xStart}
          y={Math.min(swcHighY, swcLowY)}
          width={xEnd - xStart}
          height={Math.max(4, Math.abs(swcLowY - swcHighY))}
          fill="var(--chart-1)"
          opacity="0.13"
        />
        <text x="42" y="36" textAnchor="end" fontSize="12" fill="var(--muted)">{lnMax.toFixed(1)}</text>
        <text x="42" y="88" textAnchor="end" fontSize="12" fill="var(--muted)">{lnMin.toFixed(1)}</text>
        <path d={lnPath} fill="none" stroke="var(--chart-1)" strokeWidth="2.4" />
        {hrvSlice.map((d, i) =>
          d.lnRmssd !== null ? (
            <circle key={`dot-${d.date}`} cx={scaleX(i)} cy={mapLnY(d.lnRmssd)} r="2.8" fill="var(--chart-1)" opacity="0.55" />
          ) : null
        )}

        <line x1={xStart} y1="100" x2={xEnd} y2="100" stroke="var(--border)" />
        <text x="6" y="114" fontSize="12" fill="var(--chart-2)" fontWeight="600">RHR 靜息心率 (bpm)</text>
        <text x="42" y="128" textAnchor="end" fontSize="12" fill="var(--muted)">{Math.round(rhrMax)}</text>
        <text x="42" y="170" textAnchor="end" fontSize="12" fill="var(--muted)">{Math.round(rhrMin)}</text>
        <path d={rhrPath} fill="none" stroke="var(--chart-2)" strokeWidth="2.1" />

        <line x1={xStart} y1="184" x2={xEnd} y2="184" stroke="var(--border)" />
        <text x="6" y="198" fontSize="12" fill="var(--chart-5)" fontWeight="600">7d ln(rMSSD) CV%（常態 2–8%）</text>
        <line x1={xStart} y1="216" x2={xEnd} y2="216" stroke="var(--warning)" strokeDasharray="3 3" opacity="0.7" />
        <text x="42" y="220" textAnchor="end" fontSize="12" fill="var(--muted)">8%</text>
        {hrvSlice.map((d, i) => {
          if (d.cv7dPct === null) return null;
          const h = Math.min(54, (d.cv7dPct / 12) * 54);
          const barW = Math.max(4, Math.min(16, (xEnd - xStart) / n - 2));
          return (
            <rect
              key={`cv-${d.date}`}
              x={scaleX(i) - barW / 2}
              y={258 - h}
              width={barW}
              height={h}
              fill={d.cv7dPct > 8 ? 'var(--warning)' : 'var(--chart-5)'}
              opacity="0.72"
              rx="1.5"
            />
          );
        })}

        <text x={xStart} y="276" fontSize="12" fill="var(--muted)">{hrvSlice[0]?.date}</text>
        <text x={xEnd} y="276" textAnchor="end" fontSize="12" fill="var(--muted)">{hrvSlice[hrvSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  // 2A. Uncoupled EWMA-ACWR 0.8-1.3 Safe-Zone Chart
  const renderAcwrSvg = () => {
    const w = 640, xStart = 48, xEnd = 620;
    const n = Math.max(2, srpeSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const mapY = (v: number) => 165 - (Math.max(0, Math.min(2.0, v)) / 2.0) * 140;

    let pathD = '';
    srpeSlice.forEach((d, i) => {
      if (d.uncoupledAcwr === null) return;
      const prevNull = i === 0 || srpeSlice[i - 1]!.uncoupledAcwr === null;
      pathD += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapY(d.uncoupledAcwr).toFixed(1)} `;
    });

    return (
      <svg viewBox={`0 0 ${w} 195`} className="w-full h-auto" role="img" aria-label="Uncoupled EWMA-ACWR chart">
        {/* Sweet spot 0.8 - 1.3 */}
        <rect x={xStart} y={mapY(1.3)} width={xEnd - xStart} height={mapY(0.8) - mapY(1.3)} fill="var(--success)" opacity="0.14" />
        {/* Danger line 1.5 */}
        <line x1={xStart} y1={mapY(1.5)} x2={xEnd} y2={mapY(1.5)} stroke="var(--error)" strokeDasharray="4 3" />
        <text x="42" y={mapY(1.5) + 4} textAnchor="end" fontSize="12" fill="var(--error)">1.5</text>
        <text x="42" y={mapY(1.3) + 4} textAnchor="end" fontSize="12" fill="var(--success)">1.3</text>
        <text x="42" y={mapY(0.8) + 4} textAnchor="end" fontSize="12" fill="var(--success)">0.8</text>
        <text x="42" y="168" textAnchor="end" fontSize="12" fill="var(--muted)">0</text>
        <text x={xEnd} y={mapY(1.5) - 5} textAnchor="end" fontSize="12" fill="var(--error)">高負荷警戒線 (1.5)</text>
        <text x={xEnd} y={mapY(1.05)} textAnchor="end" fontSize="12" fill="var(--success)">安全推進甜蜜帶 (0.8–1.3)</text>

        {pathD && <path d={pathD} fill="none" stroke="var(--chart-6)" strokeWidth="2.5" />}
        <text x={xStart} y="186" fontSize="12" fill="var(--muted)">{srpeSlice[0]?.date}</text>
        <text x={xEnd} y="186" textAnchor="end" fontSize="12" fill="var(--muted)">{srpeSlice[srpeSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  // 2B. Dual Y-axis PMC SVG (Track B aerobic hrTSS only)
  const renderPmcSvg = () => {
    const w = 640, xStart = 48, xEnd = 590;
    const n = Math.max(2, pmcSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const maxLoad = Math.max(...pmcSlice.map((p) => Math.max(p.ctl42d, p.atl7d)), 30) * 1.15;
    const mapLoadY = (v: number) => 165 - (v / (maxLoad || 1)) * 135;
    const mapTsbY = (v: number) => 140 - Math.max(-30, Math.min(25, v)) * 1.2;

    const ctlPts = pmcSlice.map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.ctl42d).toFixed(1)}`).join(' ');
    const atlPts = pmcSlice.map((p, i) => `${scaleX(i).toFixed(1)},${mapLoadY(p.atl7d).toFixed(1)}`).join(' ');

    return (
      <svg viewBox={`0 0 ${w} 205`} className="w-full h-auto" role="img" aria-label="Aerobic PMC dual-axis chart">
        <text x="42" y="34" textAnchor="end" fontSize="12" fill="var(--muted)">{Math.round(maxLoad)}</text>
        <text x="42" y="168" textAnchor="end" fontSize="12" fill="var(--muted)">0</text>
        <text x="598" y="114" fontSize="12" fill="var(--success)">+20</text>
        <text x="598" y="144" fontSize="12" fill="var(--muted)">0</text>
        <text x="598" y="176" fontSize="12" fill="var(--warning)">-25</text>
        <line x1={xStart} y1="140" x2={xEnd} y2="140" stroke="var(--border)" strokeDasharray="3 3" />

        {pmcSlice.map((p, i) => {
          const y0 = 140;
          const y1 = mapTsbY(p.tsb);
          const barW = Math.max(3, (xEnd - xStart) / n - 2);
          return (
            <rect
              key={`tsb-${p.date}`}
              x={scaleX(i) - barW / 2}
              y={Math.min(y0, y1)}
              width={barW}
              height={Math.max(1.5, Math.abs(y1 - y0))}
              fill={p.tsb >= 0 ? 'var(--success)' : 'var(--warning)'}
              opacity="0.28"
            />
          );
        })}

        <polyline points={ctlPts} fill="none" stroke="var(--chart-1)" strokeWidth="2.5" />
        <polyline points={atlPts} fill="none" stroke="var(--chart-5)" strokeWidth="2" />
        <text x={xStart} y="196" fontSize="12" fill="var(--muted)">{pmcSlice[0]?.date}</text>
        <text x={xEnd} y="196" textAnchor="end" fontSize="12" fill="var(--muted)">{pmcSlice[pmcSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  // 3. Sleep Architecture Stacked Bars (14d) + Mid-Sleep Regularity Scatter
  const renderSleepSvg = () => {
    const last14 = bundle.records.slice(-14);
    const w = 640, xStart = 48, xEnd = 620;
    const slotW = (xEnd - xStart) / last14.length;
    const barW = Math.max(12, slotW - 10);
    const maxMin = 570; // 9.5h
    const mapH = (min: number) => (Math.min(maxMin, min) / maxMin) * 115;
    const targetY = 140 - mapH(bundle.profile.sleepTargetMinutes);

    // Mid-sleep scatter (y: 175..235 representing 01:30..05:30 = 90..330 min)
    const mapMidY = (m: number) => 235 - ((Math.max(90, Math.min(330, m)) - 90) / 240) * 60;

    return (
      <svg viewBox={`0 0 ${w} 265`} className="w-full h-auto" role="img" aria-label="Sleep architecture and mid-sleep regularity">
        <text x="6" y="18" fontSize="12" fill="var(--fg)" fontWeight="600">近 14 日睡眠時長與光學分期（Deep/REM 屬 Tier-2 參考）</text>
        <line x1={xStart} y1={targetY} x2={xEnd} y2={targetY} stroke="var(--primary)" strokeDasharray="4 3" />
        <text x="42" y={targetY + 4} textAnchor="end" fontSize="12" fill="var(--primary)">{(bundle.profile.sleepTargetMinutes / 60).toFixed(1)}h</text>
        <text x="42" y="142" textAnchor="end" fontSize="12" fill="var(--muted)">0h</text>

        {last14.map((r, i) => {
          const cx = xStart + i * slotW + slotW / 2;
          const s = r.garmin.sleep;
          if (!r.garmin.dataQuality.validNight || !s.totalMinutes) {
            return (
              <text key={r.date} x={cx} y="132" textAnchor="middle" fontSize="12" fill="var(--muted)">○</text>
            );
          }
          const hDeep = mapH(s.deepMinutes ?? 0);
          const hRem = mapH(s.remMinutes ?? 0);
          const hLight = mapH(s.lightMinutes ?? Math.max(0, s.totalMinutes - (s.deepMinutes ?? 0) - (s.remMinutes ?? 0)));
          let y = 140;
          const deepRect = <rect x={cx - barW / 2} y={(y -= hDeep)} width={barW} height={hDeep} fill="var(--chart-6)" opacity="0.85" rx="1" />;
          const remRect = <rect x={cx - barW / 2} y={(y -= hRem)} width={barW} height={hRem} fill="var(--chart-3)" opacity="0.85" />;
          const lightRect = <rect x={cx - barW / 2} y={(y -= hLight)} width={barW} height={hLight} fill="var(--chart-4)" opacity="0.45" rx="1" />;
          return (
            <g key={r.date}>
              {deepRect}
              {remRect}
              {lightRect}
            </g>
          );
        })}

        {/* Lower Track: Mid-sleep Regularity */}
        <line x1={xStart} y1="160" x2={xEnd} y2="160" stroke="var(--border)" />
        <text x="6" y="174" fontSize="12" fill="var(--chart-5)" fontWeight="600">Tier-1 晝夜節律：睡眠中點（Mid-sleep，藍=平日 / 橘=週末）</text>
        <text x="42" y="185" textAnchor="end" fontSize="12" fill="var(--muted)">05:00</text>
        <text x="42" y="236" textAnchor="end" fontSize="12" fill="var(--muted)">01:30</text>
        {last14.map((r, i) => {
          const ms = r.garmin.sleep.midSleepMinFromMidnight;
          if (ms === null) return null;
          const cx = xStart + i * slotW + slotW / 2;
          const dow = new Date(r.date + 'T00:00:00Z').getUTCDay();
          const isWknd = dow === 0 || dow === 6;
          return (
            <circle
              key={`ms-${r.date}`}
              cx={cx}
              cy={mapMidY(ms)}
              r="4.5"
              fill={isWknd ? 'var(--warning)' : 'var(--chart-1)'}
              stroke="var(--card)"
              strokeWidth="1.2"
            />
          );
        })}

        <text x={xStart} y="256" fontSize="12" fill="var(--muted)">{last14[0]?.date.slice(5)}</text>
        <text x={xEnd} y="256" textAnchor="end" fontSize="12" fill="var(--muted)">{last14[last14.length - 1]?.date.slice(5)}</text>
      </svg>
    );
  };

  // 4. Objective Night Stress vs Subjective Hooper Stress Dual-Track
  const renderStressDualSvg = () => {
    const w = 640, xStart = 48, xEnd = 620;
    const n = Math.max(2, recSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);
    const mapObjY = (v: number) => 100 - (Math.min(60, Math.max(0, v)) / 60) * 70;
    const mapSubY = (v: number) => 185 - ((v - 1) / 6) * 55;

    let objPath = '';
    recSlice.forEach((r, i) => {
      const st = r.garmin.stress.nightAvg;
      if (st === null) return;
      const prevNull = i === 0 || recSlice[i - 1]!.garmin.stress.nightAvg === null;
      objPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapObjY(st).toFixed(1)} `;
    });

    let subPath = '';
    recSlice.forEach((r, i) => {
      const hs = r.hooper?.stress ?? null;
      if (hs === null) return;
      const prevNull = i === 0 || (recSlice[i - 1]!.hooper?.stress ?? null) === null;
      subPath += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${mapSubY(hs).toFixed(1)} `;
    });

    return (
      <svg viewBox={`0 0 ${w} 210`} className="w-full h-auto" role="img" aria-label="Objective vs Subjective Stress">
        <text x="6" y="20" fontSize="12" fill="var(--chart-5)" fontWeight="600">客觀夜間均壓（Garmin 0–60）</text>
        <text x="42" y="34" textAnchor="end" fontSize="12" fill="var(--muted)">60</text>
        <text x="42" y="102" textAnchor="end" fontSize="12" fill="var(--muted)">0</text>
        {objPath && <path d={objPath} fill="none" stroke="var(--chart-5)" strokeWidth="2.2" />}

        <line x1={xStart} y1="114" x2={xEnd} y2="114" stroke="var(--border)" />
        <text x="6" y="128" fontSize="12" fill="var(--chart-6)" fontWeight="600">主觀心理壓力（Hooper 1–7）</text>
        <text x="42" y="136" textAnchor="end" fontSize="12" fill="var(--muted)">7</text>
        <text x="42" y="188" textAnchor="end" fontSize="12" fill="var(--muted)">1</text>
        {subPath && <path d={subPath} fill="none" stroke="var(--chart-6)" strokeWidth="2.2" />}

        <text x={xStart} y="204" fontSize="12" fill="var(--muted)">{recSlice[0]?.date}</text>
        <text x={xEnd} y="204" textAnchor="end" fontSize="12" fill="var(--muted)">{recSlice[recSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  // 5. Weight EWMA + True NEAT Paired SVG
  const renderBodyNeatSvg = () => {
    const w = 640, xStart = 48, xEnd = 620;
    const n = Math.max(2, recSlice.length);
    const scaleX = (i: number) => xStart + (i / (n - 1)) * (xEnd - xStart);

    const weights = recSlice.map((r) => r.garmin.weightKg ?? null).filter((v): v is number => v !== null);
    const wMin = (weights.length ? Math.min(...weights) : 65) - 0.8;
    const wMax = (weights.length ? Math.max(...weights) : 72) + 0.8;
    const mapWY = (v: number) => 98 - ((v - wMin) / (wMax - wMin || 1)) * 68;

    // 7d EWMA on slice
    const alpha7 = 2 / 8;
    let ewma: number | null = null;
    const ewmaPts: string[] = [];
    recSlice.forEach((r, i) => {
      if (r.garmin.weightKg) {
        ewma = ewma === null ? r.garmin.weightKg : r.garmin.weightKg * alpha7 + ewma * (1 - alpha7);
      }
      if (ewma !== null) ewmaPts.push(`${scaleX(i).toFixed(1)},${mapWY(ewma).toFixed(1)}`);
    });

    const maxNeat = Math.max(...recSlice.map((r) => r.garmin.steps.neatSteps), bundle.profile.dailyNeatStepGoal * 1.3, 10000);
    const mapNeatH = (s: number) => (s / maxNeat) * 65;
    const goalY = 195 - mapNeatH(bundle.profile.dailyNeatStepGoal);

    return (
      <svg viewBox={`0 0 ${w} 218`} className="w-full h-auto" role="img" aria-label="Weight EWMA and True NEAT steps">
        <text x="6" y="20" fontSize="12" fill="var(--chart-4)" fontWeight="600">體重原始點 ＋ 7 日 EWMA 趨勢（kg）</text>
        <text x="42" y="34" textAnchor="end" fontSize="12" fill="var(--muted)">{wMax.toFixed(1)}</text>
        <text x="42" y="100" textAnchor="end" fontSize="12" fill="var(--muted)">{wMin.toFixed(1)}</text>
        {recSlice.map((r, i) =>
          r.garmin.weightKg ? (
            <circle key={`wt-${r.date}`} cx={scaleX(i)} cy={mapWY(r.garmin.weightKg)} r="2.8" fill="var(--chart-4)" opacity="0.45" />
          ) : null
        )}
        {ewmaPts.length >= 2 && <polyline points={ewmaPts.join(' ')} fill="none" stroke="var(--chart-4)" strokeWidth="2.5" />}

        <line x1={xStart} y1="112" x2={xEnd} y2="112" stroke="var(--border)" />
        <text x="6" y="126" fontSize="12" fill="var(--chart-3)" fontWeight="600">真實 NEAT（已扣除運動步數 · 虛線＝{bundle.profile.dailyNeatStepGoal} 步目標）</text>
        <line x1={xStart} y1={goalY} x2={xEnd} y2={goalY} stroke="var(--success)" strokeDasharray="4 3" opacity="0.7" />
        {recSlice.map((r, i) => {
          const h = mapNeatH(r.garmin.steps.neatSteps);
          const barW = Math.max(3, Math.min(14, (xEnd - xStart) / n - 2));
          const below = r.garmin.steps.neatSteps < bundle.profile.dailyNeatStepGoal;
          return (
            <rect
              key={`nt-${r.date}`}
              x={scaleX(i) - barW / 2}
              y={195 - h}
              width={barW}
              height={h}
              fill={below ? 'var(--warning)' : 'var(--chart-3)'}
              opacity="0.7"
              rx="1.5"
            />
          );
        })}

        <text x={xStart} y="212" fontSize="12" fill="var(--muted)">{recSlice[0]?.date}</text>
        <text x={xEnd} y="212" textAnchor="end" fontSize="12" fill="var(--muted)">{recSlice[recSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  return (
    <div className="space-y-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto max-w-full">
          {(
            [
              ['autonomic', '自律神經三軌'],
              ['pmc', '雙軌負荷 PMC'],
              ['sleep', '睡眠與節律'],
              ['lag', '壓力與 T+1 歸因'],
              ['body', '體態與真實 NEAT'],
            ] as Array<[AnalyticsSubView, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeSubView(id)}
              className={`whitespace-nowrap px-3 py-2 rounded-lg text-xs font-medium cursor-pointer min-h-[38px] ${
                subView === id ? 'bg-[var(--primary)] text-[var(--primary-fg)]' : 'text-[var(--muted)] hover:bg-[var(--secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 bg-[var(--bg)] border border-[var(--border)] rounded-lg p-0.5 text-xs">
          {([14, 30, 90, 180] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-2.5 py-1.5 rounded-md cursor-pointer ${
                range === r ? 'bg-[var(--card)] text-[var(--fg)] font-semibold border border-[var(--border)]' : 'text-[var(--muted)]'
              }`}
            >
              {r}D
            </button>
          ))}
        </div>
      </div>

      {subView === 'autonomic' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold">自律神經上下同步三軌圖（近 {hrvSlice.length} 天）</h3>
            <p className="text-xs text-[var(--muted)]">同步 X 軸堆疊取代誤導雙軸交叉；垂直淡紅背景＝交感負荷警戒日</p>
          </div>
          {renderAutonomicSvg()}
        </div>
      )}

      {subView === 'pmc' && (
        <div className="space-y-4">
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">嚴格雙軌負荷管理（不混算 sRPE-AU 與 hrTSS）</h3>
                <p className="text-xs text-[var(--muted)]">全身內在負荷（重訓＋羽球＋跑步）vs 純耐力有氧心血管 PMC</p>
              </div>
              <div className="flex items-center gap-1 bg-[var(--bg)] border border-[var(--border)] rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setLoadTrack('srpe')}
                  className={`px-2.5 py-1.5 rounded-md cursor-pointer ${
                    loadTrack === 'srpe' ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium' : 'text-[var(--muted)]'
                  }`}
                >
                  軌道 A：全身 sRPE-TL
                </button>
                <button
                  type="button"
                  onClick={() => setLoadTrack('aerobic')}
                  className={`px-2.5 py-1.5 rounded-md cursor-pointer ${
                    loadTrack === 'aerobic' ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium' : 'text-[var(--muted)]'
                  }`}
                >
                  軌道 B：有氧 hrTSS PMC
                </button>
              </div>
            </div>

            {loadTrack === 'srpe' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">Uncoupled EWMA-ACWR</div>
                    <div className="text-lg font-bold tabular-nums mt-0.5">
                      {latestSrpe.uncoupledAcwr !== null ? latestSrpe.uncoupledAcwr.toFixed(2) : '護欄中'}
                    </div>
                    <div className="text-[var(--muted)] mt-0.5">
                      {latestSrpe.acwrGuardedReason ?? '甜蜜帶 0.8–1.3（>1.5 警戒）'}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">本週總負荷 / 週增幅</div>
                    <div className="text-lg font-bold tabular-nums mt-0.5">
                      {latestSrpe.weeklyTotalAu} AU{' '}
                      {latestSrpe.weeklyChangePct !== null
                        ? `(${latestSrpe.weeklyChangePct > 0 ? '+' : ''}${latestSrpe.weeklyChangePct.toFixed(1)}%)`
                        : ''}
                    </div>
                    <div className="text-[var(--muted)] mt-0.5">安全增幅建議 ≤ 10–15% / 週</div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                    <div className="text-[var(--muted)]">Training Monotony (單調度)</div>
                    <div className="text-lg font-bold tabular-nums mt-0.5">
                      {latestSrpe.monotony !== null ? latestSrpe.monotony.toFixed(2) : '—'}
                    </div>
                    <div className="text-[var(--muted)] mt-0.5">&gt; 2.0 提示缺乏高低強度日節奏</div>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-[var(--muted)]">Uncoupled EWMA-ACWR 走勢圖（近 {srpeSlice.length} 天）</div>
                  {renderAcwrSvg()}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span>CTL 體能 <strong>{latestPmc.ctl42d}</strong></span>
                  <span>ATL 疲勞 <strong>{latestPmc.atl7d}</strong></span>
                  <span>TSB 新鮮度 <strong>{latestPmc.tsb}</strong></span>
                  <span>週 Ramp <strong>{latestPmc.rampRateWeekly ?? '—'}</strong></span>
                </div>
                {renderPmcSvg()}
                <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2 text-xs">
                  <div className="flex justify-between font-medium">
                    <span>三區間強度分佈（僅耐力有氧 · 週均 {bundle.zones.weeklyAvgHours}h）</span>
                    <span className="tabular-nums">Z1–2 {bundle.zones.zone12Pct}% · Z3 {bundle.zones.zone3Pct}% · Z4–5 {bundle.zones.zone45Pct}%</span>
                  </div>
                  <div className="w-full h-3 rounded-full overflow-hidden flex bg-[var(--card)]">
                    <div style={{ width: `${bundle.zones.zone12Pct}%`, background: 'var(--chart-3)' }} />
                    <div style={{ width: `${bundle.zones.zone3Pct}%`, background: 'var(--warning)' }} />
                    <div style={{ width: `${bundle.zones.zone45Pct}%`, background: 'var(--error)' }} />
                  </div>
                  <p className="text-[var(--muted)]">{bundle.zones.note}</p>
                </div>
              </div>
            )}
          </div>

          {/* Tri-Sport Specialty Breakdown (28d: Running / Badminton / Strength) */}
          {bundle.sportBreakdown && (
            <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">三項運動專項拆解（近 {bundle.sportBreakdown.windowDays} 天：跑步 / 羽球 / 重訓）</h3>
                  <p className="text-xs text-[var(--muted)]">
                    跑步納入有氧 EF 與 Track B；羽球與重訓走 Track A (sRPE) 避免干擾穩態有氧 PMC
                  </p>
                </div>
                {bundle.sportBreakdown.pendingSrpeWorkouts.length > 0 && (
                  <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--warning)]/15 text-[var(--warning)] font-medium">
                    ⚡ 近 3 天有 {bundle.sportBreakdown.pendingSrpeWorkouts.length} 筆運動尚未補填 sRPE
                  </span>
                )}
              </div>

              {bundle.sportBreakdown.lowerBodyOverlapWarning && (
                <div className="p-3 rounded-lg bg-[var(--warning)]/10 border border-[var(--warning)] text-xs text-[var(--fg)]">
                  <strong>⚠ 下肢負荷重疊提醒：</strong>
                  <span>{bundle.sportBreakdown.lowerBodyOverlapWarning}</span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                {/* Running */}
                <div className="p-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between">
                    <strong className="text-sm">🏃 跑步（有氧核心）</strong>
                    <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                      {bundle.sportBreakdown.running.sessions} 次
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <div className="text-[var(--muted)]">總里程 / 均配速</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.running.totalDistanceKm} km · {formatPaceMinSec(bundle.sportBreakdown.running.avgPaceSecPerKm)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">有氧效率 (EF)</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.running.efficiencyFactor ?? '—'}
                        {bundle.sportBreakdown.running.efTrendPct !== null && (
                          <span
                            className={`ml-1 ${
                              bundle.sportBreakdown.running.efTrendPct >= 0 ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                            }`}
                          >
                            ({bundle.sportBreakdown.running.efTrendPct >= 0 ? '+' : ''}
                            {bundle.sportBreakdown.running.efTrendPct}%)
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">均心率 / 有氧 TE</div>
                      <div className="tabular-nums mt-0.5">
                        {bundle.sportBreakdown.running.avgHr ?? '—'} bpm · TE {bundle.sportBreakdown.running.avgAerobicTe ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">sRPE 總負荷</div>
                      <div className="tabular-nums mt-0.5">{bundle.sportBreakdown.running.srpeTotalAu} AU</div>
                    </div>
                  </div>
                </div>

                {/* Badminton */}
                <div className="p-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between">
                    <strong className="text-sm">🏸 羽球（間歇衝擊）</strong>
                    <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                      {bundle.sportBreakdown.badminton.sessions} 次 · {bundle.sportBreakdown.badminton.totalMinutes}m
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <div className="text-[var(--muted)]">均 / 峰值心率</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.badminton.avgHr ?? '—'} / {bundle.sportBreakdown.badminton.peakHr ?? '—'} bpm
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">Z4–Z5 高強度</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.badminton.highIntensityZ45Minutes} 分鐘
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">平均無氧 TE</div>
                      <div className="tabular-nums mt-0.5">{bundle.sportBreakdown.badminton.avgAnaerobicTe ?? '—'}</div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">sRPE 主負荷</div>
                      <div className="tabular-nums mt-0.5">{bundle.sportBreakdown.badminton.srpeTotalAu} AU</div>
                    </div>
                  </div>
                </div>

                {/* Strength */}
                <div className="p-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between">
                    <strong className="text-sm">🏋️ 重訓（肌力/神經）</strong>
                    <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                      {bundle.sportBreakdown.strength.sessions} 次
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <div className="text-[var(--muted)]">週均有效組數</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.strength.weeklySets} 組/週
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">平均保留次數 (RIR)</div>
                      <div className="font-semibold tabular-nums mt-0.5">
                        {bundle.sportBreakdown.strength.avgRir !== null ? `RIR ${bundle.sportBreakdown.strength.avgRir}` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">sRPE 主負荷</div>
                      <div className="tabular-nums mt-0.5">{bundle.sportBreakdown.strength.srpeTotalAu} AU</div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">近 72h 訓練肌群</div>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {bundle.sportBreakdown.strength.recentMuscleGroups72h.length > 0 ? (
                          bundle.sportBreakdown.strength.recentMuscleGroups72h.map((mg) => (
                            <span
                              key={mg}
                              className="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)]"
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
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {subView === 'sleep' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">睡眠結構與晝夜節律（Tier-1 核心 vs Tier-2 參考）</h3>
              <p className="text-xs text-[var(--muted)]">非對稱睡眠債（單日補眠償還上限 +60m）與 Mid-sleep 節律</p>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium tabular-nums">
              14d 非對稱債：{(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h
            </span>
          </div>
          {renderSleepSvg()}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">Tier-1 · 14d 平均總睡眠 (TST)</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {bundle.sleep.tier1.avgTstMinutes14d
                  ? `${Math.floor(bundle.sleep.tier1.avgTstMinutes14d / 60)}h ${bundle.sleep.tier1.avgTstMinutes14d % 60}m`
                  : '—'}
              </div>
              <div className="text-[var(--success)] mt-0.5">高信度核心決策指標</div>
            </div>
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">Tier-1 · Mid-sleep SD / 社交時差</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                ±{bundle.sleep.tier1.midSleepSdMinutes14d ?? '—'}m / 週末 +{bundle.sleep.tier1.socialJetlagMinutes ?? '—'}m
              </div>
              <div className="text-[var(--muted)] mt-0.5">建議社交時差控制在 &lt; 60 分鐘</div>
            </div>
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">Tier-2 · 光學 Deep / REM（僅參考）</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {bundle.sleep.tier2Reference.avgDeepPct14d ?? '—'}% / {bundle.sleep.tier2Reference.avgRemPct14d ?? '—'}%
              </div>
              <div className="text-[var(--muted)] mt-0.5">{bundle.sleep.tier2Reference.caveat}</div>
            </div>
          </div>
        </div>
      )}

      {subView === 'lag' && (
        <div className="space-y-4">
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-2">
            <h3 className="text-sm font-semibold">客觀夜間壓力 vs 主觀 Hooper 心理壓力（近 {recSlice.length} 天）</h3>
            <p className="text-xs text-[var(--muted)]">對照兩條線可直覺辨識「隱性生理耗損」與「認知情緒過載」</p>
            {renderStressDualSvg()}
          </div>

          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold">T+1 行為觀察關聯矩陣（滾動 28d 基線殘差）</h3>
              <p className="text-xs text-[var(--muted)]">
                嚴格樣本門檻（N&lt;5 鎖定、5–14 灰階低信度、≥15 顯示中位數＋IQR）與共線干擾提示
              </p>
            </div>
            <div className="space-y-2.5 text-xs">
              {bundle.attribution.map((item) => {
                const pct = item.medianHrvDeltaPct ?? 0;
                const barW = Math.min(50, Math.abs(pct) * 2.5);
                return (
                  <div
                    key={item.tag}
                    className={`p-3 rounded-lg bg-[var(--bg)] border ${
                      item.confidenceTier === 'locked_lt5' ? 'border-dashed border-[var(--border)] opacity-75' : 'border-[var(--border)]'
                    } ${item.confidenceTier === 'low_5_14' ? 'opacity-85' : ''} space-y-1.5`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <strong>#{item.tag}</strong>
                        <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] tabular-nums">
                          {item.confidenceTier === 'reliable_ge15'
                            ? `高信度 n=${item.sampleSize}`
                            : item.confidenceTier === 'low_5_14'
                              ? `低樣本觀察 n=${item.sampleSize}/15`
                              : `樣本累積中 ${item.sampleSize}/5`}
                        </span>
                      </div>
                      {item.medianHrvDeltaPct !== null && (
                        <span className="font-mono font-semibold tabular-nums">
                          {pct < 0 ? '▼' : '▲'} HRV {pct > 0 ? '+' : ''}{pct}% · RHR{' '}
                          {item.medianRhrDeltaBpm !== null && item.medianRhrDeltaBpm > 0 ? '+' : ''}
                          {item.medianRhrDeltaBpm ?? '—'} bpm
                        </span>
                      )}
                    </div>

                    {/* Diverging Impact Bar */}
                    {item.medianHrvDeltaPct !== null && (
                      <div className="relative h-2 bg-[var(--card)] rounded-full overflow-hidden border border-[var(--border)]">
                        <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[var(--muted)] opacity-50" />
                        <div
                          className="absolute top-0 bottom-0 rounded-full"
                          style={{
                            left: pct < 0 ? `${50 - barW}%` : '50%',
                            width: `${barW}%`,
                            background: pct < 0 ? 'var(--error)' : 'var(--success)',
                            opacity: item.confidenceTier === 'low_5_14' ? 0.45 : 0.85,
                          }}
                        />
                      </div>
                    )}

                    <div className="text-[var(--muted)]">{item.disclaimer}</div>
                    {item.coOccurrenceWarnings.map((w) => (
                      <div key={w.otherTag} className="text-[var(--warning)]">
                        ⚠ 共現干擾：{w.overlapPct}% 同時出現 #{w.otherTag}，屬複合關聯，非單一因果。
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {subView === 'body' && (
        <div className="space-y-4">
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">體態趨勢（體重 EWMA ＋ 腰圍）與真實 NEAT</h3>
                <p className="text-xs text-[var(--muted)]">
                  階段：{bundle.profile.bodyGoalPhase.toUpperCase()} · 真實 NEAT = 每日總步數 − 運動步數
                </p>
              </div>
              <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium tabular-nums">
                週變化 {bundle.body.weeklyChangePct !== null ? `${bundle.body.weeklyChangePct}%` : '—'}
              </span>
            </div>
            {renderBodyNeatSvg()}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">體重 7d EWMA / 腰圍</div>
                <div className="text-base font-bold tabular-nums mt-0.5">
                  {bundle.body.ewma7dKg ?? '—'} kg · {bundle.body.latestWaistCm ?? '—'} cm
                </div>
                <div className="text-[var(--muted)] mt-0.5">
                  肌酸：{bundle.body.creatineActive ? '使用中（留意儲水）' : '未使用'}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">真實 NEAT（14d 日均）</div>
                <div className="text-base font-bold tabular-nums mt-0.5">
                  {bundle.body.avgNeatSteps14d?.toLocaleString() ?? '—'} 步
                </div>
                <div className={bundle.body.neatCompensationAlert ? 'text-[var(--warning)] mt-0.5' : 'text-[var(--success)] mt-0.5'}>
                  {bundle.body.neatCompensationAlert ? '⚠ 偵測 NEAT 下滑 >20%，留意節能補償' : `達標（目標 ≥${bundle.profile.dailyNeatStepGoal}）`}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">保肌脈動檢核</div>
                <div className="text-base font-bold mt-0.5 tabular-nums">蛋白質達標 {bundle.body.proteinHitDays7d}/7 天</div>
                <div className="text-[var(--muted)] mt-0.5">連續急降週數：{bundle.body.consecutiveFastDropWeeks} 週</div>
              </div>
            </div>
          </div>

          {/* Interactive Body & Nutrition Pulse Form */}
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">記錄體態與極簡營養脈動（{latestRec.date}）</h3>
              <span className="text-[var(--muted)]">每週量一次腰圍即可大幅提升保肌判讀</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <label className="space-y-1">
                <span className="text-[var(--muted)]">腰圍 (cm，選填)</span>
                <input
                  type="number"
                  step="0.1"
                  placeholder="例如 79.5"
                  value={waistInput}
                  onChange={(e) => setWaistInput(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted)]">體脂率 %（選填）</span>
                <input
                  type="number"
                  step="0.1"
                  placeholder="例如 16.5"
                  value={bfInput}
                  onChange={(e) => setBfInput(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] tabular-nums"
                />
              </label>
              <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] cursor-pointer">
                <input type="checkbox" checked={proteinHit} onChange={(e) => setProteinHit(e.target.checked)} />
                <span>今日蛋白質達標</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] cursor-pointer">
                <input type="checkbox" checked={creatineActive} onChange={(e) => setCreatineActive(e.target.checked)} />
                <span>肌酸補充中</span>
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-[var(--muted)]">
                <input type="checkbox" checked={hydrationOk} onChange={(e) => setHydrationOk(e.target.checked)} />
                <span>今日水分攝取充足</span>
              </label>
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
                className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
              >
                {pulseSaved ? '已儲存體態脈動 ✓' : '儲存體態與營養脈動'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
