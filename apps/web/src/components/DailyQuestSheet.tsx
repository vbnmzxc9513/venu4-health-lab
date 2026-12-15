import { useEffect, useState } from 'react';
import { estimateAutoWorkoutSrpe, formatPaceMinSec, type WorkoutSummary } from '@venu4/shared';
import type { DashboardBundle } from '../api';

const STRENGTH_MUSCLE_GROUPS = ['下肢', '胸/推', '背/拉', '肩/手臂', '核心'] as const;

const MOOD_PRESETS = [
  {
    id: 'great',
    emoji: '😄',
    title: '精神超好',
    subtitle: '睡飽有勁',
    btnClass: 'btn-3d-green',
    values: { sleep: 2, stress: 2, fatigue: 2, doms: 2 },
  },
  {
    id: 'normal',
    emoji: '😐',
    title: '狀態普通',
    subtitle: '平常水準',
    btnClass: 'btn-3d-primary',
    values: { sleep: 3, stress: 3, fatigue: 3, doms: 3 },
  },
  {
    id: 'tired',
    emoji: '😮‍💨',
    title: '有點疲憊',
    subtitle: '想多休息',
    btnClass: 'btn-3d-orange',
    values: { sleep: 5, stress: 5, fatigue: 5, doms: 4 },
  },
] as const;

