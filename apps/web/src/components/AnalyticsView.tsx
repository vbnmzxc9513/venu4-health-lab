import { useState } from 'react';
import type { DashboardBundle } from '../api';

export type AnalyticsSubView = 'autonomic' | 'pmc' | 'sleep' | 'lag' | 'body';

interface Props {
  bundle: DashboardBundle;
  subView: AnalyticsSubView;
  onChangeSubView: (s: AnalyticsSubView) => void;
}

export function AnalyticsView({ bundle, subView, onChangeSubView }: Props) {
  const [range, setRange] = useState<14 | 30 | 90 | 180>(30);
  const [loadTrack, setLoadTrack] = useState<'srpe' | 'aerobic'>('srpe');

  const hrvSlice = bundle.hrvSeries.slice(-range);
  const pmcSlice = bundle.pmcTrack.slice(-range);
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1]!;
  const latestPmc = bundle.pmcTrack[bundle.pmcTrack.length - 1]!;

  // Build synchronized 3-track SVG coordinates for Autonomic view
  const renderAutonomicSvg = () => {
    const w = 640;
    const xStart = 48;
    const xEnd = 620;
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
        {/* Shared vertical alert shading for Q2 Sympathetic Load days */}
        {hrvSlice.map((d, i) =>
          d.quadrant === 'q2_sympathetic_load' ? (
            <rect
              key={`alert-${d.date}`}
              x={scaleX(i) - 6}
              y="14"
              width="12"
              height="244"
              fill="var(--error)"
              opacity="0.10"
            />
          ) : null
        )}

        {/* Track 1: ln(rMSSD) */}
        <text x="6" y="24" fontSize="12" fill="var(--chart-1)" fontWeight="600">
          ln(rMSSD) 7d均線 + 60d SWC
        </text>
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

        {/* Track 2: RHR */}
        <line x1={xStart} y1="100" x2={xEnd} y2="100" stroke="var(--border)" />
        <text x="6" y="114" fontSize="12" fill="var(--chart-2)" fontWeight="600">
          RHR 靜息心率 (bpm)
        </text>
        <text x="42" y="128" textAnchor="end" fontSize="12" fill="var(--muted)">{Math.round(rhrMax)}</text>
        <text x="42" y="170" textAnchor="end" fontSize="12" fill="var(--muted)">{Math.round(rhrMin)}</text>
        <path d={rhrPath} fill="none" stroke="var(--chart-2)" strokeWidth="2.1" />

        {/* Track 3: 7d ln(rMSSD) CV% */}
        <line x1={xStart} y1="184" x2={xEnd} y2="184" stroke="var(--border)" />
        <text x="6" y="198" fontSize="12" fill="var(--chart-5)" fontWeight="600">
          7d ln(rMSSD) CV%（常態 2–8%）
        </text>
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
              opacity="0.7"
              rx="1.5"
            />
          );
        })}

        <text x={xStart} y="276" fontSize="12" fill="var(--muted)">{hrvSlice[0]?.date}</text>
        <text x={xEnd} y="276" textAnchor="end" fontSize="12" fill="var(--muted)">{hrvSlice[hrvSlice.length - 1]?.date}</text>
      </svg>
    );
  };

  // Dual Y-axis PMC SVG (Track B aerobic hrTSS only)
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

        {/* TSB positive / negative bars */}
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

  return (
    <div className="space-y-4">
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto max-w-full">
          {(
            [
              ['autonomic', '自律神經三軌'],
              ['pmc', '雙軌負荷 PMC'],
              ['sleep', '睡眠與節律'],
              ['lag', 'T+1 歸因矩陣'],
              ['body', '體態與真實 NEAT'],
            ] as Array<[AnalyticsSubView, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeSubView(id)}
              className={`whitespace-nowrap px-3 py-2 rounded-lg text-xs font-medium cursor-pointer min-h-[38px] ${
                subView === id
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  : 'text-[var(--muted)] hover:bg-[var(--secondary)]'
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
                range === r
                  ? 'bg-[var(--card)] text-[var(--fg)] font-semibold border border-[var(--border)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              {r}D
            </button>
          ))}
        </div>
      </div>

      {subView === 'autonomic' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">自律神經上下同步三軌圖（近 {hrvSlice.length} 天）</h3>
              <p className="text-xs text-[var(--muted)]">
                改採同步 X 軸堆疊取代誤導雙軸交叉；垂直淡紅背景＝交感負荷警戒日
              </p>
            </div>
          </div>
          {renderAutonomicSvg()}
        </div>
      )}

      {subView === 'pmc' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">嚴格雙軌負荷管理（不混算 sRPE-AU 與 hrTSS）</h3>
              <p className="text-xs text-[var(--muted)]">全身內在負荷（重訓＋有氧）vs 純有氧心血管 PMC</p>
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
                  {latestSrpe.weeklyChangePct !== null ? `(${latestSrpe.weeklyChangePct > 0 ? '+' : ''}${latestSrpe.weeklyChangePct.toFixed(1)}%)` : ''}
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
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span>CTL 體能 <strong>{latestPmc.ctl42d}</strong></span>
                <span>ATL 疲勞 <strong>{latestPmc.atl7d}</strong></span>
                <span>TSB 新鮮度 <strong>{latestPmc.tsb}</strong></span>
                <span>週 Ramp <strong>{latestPmc.rampRateWeekly ?? '—'}</strong></span>
              </div>
              {renderPmcSvg()}
              <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs text-[var(--muted)]">
                <strong>三區間強度分佈（僅耐力有氧）</strong>：Z1–2 <strong>{bundle.zones.zone12Pct}%</strong> · Z3{' '}
                <strong>{bundle.zones.zone3Pct}%</strong> · Z4–5 <strong>{bundle.zones.zone45Pct}%</strong> — {bundle.zones.note}
              </div>
            </div>
          )}
        </div>
      )}

      {subView === 'sleep' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">睡眠與晝夜節律（Tier-1 核心 vs Tier-2 參考）</h3>
              <p className="text-xs text-[var(--muted)]">非對稱睡眠債（單日補眠償還上限 +60m）與 Mid-sleep 節律</p>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium tabular-nums">
              14d 非對稱債：{(bundle.sleep.tier1.asymmetricSleepDebtMinutes / 60).toFixed(1)}h
            </span>
          </div>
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
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold">T+1 行為觀察關聯矩陣（滾動 28d 基線殘差）</h3>
            <p className="text-xs text-[var(--muted)]">
              嚴格樣本門檻（N&lt;5 鎖定、5–14 灰階低信度、≥15 顯示中位數＋IQR）與共線干擾提示
            </p>
          </div>
          <div className="space-y-2.5 text-xs">
            {bundle.attribution.map((item) => (
              <div
                key={item.tag}
                className={`p-3 rounded-lg bg-[var(--bg)] border ${
                  item.confidenceTier === 'locked_lt5' ? 'border-dashed border-[var(--border)] opacity-75' : 'border-[var(--border)]'
                } ${item.confidenceTier === 'low_5_14' ? 'opacity-80' : ''} space-y-1`}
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
                      隔日 HRV {item.medianHrvDeltaPct > 0 ? '+' : ''}
                      {item.medianHrvDeltaPct}% · RHR {item.medianRhrDeltaBpm !== null && item.medianRhrDeltaBpm > 0 ? '+' : ''}
                      {item.medianRhrDeltaBpm ?? '—'} bpm
                    </span>
                  )}
                </div>
                <div className="text-[var(--muted)]">{item.disclaimer}</div>
                {item.coOccurrenceWarnings.map((w) => (
                  <div key={w.otherTag} className="text-[var(--warning)]">
                    ⚠ 共現干擾：{w.overlapPct}% 同時出現 #{w.otherTag}，屬複合關聯，非單一因果。
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {subView === 'body' && (
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">體態趨勢（EWMA ＋ 腰圍）與真實 NEAT 監測</h3>
              <p className="text-xs text-[var(--muted)]">
                階段：{bundle.profile.bodyGoalPhase.toUpperCase()} · 真實 NEAT = 每日總步數 − 已記錄運動步數
              </p>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium tabular-nums">
              週變化 {bundle.body.weeklyChangePct !== null ? `${bundle.body.weeklyChangePct}%` : '—'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">體重 7d EWMA / 腰圍</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {bundle.body.ewma7dKg ?? '—'} kg · {bundle.body.latestWaistCm ?? '—'} cm
              </div>
              <div className="text-[var(--muted)] mt-0.5">
                肌酸狀態：{bundle.body.creatineActive ? '使用中（留意水分儲留）' : '未記錄'}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">真實 NEAT（14d 日均）</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {bundle.body.avgNeatSteps14d?.toLocaleString() ?? '—'} 步
              </div>
              <div className={bundle.body.neatCompensationAlert ? 'text-[var(--warning)] mt-0.5' : 'text-[var(--success)] mt-0.5'}>
                {bundle.body.neatCompensationAlert ? '⚠ 偵測 NEAT 下滑 >20%，留意代謝節能補償' : `達標（目標 ≥${bundle.profile.dailyNeatStepGoal}）`}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
              <div className="text-[var(--muted)]">保肌脈動檢核</div>
              <div className="text-base font-bold mt-0.5 tabular-nums">蛋白質達標 {bundle.body.proteinHitDays7d}/7 天</div>
              <div className="text-[var(--muted)] mt-0.5">連續急降週數：{bundle.body.consecutiveFastDropWeeks} 週</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
