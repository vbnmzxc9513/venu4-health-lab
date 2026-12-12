interface SparklineProps {
  values: Array<number | null>;
  bandLow?: number | null;
  bandHigh?: number | null;
  color: string;
  label?: string;
}

/**
 * Compact 14-day inline SVG Sparkline with optional SWC/target shaded band.
 * Cleanly leaves gaps for unworn/missing nights without dropping to zero.
 */
export function Sparkline({ values, bandLow, bandHigh, color, label }: SparklineProps) {
  const w = 200;
  const h = 38;
  const pad = 4;

  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) {
    return (
      <div className="h-9 flex items-center text-xs text-[var(--muted)]">尚無區間數據</div>
    );
  }

  const all = [...valid];
  if (bandLow !== null && bandLow !== undefined) all.push(bandLow);
  if (bandHigh !== null && bandHigh !== undefined) all.push(bandHigh);

  const min = Math.min(...all) * 0.96;
  const max = Math.max(...all) * 1.04;
  const denom = max - min || 1;
  const n = Math.max(2, values.length);
  const scaleX = (i: number) => pad + (i / (n - 1)) * (w - pad * 2);
  const scaleY = (v: number) => h - pad - ((v - min) / denom) * (h - pad * 2);

  let pathD = '';
  values.forEach((v, i) => {
    if (v === null) return;
    const prevNull = i === 0 || values[i - 1] === null;
    pathD += `${prevNull ? 'M' : 'L'}${scaleX(i).toFixed(1)},${scaleY(v).toFixed(1)} `;
  });

  const lastIdx = values.length - 1;
  const lastVal = values[lastIdx];

  const hasBand = bandLow !== null && bandLow !== undefined && bandHigh !== null && bandHigh !== undefined;
  const yLow = hasBand ? scaleY(bandLow!) : 0;
  const yHigh = hasBand ? scaleY(bandHigh!) : 0;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-9 overflow-visible" role="img" aria-label={label ?? 'trend sparkline'}>
      {hasBand && (
        <rect
          x={pad}
          y={Math.min(yHigh, yLow)}
          width={w - pad * 2}
          height={Math.max(2, Math.abs(yLow - yHigh))}
          fill={color}
          opacity="0.13"
          rx="2"
        />
      )}
      <path d={pathD} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {lastVal !== null && lastVal !== undefined ? (
        <circle cx={scaleX(lastIdx)} cy={scaleY(lastVal)} r="3.2" fill={color} stroke="var(--card)" strokeWidth="1.5" />
      ) : (
        <circle
          cx={scaleX(lastIdx)}
          cy={h / 2}
          r="3.2"
          fill="none"
          stroke="var(--muted)"
          strokeDasharray="2 2"
          strokeWidth="1.5"
        />
      )}
    </svg>
  );
}
