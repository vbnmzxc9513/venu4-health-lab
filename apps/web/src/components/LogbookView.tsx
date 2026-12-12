import { useState } from 'react';
import type { PhysiologyProfile } from '@venu4/shared';
import type { DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  onUpdateProfile: (patch: Partial<PhysiologyProfile>) => void;
  onTriggerBackfill: () => void;
}

export function LogbookView({ bundle, onUpdateProfile, onTriggerBackfill }: Props) {
  const recent28 = bundle.records.slice(-28);
  const [selectedDate, setSelectedDate] = useState(recent28[recent28.length - 1]?.date ?? '');
  const [hrMax, setHrMax] = useState(bundle.profile.hrMax);
  const [lthr, setLthr] = useState(bundle.profile.lthr);
  const [sleepHours, setSleepHours] = useState(bundle.profile.sleepTargetMinutes / 60);
  const [bodyPhase, setBodyPhase] = useState(bundle.profile.bodyGoalPhase);
  const [savedNotice, setSavedNotice] = useState(false);

  const selectedRec = bundle.records.find((r) => r.date === selectedDate);
  const selectedHrv = bundle.hrvSeries.find((h) => h.date === selectedDate);

  const symbolFor = (quadrant: string) => {
    if (quadrant === 'missing_data') return { sym: '○', cls: 'text-[var(--muted)]' };
    if (quadrant === 'q2_sympathetic_load' || quadrant === 'q3a_parasympathetic_nfor') {
      return { sym: '▲', cls: 'text-[var(--warning)]' };
    }
    return { sym: '✓', cls: 'text-[var(--success)]' };
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">近 28 日生理狀態月曆（色盲友善雙重編碼）</h2>
              <p className="text-xs text-[var(--muted)]">點選日期查看完整快照與行為標籤</p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-[var(--success)] font-mono">✓ 穩態/正適應</span>
              <span className="text-[var(--warning)] font-mono">▲ 交感負荷</span>
              <span className="text-[var(--muted)] font-mono">○ 未戴錶</span>
            </div>
          </div>
          <div className="grid grid-cols-7 gap-1.5">
            {recent28.map((r) => {
              const h = bundle.hrvSeries.find((x) => x.date === r.date);
              const meta = symbolFor(h?.quadrant ?? 'missing_data');
              const active = r.date === selectedDate;
              return (
                <button
                  key={r.date}
                  type="button"
                  onClick={() => setSelectedDate(r.date)}
                  className={`p-2 rounded-lg border text-xs flex flex-col items-center gap-0.5 cursor-pointer min-h-[48px] ${
                    active ? 'bg-[var(--secondary)] border-[var(--primary)] font-bold' : 'bg-[var(--bg)] border-[var(--border)]'
                  }`}
                >
                  <span className="tabular-nums">{r.date.slice(8)}</span>
                  <span className={`font-mono font-bold ${meta.cls}`}>{meta.sym}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3 text-xs">
          <h3 className="text-sm font-semibold">{selectedDate} 歷史快照</h3>
          {selectedRec && selectedHrv ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">夜間 HRV / RHR</div>
                <div className="text-sm font-bold tabular-nums mt-0.5">
                  {selectedRec.garmin.hrvNightMs ? `${selectedRec.garmin.hrvNightMs} ms / ${selectedRec.garmin.restingHr} bpm` : '未戴錶'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">睡眠 / Hooper</div>
                <div className="text-sm font-bold tabular-nums mt-0.5">
                  {selectedRec.garmin.sleep.totalMinutes
                    ? `${Math.floor(selectedRec.garmin.sleep.totalMinutes / 60)}h ${selectedRec.garmin.sleep.totalMinutes % 60}m`
                    : '—'}{' '}
                  · {selectedRec.hooper?.total ?? '—'}/28
                </div>
              </div>
              <div className="col-span-2 p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[var(--muted)]">活動與昨夜行為標籤</div>
                <div className="mt-0.5 font-medium">
                  {selectedRec.garmin.workouts.map((w) => `${w.name}(${w.durationMinutes}m)`).join('、') || '休息日'}
                  {selectedRec.behaviors.length > 0 && ` · ${selectedRec.behaviors.map((b) => `#${b.tag}`).join(' ')}`}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-[var(--muted)]">請點選左側日期</p>
          )}
        </div>
      </div>

      {/* Physiology Calibration & Backfill */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold">個人生理校準（%LTHR 區間與體態目標）</h3>
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="text-[var(--muted)]">HRmax</span>
              <input
                type="number"
                value={hrMax}
                onChange={(e) => setHrMax(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted)]">LTHR</span>
              <input
                type="number"
                value={lthr}
                onChange={(e) => setLthr(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted)]">睡眠目標(h)</span>
              <input
                type="number"
                step="0.5"
                value={sleepHours}
                onChange={(e) => setSleepHours(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] tabular-nums"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[var(--muted)]">體態階段</span>
            <select
              value={bodyPhase}
              onChange={(e) => setBodyPhase(e.target.value as PhysiologyProfile['bodyGoalPhase'])}
              className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
            >
              <option value="cut">減脂期 (Cut)</option>
              <option value="maintain">維持期 (Maintain)</option>
              <option value="bulk">增肌期 (Bulk)</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              onUpdateProfile({
                hrMax,
                lthr,
                sleepTargetMinutes: Math.round(sleepHours * 60),
                bodyGoalPhase: bodyPhase,
              });
              setSavedNotice(true);
              setTimeout(() => setSavedNotice(false), 1500);
            }}
            className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
          >
            {savedNotice ? '已更新校準參數 ✓' : '儲存生理校準'}
          </button>
        </div>

        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold">Garmin Personal API &amp; 安全邊界</h3>
          <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] flex justify-between">
            <span className="text-[var(--muted)]">Garmin Key 到期日</span>
            <span className="font-mono">{bundle.profile.garminKeyExpiresAt ?? '尚未設定'}</span>
          </div>
          <ul className="space-y-1.5 text-[var(--muted)]">
            <li>✓ Garmin 原始生理數據嚴格唯讀鎖定</li>
            <li>✓ 零刪除工具（Zero Delete Tools），寫入皆含 Audit Trail 與 Undo</li>
            <li>✓ 歷史補抓自動遵守 Garmin 28d/31d 分段上限</li>
          </ul>
          <button
            type="button"
            onClick={onTriggerBackfill}
            className="px-3.5 py-2 rounded-lg bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium cursor-pointer"
          >
            執行 90 天歷史分段補抓 (Backfill)
          </button>
        </div>
      </div>
    </div>
  );
}
