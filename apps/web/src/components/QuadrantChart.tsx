import type { HrvDayAnalysis } from '@venu4/shared';

interface Props {
  series: HrvDayAnalysis[];
  onOpenInfo: (title: string, body: string) => void;
}

/**
 * Corrected HRV (ln rMSSD) x RHR 4-Quadrant Chart:
 * X: RHR Z-score (left = lower RHR, right = higher RHR)
 * Y: ln(rMSSD) Z-score (top = higher HRV, bottom = lower HRV)
 */
export function QuadrantChart({ series, onOpenInfo }: Props) {
  const latest = series[series.length - 1];
  if (!latest) return null;

  if (latest.calibrationStage === 'day_1_6') {
    return (
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 flex flex-col items-center justify-center text-center gap-2">
        <h2 className="text-sm font-semibold">ln(rMSSD) × RHR 四象限（基線校準中）</h2>
        <p className="text-xs text-[var(--muted)]">
          已收集 {latest.validCount60d} / 14 晚有效配戴紀錄，滿 7 晚起啟動初步基線，滿 60 晚收斂完整 SWC 區間。
        </p>
      </div>
    );
  }

  const clamp = (z: number) => Math.max(-2.2, Math.min(2.2, z));
  const mapX = (rhrZ: number) => 180 + (clamp(rhrZ) / 2.2) * 140;
  const mapY = (hrvZ: number) => 108 - (clamp(hrvZ) / 2.2) * 86;

  const recent5 = series
    .slice(-5)
    .filter((d) => d.hrvZScore !== null && d.rhrZScore !== null);

  const polylinePts = recent5
    .map((d) => `${mapX(d.rhrZScore!).toFixed(1)},${mapY(d.hrvZScore!).toFixed(1)}`)
    .join(' ');

  const isMissingToday = latest.hrvZScore === null || latest.rhrZScore === null;
  const lastValid = recent5[recent5.length - 1];

  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 flex flex-col justify-between min-w-0">
      <div className="flex items-center justify-between gap-2 mb-1">
        <div>
          <h2 className="text-sm font-semibold">ln(rMSSD) × RHR 四象限即時定位</h2>
          <p className="text-xs text-[var(--muted)]">
            60d SWC (±0.5σ 虛線框) ＋ 近 {recent5.length} 日移動軌跡
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            onOpenInfo(
              '修正版 HRV × RHR 四象限生理學定義',
              '• 左上內區（I 正適應）：ln(rMSSD)↑ 且 RHR↓，副交感恢復佳。\n' +
                '• 極端左上角（III-A 副交感亢進 / NFOR）：HRV > +1.5σ 且 RHR < -1.0σ，若同時伴隨高 Hooper 疲勞或高 ATL，屬非功能性過度訓練警訊。\n' +
                '• 極端左下角（III-B 真正副交感飽和）：耐力訓練者極低心率（≤50 bpm）時竇房結受體飽和致 rMSSD 鈍化。\n' +
                '• 右下區（II 急性交感負荷）：HRV↓ 且 RHR↑，疲勞、高壓或感染前兆。\n' +
                '• 右上區（偽影／共活化）：HRV↑ 且 RHR↑，優先檢查錶帶鬆動或光學量測誤差。'
            )
          }
          className="w-8 h-8 rounded-full border border-[var(--border)] text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer shrink-0"
          aria-label="四象限說明"
        >
          ?
        </button>
      </div>

      <svg viewBox="0 0 360 240" className="w-full h-auto" role="img" aria-label="HRV vs RHR 4-Quadrant">
        <rect x="38" y="16" width="142" height="92" fill="var(--success)" opacity="0.08" rx="4" />
        <rect
          x="38"
          y="16"
          width="66"
          height="36"
          fill="var(--warning)"
          opacity="0.16"
          stroke="var(--warning)"
          strokeDasharray="3 2"
          rx="4"
        />
        <rect x="180" y="108" width="154" height="92" fill="var(--error)" opacity="0.08" rx="4" />
        <rect
          x="38"
          y="164"
          width="76"
          height="36"
          fill="var(--primary)"
          opacity="0.12"
          stroke="var(--primary)"
          strokeDasharray="3 2"
          rx="4"
        />
        <rect
          x="148"
          y="88"
          width="64"
          height="40"
          fill="var(--primary)"
          opacity="0.10"
          stroke="var(--primary)"
          strokeDasharray="4 3"
          rx="4"
        />

        <line x1="116" y1="16" x2="116" y2="200" stroke="var(--border)" strokeDasharray="2 3" opacity="0.6" />
        <line x1="244" y1="16" x2="244" y2="200" stroke="var(--border)" strokeDasharray="2 3" opacity="0.6" />
        <line x1="38" y1="69" x2="334" y2="69" stroke="var(--border)" strokeDasharray="2 3" opacity="0.6" />
        <line x1="38" y1="147" x2="334" y2="147" stroke="var(--border)" strokeDasharray="2 3" opacity="0.6" />

        <line x1="38" y1="108" x2="334" y2="108" stroke="var(--border)" strokeWidth="1.2" />
        <line x1="180" y1="16" x2="180" y2="200" stroke="var(--border)" strokeWidth="1.2" />

        <text x="43" y="33" fontSize="12" fill="var(--warning)" fontWeight="600">III-A NFOR</text>
        <text x="114" y="33" fontSize="12" fill="var(--success)" fontWeight="600">I 正適應</text>
        <text x="196" y="33" fontSize="12" fill="var(--muted)">偽影 / 共活化</text>
        <text x="43" y="186" fontSize="12" fill="var(--primary)" fontWeight="600">III-B 飽和</text>
        <text x="218" y="192" fontSize="12" fill="var(--error)" fontWeight="600">II 交感負荷</text>

        <text x="116" y="214" textAnchor="middle" fontSize="12" fill="var(--muted)">-1σ</text>
        <text x="180" y="214" textAnchor="middle" fontSize="12" fill="var(--muted)">RHR 0</text>
        <text x="244" y="214" textAnchor="middle" fontSize="12" fill="var(--muted)">+1σ</text>
        <text x="180" y="232" textAnchor="middle" fontSize="12" fill="var(--muted)">
          靜息心率 RHR 偏移（低 ← 60d 基線 → 高）
        </text>
        <text x="16" y="108" textAnchor="middle" fontSize="12" fill="var(--muted)" transform="rotate(-90 16 108)">
          ln(rMSSD)
        </text>

        {recent5.length >= 2 && (
          <polyline points={polylinePts} fill="none" stroke="var(--primary)" strokeWidth="2" />
        )}
        {recent5.map((d, idx) => {
          const isLast = idx === recent5.length - 1;
          const cx = mapX(d.rhrZScore!);
          const cy = mapY(d.hrvZScore!);
          if (isLast && !isMissingToday) {
            return (
              <g key={d.date}>
                <circle cx={cx} cy={cy} r="7" fill="var(--warning)" stroke="var(--card)" strokeWidth="2" />
                <text x={cx + 9} y={cy + 4} fontSize="12" fill="var(--fg)" fontWeight="700">
                  今日
                </text>
              </g>
            );
          }
          return (
            <circle
              key={d.date}
              cx={cx}
              cy={cy}
              r={isLast ? 5.5 : 3.5}
              fill={isLast && isMissingToday ? 'none' : 'var(--primary)'}
              stroke={isLast && isMissingToday ? 'var(--muted)' : 'none'}
              strokeDasharray={isLast && isMissingToday ? '3 2' : undefined}
              opacity={0.35 + (idx / Math.max(1, recent5.length)) * 0.55}
            />
          );
        })}
        {isMissingToday && lastValid && (
          <text
            x={mapX(lastValid.rhrZScore!) + 8}
            y={mapY(lastValid.hrvZScore!) + 4}
            fontSize="12"
            fill="var(--muted)"
          >
            缺今日（停前次）
          </text>
        )}
      </svg>
    </div>
  );
}
