import { useEffect, useState } from 'react';
import { formatPaceMinSec, type WorkoutSummary } from '@venu4/shared';
import type { DashboardBundle } from '../api';

const STRENGTH_MUSCLE_GROUPS = ['下肢', '胸/推', '背/拉', '肩/手臂', '核心'] as const;

interface Props {
  open: boolean;
  initialStep?: 'hooper' | 'srpe';
  bundle: DashboardBundle;
  prevDate: string;
  hooper: { sleep: number; stress: number; fatigue: number; doms: number };
  setHooper: React.Dispatch<
    React.SetStateAction<{ sleep: number; stress: number; fatigue: number; doms: number }>
  >;
  selectedTags: string[];
  setSelectedTags: React.Dispatch<React.SetStateAction<string[]>>;
  recentWorkouts: WorkoutSummary[];
  loggedWorkoutIds: Set<string>;
  activeWorkout: WorkoutSummary | null;
  onSelectWorkout: (w: WorkoutSummary) => void;
  srpe: number;
  setSrpe: (n: number) => void;
  muscleGroups: string[];
  setMuscleGroups: React.Dispatch<React.SetStateAction<string[]>>;
  rir: number;
  setRir: (n: number) => void;
  totalSetsInput: string;
  setTotalSetsInput: (v: string) => void;
  hasPain: boolean;
  setHasPain: (v: boolean) => void;
  painLocation: string;
  setPainLocation: (v: string) => void;
  painSeverity: number;
  setPainSeverity: (n: number) => void;
  workoutSavedMsg: boolean;
  onSaveHooper: () => Promise<void>;
  onSaveWorkoutSrpe: () => Promise<void>;
  onClose: () => void;
}

