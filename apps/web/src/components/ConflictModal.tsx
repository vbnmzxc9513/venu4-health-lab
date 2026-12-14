import type { CheckinConflictPayload } from '../api';

interface Props {
  payload: CheckinConflictPayload;
  localHooper: { sleep: number; stress: number; fatigue: number; doms: number };
  localBehaviors: Array<{ behaviorDate: string; tag: string }>;
  onResolve: (mode: 'smart_merge' | 'overwrite' | 'reload') => void;
}

export function ConflictModal({ payload, localHooper, localBehaviors, onResolve }: Props) {
  const localTotal = localHooper.sleep + localHooper.stress + localHooper.fatigue + localHooper.doms;
  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full sm:max-w-lg bg-[var(--card)] border border-[var(--warning)] rounded-t-2xl sm:rounded-2xl p-5 space-y-3.5 text-xs">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[var(--warning)]">
            ⚠ 偵測到多端寫入版本衝突（HTTP 409）
          </h3>
          <p className="text-[var(--muted)] leading-relaxed">
            {payload.morningDate} 的主觀紀錄已被{' '}
            <strong>{payload.remoteHooper.writtenBy}</strong> 更新至{' '}
            <code className="font-mono">v{payload.remoteVersion}</code>
            （你編輯中的是 <code className="font-mono">v{payload.expectedVersion}</code>）。
            為避免靜默覆寫，請選擇合併方式：
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-1">
            <div className="font-semibold text-[var(--muted)]">
              遠端版本 ({payload.remoteHooper.writtenBy})
            </div>
            <div className="font-mono">
              睡 {payload.remoteHooper.sleep} · 壓 {payload.remoteHooper.stress} · 疲{' '}
              {payload.remoteHooper.fatigue} · 痠 {payload.remoteHooper.doms}（總{' '}
              {payload.remoteHooper.total}/28）
            </div>
            {payload.remoteHooper.note && (
              <div className="text-[var(--muted)] truncate">備註：{payload.remoteHooper.note}</div>
            )}
            <div className="text-[var(--muted)]">
              標籤：{payload.remoteBehaviors.map((b) => `#${b.tag}`).join(' ') || '無'}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--primary)] space-y-1">
            <div className="font-semibold text-[var(--primary)]">你目前編輯的版本</div>
            <div className="font-mono">
              睡 {localHooper.sleep} · 壓 {localHooper.stress} · 疲 {localHooper.fatigue} · 痠{' '}
              {localHooper.doms}（總 {localTotal}/28）
            </div>
            <div className="text-[var(--muted)]">
              標籤：{localBehaviors.map((b) => `#${b.tag}`).join(' ') || '無'}
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            type="button"
            onClick={() => onResolve('smart_merge')}
            className="flex-1 py-2.5 px-3 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
          >
            智慧合併（保留遠端備註/標籤＋套用我的分數）
          </button>
          <button
            type="button"
            onClick={() => onResolve('overwrite')}
            className="py-2.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-medium cursor-pointer"
          >
            以我的版本覆蓋
          </button>
          <button
            type="button"
            onClick={() => onResolve('reload')}
            className="py-2.5 px-3 rounded-lg text-[var(--muted)] cursor-pointer"
          >
            載入遠端
          </button>
        </div>
      </div>
    </div>
  );
}