const QUICK_SRPE_LEVELS = [
  { value: 4, emoji: '😌', label: '輕鬆', desc: '聊天無壓力' },
  { value: 6, emoji: '💪', label: '剛好', desc: '有喘有流汗' },
  { value: 8, emoji: '🥵', label: '超累', desc: '接近極限' },
] as const;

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
  onSaveHooper: (override?: { sleep: number; stress: number; fatigue: number; doms: number }) => Promise<void>;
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
  const [showDetailedHooper, setShowDetailedHooper] = useState(false);
  const [showAdvancedWorkout, setShowAdvancedWorkout] = useState(false);

  const validRecentWorkouts = recentWorkouts.filter((w) => w.durationMinutes >= 3);

  useEffect(() => {
    if (open) {
      setStep(initialStep);
      setShowDetailedHooper(false);
      setShowAdvancedWorkout(false);
    }
  }, [open, initialStep]);

  if (!open) return null;

  const handleOneTapMood = async (values: {
    sleep: number;
    stress: number;
    fatigue: number;
    doms: number;
  }) => {
    setHooper(values);
    setSavingHooper(true);
    try {
      await onSaveHooper(values);
      onClose();
    } finally {
      setSavingHooper(false);
    }
  };

  const handleDetailedHooperSubmit = async () => {
    setSavingHooper(true);
    try {
      await onSaveHooper(hooper);
      onClose();
    } finally {
      setSavingHooper(false);
    }
  };

  const autoSrpeForActive = activeWorkout ? estimateAutoWorkoutSrpe(activeWorkout) : 6;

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
            <span className="text-xl">{step === 'hooper' ? '⚡' : '🏃'}</span>
            <h2 className="text-lg font-black tracking-tight">
              {step === 'hooper' ? '3 秒今日打卡' : '微調運動體感'}
            </h2>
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

        {step === 'hooper' ? (
          <div className="space-y-4">
            <div className="text-xs font-bold text-[var(--muted)]">
              今天身體感覺怎麼樣？點一張就立刻存好，不用填複雜表單！
            </div>

            {/* 3 Giant 1-Tap Mood Cards */}
            <div className="grid grid-cols-3 gap-2.5">
              {MOOD_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={savingHooper}
                  onClick={() => handleOneTapMood({ ...preset.values })}
                  className={`btn-3d ${preset.btnClass} flex-col py-4 px-2 gap-1 text-center`}
                >
                  <span className="text-3xl leading-none">{preset.emoji}</span>
                  <span className="text-sm font-black mt-1">{preset.title}</span>
                  <span className="text-[10px] font-bold opacity-90">{preset.subtitle}</span>
                </button>
              ))}
            </div>

            {savingHooper && (
              <div className="text-center text-xs font-extrabold text-[var(--primary)]">
                儲存中...
              </div>
            )}

            {/* Collapsible: Optional Tags & Detailed 4-item Hooper */}
            <div className="border-t-2 border-[var(--bg)] pt-3 space-y-2.5">
              <button
                type="button"
                onClick={() => setShowDetailedHooper((v) => !v)}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-extrabold text-[var(--fg)] cursor-pointer"
              >
                <span>📝 選填：昨夜習慣標籤 / 4 項細部體感</span>
                <span className="text-[var(--muted)]">{showDetailedHooper ? '▴' : '▾'}</span>
              </button>

              {showDetailedHooper && (
                <div className="space-y-4 pt-1">
                  {/* Last-night behavior tags */}
                  <div className="space-y-2">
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

                  {/* Hooper 4 metrics */}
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
                              className={`btn-3d h-9 text-sm tabular-nums ${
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

                  <button
                    type="button"
                    disabled={savingHooper}
                    onClick={handleDetailedHooperSubmit}
                    className="btn-3d btn-3d-green w-full py-3 text-sm"
                  >
                    {savingHooper ? '儲存中...' : '儲存細部打卡 ✓'}
                  </button>
                </div>
              )}

              {/* Optional shortcut to adjust watch-estimated workouts */}
              {validRecentWorkouts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setStep('srpe')}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-extrabold text-[var(--muted)] cursor-pointer"
                >
                  <span>🤖 微調近期運動體感（手錶已自動算好負荷）</span>
                  <span>→</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs font-extrabold">
              <span>🤖 不必每天填！手錶已依心率自動估算負荷</span>
              <button
                type="button"
                onClick={() => setStep('hooper')}
                className="underline shrink-0 cursor-pointer"
              >
                回打卡
              </button>
            </div>

            {validRecentWorkouts.length > 0 && activeWorkout ? (
              <>
                {/* Workout selector pills */}
                <div className="flex flex-wrap gap-2">
                  {validRecentWorkouts.map((w) => {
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
                        {done && <span className="opacity-90">✓</span>}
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
                    {activeWorkout.avgHr ? ` · 均心率 ${activeWorkout.avgHr}` : ''}
                  </span>
                  <span className="text-[var(--primary)] font-black tabular-nums">
                    {srpe * activeWorkout.durationMinutes} AU
                  </span>
                </div>

                {/* 3 Instant Feeling Buttons */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-extrabold">
                    <span>這場運動練起來感覺？</span>
                    <span className="text-[var(--muted)]">手錶預設 {autoSrpeForActive} 分</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {QUICK_SRPE_LEVELS.map((lv) => (
                      <button
                        key={lv.value}
                        type="button"
                        onClick={() => setSrpe(lv.value)}
                        className={`btn-3d flex-col py-3 px-2 gap-0.5 ${
                          srpe === lv.value ? 'btn-3d-orange' : 'btn-3d-ghost'
                        }`}
                      >
                        <span className="text-xl leading-none">{lv.emoji}</span>
                        <span className="text-xs font-black mt-0.5">{lv.label}</span>
                        <span className="text-[10px] font-bold opacity-80">{lv.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Collapsible Advanced: 0-10 sRPE, Strength details & Joint pain */}
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedWorkout((v) => !v)}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs font-extrabold text-[var(--muted)] cursor-pointer"
                  >
                    <span>
                      ⚙️ 選填：細調 0–10 分
                      {activeWorkout.type === 'strength' ? ' / 重訓肌群與組數' : ''} / 關節疼痛
                    </span>
                    <span>{showAdvancedWorkout ? '▴' : '▾'}</span>
                  </button>

                  {showAdvancedWorkout && (
                    <div className="space-y-3 pt-1">
                      <div className="grid grid-cols-6 sm:grid-cols-11 gap-1.5">
                        {Array.from({ length: 11 }, (_, n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setSrpe(n)}
                            className={`btn-3d h-9 text-xs tabular-nums ${
                              srpe === n ? 'btn-3d-orange' : 'btn-3d-ghost'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>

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
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    await onSaveWorkoutSrpe();
                    onClose();
                  }}
                  className="btn-3d btn-3d-orange w-full py-3 text-sm"
                >
                  {workoutSavedMsg ? '已更新運動體感 ✓' : '儲存微調 ✓'}
                </button>
              </>
            ) : (
              <div className="text-center py-8 space-y-2">
                <div className="text-3xl">🛌</div>
                <div className="text-sm font-extrabold">近 7 天尚無有效運動紀錄</div>
                <div className="text-xs text-[var(--muted)]">好好休息也是訓練的一部分！</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