export function DailyQuestSheet(props: Props) {
  const {
    open,
    initialStep = 'hooper',
    bundle,
    prevDate,
    hooper,
    setHooper,
    selectedTags,
    setSelectedTags,
    recentWorkouts,
    loggedWorkoutIds,
    activeWorkout,
    onSelectWorkout,
    srpe,
    setSrpe,
    muscleGroups,
    setMuscleGroups,
    rir,
    setRir,
    totalSetsInput,
    setTotalSetsInput,
    hasPain,
    setHasPain,
    painLocation,
    setPainLocation,
    painSeverity,
    setPainSeverity,
    workoutSavedMsg,
    onSaveHooper,
    onSaveWorkoutSrpe,
    onClose,
  } = props;

  const [step, setStep] = useState<'hooper' | 'srpe'>(initialStep);
  const [savingHooper, setSavingHooper] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(initialStep);
    }
  }, [open, initialStep]);

  if (!open) return null;

  const pendingCount = bundle.sportBreakdown?.pendingSrpeWorkouts.length ?? 0;

  const handleHooperSubmit = async () => {
    setSavingHooper(true);
    try {
      await onSaveHooper();
      if (recentWorkouts.length > 0 && pendingCount > 0) {
        setStep('srpe');
      } else {
        onClose();
      }
    } finally {
      setSavingHooper(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto bg-[var(--card)] border-t-[3px] sm:border-[2.5px] sm:border-b-[6px] border-[var(--ink)] rounded-t-3xl sm:rounded-3xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xl">{step === 'hooper' ? '⚡' : '🏸'}</span>
            <h2 className="text-lg font-black tracking-tight">每日 30 秒任務</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-3d btn-3d-ghost px-3 py-1 text-xs"
            aria-label="關閉"
          >
            ✕
          </button>
        </div>

        {/* 2-Step Segmented Switch */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setStep('hooper')}
            className={`btn-3d py-2.5 text-sm ${
              step === 'hooper' ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            1. 晨間體感
          </button>
          <button
            type="button"
            onClick={() => setStep('srpe')}
            className={`btn-3d py-2.5 text-sm ${
              step === 'srpe' ? 'btn-3d-orange' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            2. 運動 sRPE {pendingCount > 0 ? `(${pendingCount})` : ''}
          </button>
        </div>

        {step === 'hooper' ? (
          <div className="space-y-4">
            {/* Hooper 4 metrics — clean, big tactile buttons */}
            <div className="space-y-3">
              {(
                [
                  ['sleep', '😴 睡眠', '極佳', '極差'],
                  ['stress', '🧠 壓力', '放鬆', '緊繃'],
                  ['fatigue', '🔋 疲勞', '充沛', '透支'],
                  ['doms', '🦵 痠痛', '無感', '劇痛'],
                ] as const
              ).map(([key, label, lo, hi]) => (
                <div key={key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-extrabold">
                    <span>{label}</span>
                    <span className="text-[var(--muted)] font-bold">
                      1 {lo} · 7 {hi}
                    </span>
                  </div>
                  <div className="grid grid-cols-7 gap-1.5">
                    {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setHooper((prev) => ({ ...prev, [key]: n }))}
                        className={`btn-3d h-10 text-sm tabular-nums ${
                          hooper[key] === n ? 'btn-3d-primary' : 'btn-3d-ghost'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Last-night behavior tags */}
            <div className="space-y-2 pt-1">
              <div className="text-xs font-extrabold text-[var(--muted)]">
                昨夜標籤（{prevDate.slice(5)}）
              </div>
              <div className="flex flex-wrap gap-2">
                {bundle.profile.customTags.map((tag) => {
                  const active = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() =>
                        setSelectedTags((prev) =>
                          prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                        )
                      }
                      className={`btn-3d px-3 py-1.5 text-xs ${
                        active ? 'btn-3d-green' : 'btn-3d-ghost text-[var(--muted)]'
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              disabled={savingHooper}
              onClick={handleHooperSubmit}
              className="btn-3d btn-3d-green w-full py-3 text-sm"
            >
              {savingHooper
                ? '儲存中...'
                : pendingCount > 0
                  ? '完成體感 → 下一步補填 sRPE'
                  : '完成今日打卡 ✓'}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {recentWorkouts.length > 0 && activeWorkout ? (
              <>
                {/* Workout selector pills */}
                <div className="flex flex-wrap gap-2">
                  {recentWorkouts.map((w) => {
                    const done = loggedWorkoutIds.has(w.id);
                    const icon =
                      w.type === 'running'
                        ? '🏃'
                        : w.type === 'badminton'
                          ? '🏸'
                          : w.type === 'strength'
                            ? '🏋️'
                            : '⚡';
                    const isActive = activeWorkout.id === w.id;
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => onSelectWorkout(w)}
                        className={`btn-3d px-3 py-1.5 text-xs ${
                          isActive ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                        }`}
                      >
                        <span>{icon}</span>
                        <span>
                          {w.date.slice(5)} {w.name}
                        </span>
                        <span className={done ? 'opacity-90' : 'text-amber-300 font-black'}>
                          {done ? '✓' : '●'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Compact telemetry strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-bold">
                  <span className="text-[var(--muted)]">
                    {activeWorkout.durationMinutes} 分鐘
                    {activeWorkout.distanceMeters
                      ? ` · ${(activeWorkout.distanceMeters / 1000).toFixed(1)} km`
                      : ''}
                    {activeWorkout.avgPaceSecPerKm
                      ? ` · ${formatPaceMinSec(activeWorkout.avgPaceSecPerKm)}`
                      : ''}
                    {activeWorkout.avgHr ? ` · ${activeWorkout.avgHr} bpm` : ''}
                  </span>
                  <span className="text-[var(--primary)] font-black tabular-nums">
                    {srpe * activeWorkout.durationMinutes} AU
                  </span>
                </div>

                {/* sRPE 0..10 */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-extrabold">
                    <span>體感強度 sRPE</span>
                    <span className="text-[var(--muted)]">0 休息 · 10 極限</span>
                  </div>
                  <div className="grid grid-cols-6 sm:grid-cols-11 gap-1.5">
                    {Array.from({ length: 11 }, (_, n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSrpe(n)}
                        className={`btn-3d h-10 text-sm tabular-nums ${
                          srpe === n ? 'btn-3d-orange' : 'btn-3d-ghost'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Strength-specific metadata */}
                {activeWorkout.type === 'strength' && (
                  <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-3">
                    <div className="space-y-1.5">
                      <div className="text-xs font-extrabold">重訓肌群</div>
                      <div className="flex flex-wrap gap-1.5">
                        {STRENGTH_MUSCLE_GROUPS.map((mg) => {
                          const picked = muscleGroups.includes(mg);
                          return (
                            <button
                              key={mg}
                              type="button"
                              onClick={() =>
                                setMuscleGroups((prev) =>
                                  prev.includes(mg) ? prev.filter((x) => x !== mg) : [...prev, mg]
                                )
                              }
                              className={`btn-3d px-3 py-1 text-xs ${
                                picked ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                              }`}
                            >
                              {mg}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <div className="text-xs font-extrabold text-[var(--muted)]">保留次數 RIR</div>
                        <div className="grid grid-cols-6 gap-1">
                          {[0, 1, 2, 3, 4, 5].map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setRir(v)}
                              className={`btn-3d h-9 text-xs tabular-nums ${
                                rir === v ? 'btn-3d-primary' : 'btn-3d-ghost'
                              }`}
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                      </div>
                      <label className="space-y-1 block">
                        <span className="text-xs font-extrabold text-[var(--muted)] block">
                          有效組數 (Sets)
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          placeholder="例如 18"
                          value={totalSetsInput}
                          onChange={(e) => setTotalSetsInput(e.target.value)}
                          className="w-full h-9 px-3 rounded-xl bg-[var(--card)] border-2 border-[var(--border)] font-extrabold text-sm tabular-nums"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {/* Optional joint pain toggle */}
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs font-bold text-[var(--muted)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasPain}
                      onChange={(e) => setHasPain(e.target.checked)}
                      className="w-4 h-4 accent-[var(--error)]"
                    />
                    <span>記錄關節／局部刺痛</span>
                  </label>
                  {hasPain && (
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <input
                        type="text"
                        placeholder="部位（左膝、右肩...）"
                        value={painLocation}
                        onChange={(e) => setPainLocation(e.target.value)}
                        className="px-3 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
                      />
                      <label className="flex items-center gap-2 px-2 font-bold">
                        <span className="tabular-nums">{painSeverity}/10</span>
                        <input
                          type="range"
                          min={1}
                          max={10}
                          value={painSeverity}
                          onChange={(e) => setPainSeverity(Number(e.target.value))}
                          className="flex-1"
                        />
                      </label>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={onSaveWorkoutSrpe}
                  className="btn-3d btn-3d-orange w-full py-3 text-sm"
                >
                  {workoutSavedMsg ? '已儲存運動負荷 ✓' : '儲存此運動 sRPE'}
                </button>
              </>
            ) : (
              <div className="text-center py-8 space-y-2">
                <div className="text-3xl">🛌</div>
                <div className="text-sm font-extrabold">近 3 天尚無運動紀錄</div>
                <div className="text-xs text-[var(--muted)]">好好休息也是訓練的一部分！</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
