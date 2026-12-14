import type { HrvDayAnalysis } from '@venu4/shared';

interface Props {
  series: HrvDayAnalysis[];
  onOpenInfo: (title: string, body: string) => void;
}

/**
 * Corrected HRV (ln rMSSD) x RHR 4-Quadrant Chart.
 */
export function QuadrantChart({ series, onOpenInfo }: Props) {
  const latest = series[series.length - 1];
  if (!latest) return null;

  if (latest.calibrationStage === 'day_1_6') {
    return (
      <div className="cartoon-card p-5 flex flex-col items-center justify-center text-center gap-2">
        <div className="text-2xl">🧭</div>
        <h3 className="text-sm font-black">自律神經四象限（校準中）</h3>
        <p className="text-xs font-bold text-[var(--muted)]">
          已收集 {latest.validCount60d} / 7 晚有效配戴紀錄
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
    <div className="cartoon-card p-4 flex flex-col justify-between min-w-0">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-black">HRV × RHR 四象限</h3>
          <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)]">
            近 {recent5.length} 日軌跡
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            onOpenInfo(
              '修正版 HRV × RHR 四象限',
              '• 左上（I 正適應）：HRV↑ 且 RHR↓，副交感恢復佳。\n' +
                '• 極端左上（III-A NFOR）：HRV > +1.5σ 且 RHR < -1.0σ，若伴隨高疲勞屬過度訓練警訊。\n' +
                '• 極端左下（III-B 飽和）：極低心率（≤50 bpm）受體飽和致 rMSSD 鈍化。\n' +
                '• 右下（II 交感負荷）：HRV↓ 且 RHR↑，疲勞、高壓或感染前兆。\n' +
                '• 右上（偽影／共活化）：HRV↑ 且 RHR↑，檢查錶帶鬆緊。'
            )
          }
          className="btn-3d btn-3d-ghost w-7 h-7 rounded-full text-xs shrink-0"
          aria-label="四象限說明"
        >
          ?
        </button>
      </div>

      <svg viewBox="0 0 360 232" className="w-full h-auto" role="img" aria-label="HRV vs RHR 4-Quadrant">
        <rect x="38" y="14" width="142" height="94" fill="var(--success)" opacity="0.12" rx="8" />
        <rect
          x="38"
          y="14"
          width="66"
          height="36"
          fill="var(--warning)"
          opacity="0.18"
          stroke="var(--warning)"
          strokeDasharray="3 2"
          rx="6"
        />
        <rect x="180" y="108" width="154" height="92" fill="var(--error)" opacity="0.11" rx="8" />
        <rect
          x="38"
          y="164"
          width="76"
          height="36"
          fill="var(--primary)"
          opacity="0.14"
          stroke="var(--primary)"
          strokeDasharray="3 2"
          rx="6"
        />
        <rect
          x="148"
          y="88"
          width="64"
          height="40"
          fill="var(--primary)"
          opacity="0.12"
          stroke="var(--primary)"
          strokeDasharray="4 3"
          rx="6"
        />

        <line x1="38" y1="108" x2="334" y2="108" stroke="var(--border)" strokeWidth="1.5" />
        <line x1="180" y1="14" x2="180" y2="200" stroke="var(--border)" strokeWidth="1.5" />

        <text x="44" y="31" fontSize="11" fill="var(--warning)" fontWeight="800">
          III-A NFOR
        </text>
        <text x="114" y="31" fontSize="11" fill="var(--success)" fontWeight="800">
          I 正適應
        </text>
        <text x="200" y="31" fontSize="11" fill="var(--muted)" fontWeight="700">
          偽影
        </text>
        <text x="44" y="186" fontSize="11" fill="var(--primary)" fontWeight="800">
          III-B 飽和
        </text>
        <text x="220" y="191" fontSize="11" fill="var(--error)" fontWeight="800">
          II 交感負荷
        </text>

        <text x="180" y="220" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--muted)">
          RHR（低 ← 基線 → 高）
        </text>
        <text
          x="18"
          y="108"
          textAnchor="middle"
          fontSize="11"
          fontWeight="700"
          fill="var(--muted)"
          transform="rotate(-90 18 108)"
        >
          ln(rMSSD)
        </text>

        {recent5.length >= 2 && (
          <polyline
            points={polylinePts}
            fill="none"
            stroke="var(--primary)"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {recent5.map((d, idx) => {
          const isLast = idx === recent5.length - 1;
          const cx = mapX(d.rhrZScore!);
          const cy = mapY(d.hrvZScore!);
          if (isLast && !isMissingToday) {
            return (
              <g key={d.date}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="8"
                  fill="var(--fox)"
                  stroke="var(--ink)"
                  strokeWidth="2.2"
                />
                <text x={cx + 11} y={cy + 4} fontSize="12" fill="var(--fg)" fontWeight="900">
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
              r={isLast ? 5.5 : 3.8}
              fill={isLast && isMissingToday ? 'none' : 'var(--primary)'}
              stroke={isLast && isMissingToday ? 'var(--muted)' : 'none'}
              strokeDasharray={isLast && isMissingToday ? '3 2' : undefined}
              opacity={0.4 + (idx / Math.max(1, recent5.length)) * 0.55}
            />
          );
        })}
        {isMissingToday && lastValid && (
          <text
            x={mapX(lastValid.rhrZScore!) + 8}
            y={mapY(lastValid.hrvZScore!) + 4}
            fontSize="11"
            fontWeight="700"
            fill="var(--muted)"
          >
            停前次
          </text>
        )}
      </svg>
    </div>
  );
}
