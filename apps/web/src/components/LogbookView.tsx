import { useState } from 'react';
import type { HealthEvent, PhysiologyProfile } from '@venu4/shared';
import {
  clearServerConfig,
  getServerConfig,
  runGarminDiagnose,
  saveServerConfig,
  testServerConnection,
  type DashboardBundle,
  type GarminDiagnoseReport,
  type ServerHealthStatus,
} from '../api';

interface Props {
  bundle: DashboardBundle;
  onUpdateProfile: (patch: Partial<PhysiologyProfile>) => void;
  onTriggerBackfill: () => void;
  onServerReconnected: () => void;
  onLogHealthEvent: (event: Omit<HealthEvent, 'id' | 'updatedAt' | 'writtenBy'>) => void;
  onRetroSaveCheckin: (params: {
    morningDate: string;
    hooper: { sleep: number; stress: number; fatigue: number; doms: number };
    behaviorDate: string;
    tags: string[];
  }) => void;
  onMarkUnworn: (date: string) => void;
}

function prevIsoDate(iso: string): string {
  const dt = new Date(iso + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

export function LogbookView({
  bundle,
  onUpdateProfile,
  onTriggerBackfill,
  onServerReconnected,
  onLogHealthEvent,
  onRetroSaveCheckin,
  onMarkUnworn,
}: Props) {
  const latestDate = bundle.records[bundle.records.length - 1]?.date ?? '2026-12-12';
  const [viewYear, setViewYear] = useState(Number(latestDate.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState(Number(latestDate.slice(5, 7))); // 1..12
  const [selectedDate, setSelectedDate] = useState(latestDate);

  // Retroactive Hooper/Tag Editor Modal
  const [retroOpen, setRetroOpen] = useState(false);
  const [retroHooper, setRetroHooper] = useState({ sleep: 3, stress: 3, fatigue: 3, doms: 3 });
  const [retroTags, setRetroTags] = useState<string[]>([]);

  // In-App Server Connection Setup (for Android APK / PWA!)
  const initCfg = getServerConfig();
  const [serverUrl, setServerUrl] = useState(initCfg.baseUrl);
  const [serverToken, setServerToken] = useState(initCfg.accessToken);
  const [connStatus, setConnStatus] = useState<ServerHealthStatus | null>(null);
  const [testingConn, setTestingConn] = useState(false);
  const [diagReport, setDiagReport] = useState<GarminDiagnoseReport | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);

  // Health Event Marker Form
  const [heType, setHeType] = useState<HealthEvent['eventType']>('illness');
  const [heStart, setHeStart] = useState(latestDate);
  const [heEnd, setHeEnd] = useState(latestDate);
  const [heExclude, setHeExclude] = useState(true);
  const [heNote, setHeNote] = useState('');
  const [heSaved, setHeSaved] = useState(false);

  // Calibration Form
  const [hrMax, setHrMax] = useState(bundle.profile.hrMax);
  const [lthr, setLthr] = useState(bundle.profile.lthr);
  const [sleepHours, setSleepHours] = useState(bundle.profile.sleepTargetMinutes / 60);
  const [bodyPhase, setBodyPhase] = useState(bundle.profile.bodyGoalPhase);
  const [keyExpiry, setKeyExpiry] = useState(bundle.profile.garminKeyExpiresAt ?? '');
  const [savedNotice, setSavedNotice] = useState(false);

  // Build real month calendar grid (Sunday..Saturday aligned)
  const firstDayDow = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const recByDate = new Map(bundle.records.map((r) => [r.date, r]));
  const hrvByDate = new Map(bundle.hrvSeries.map((h) => [h.date, h]));

  const shiftMonth = (delta: number) => {
    const dt = new Date(Date.UTC(viewYear, viewMonth - 1 + delta, 1));
    setViewYear(dt.getUTCFullYear());
    setViewMonth(dt.getUTCMonth() + 1);
  };

  const jumpToLatest = () => {
    setViewYear(Number(latestDate.slice(0, 4)));
    setViewMonth(Number(latestDate.slice(5, 7)));
    setSelectedDate(latestDate);
  };

  const selectedRec = recByDate.get(selectedDate);
  const selectedHrv = hrvByDate.get(selectedDate);

  const openRetroEditor = () => {
    if (!selectedRec) return;
    setRetroHooper({
      sleep: selectedRec.hooper?.sleep ?? 3,
      stress: selectedRec.hooper?.stress ?? 3,
      fatigue: selectedRec.hooper?.fatigue ?? 3,
      doms: selectedRec.hooper?.doms ?? 3,
    });
    setRetroTags(selectedRec.behaviors.map((b) => b.tag));
    setRetroOpen(true);
  };

  const symbolFor = (date: string) => {
    const rec = recByDate.get(date);
    const h = hrvByDate.get(date);
    if (!rec) return null;
    if (!rec.garmin.dataQuality.validNight || h?.quadrant === 'missing_data') {
      return { sym: '○', cls: 'text-[var(--muted)]' };
    }
    if (rec.garmin.dataQuality.baselineExcluded) {
      return { sym: '✕', cls: 'text-[var(--muted)]' };
    }
    if (h?.quadrant === 'q3a_parasympathetic_nfor') {
      return { sym: '!', cls: 'text-[var(--error)]' };
    }
    if (h?.quadrant === 'q2_sympathetic_load') {
      return { sym: '▲', cls: 'text-[var(--warning)]' };
    }
    return { sym: '✓', cls: 'text-[var(--success)]' };
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    const res = await testServerConnection({ baseUrl: serverUrl, accessToken: serverToken });
    setConnStatus(res);
    setTestingConn(false);
  };

  const handleDiagnoseGarmin = async () => {
    setDiagnosing(true);
    const report = await runGarminDiagnose({ baseUrl: serverUrl, accessToken: serverToken });
    setDiagReport(report);
    setDiagnosing(false);
  };

  const handleSaveServer = () => {
    saveServerConfig({ baseUrl: serverUrl, accessToken: serverToken });
    onServerReconnected();
  };

  const handleResetServer = () => {
    clearServerConfig();
    setServerUrl('');
    setServerToken('');
    setConnStatus(null);
    setDiagReport(null);
    onServerReconnected();
  };

  return (
    <div className="space-y-4">
      {/* Row 1: Month-Switching Calendar + Day Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] text-xs cursor-pointer"
                aria-label="上個月"
              >
                ◀
              </button>
              <h2 className="text-sm font-semibold tabular-nums">
                {viewYear} 年 {String(viewMonth).padStart(2, '0')} 月
              </h2>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] text-xs cursor-pointer"
                aria-label="下個月"
              >
                ▶
              </button>
              <button
                type="button"
                onClick={jumpToLatest}
                className="px-2.5 py-1 rounded-lg bg-[var(--secondary)] text-[var(--secondary-fg)] text-xs cursor-pointer"
              >
                回今日
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[var(--success)] font-mono">✓ 穩態</span>
              <span className="text-[var(--warning)] font-mono">▲ 交感</span>
              <span className="text-[var(--error)] font-mono">! 警戒</span>
              <span className="text-[var(--muted)] font-mono">○ 未戴</span>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1.5 text-center text-xs text-[var(--muted)]">
            <div>日</div><div>一</div><div>二</div><div>三</div><div>四</div><div>五</div><div>六</div>
          </div>
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: firstDayDow }, (_, idx) => (
              <div key={`pad-${idx}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, idx) => {
              const day = idx + 1;
              const iso = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const meta = symbolFor(iso);
              const active = iso === selectedDate;
              if (!meta) {
                return (
                  <div
                    key={iso}
                    className="p-2 rounded-lg text-center text-xs text-[var(--muted)] opacity-35 min-h-[46px] flex items-center justify-center tabular-nums"
                  >
                    {day}
                  </div>
                );
              }
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => setSelectedDate(iso)}
                  className={`p-1.5 rounded-lg border text-xs flex flex-col items-center justify-center gap-0.5 cursor-pointer min-h-[46px] ${
                    active ? 'bg-[var(--secondary)] border-[var(--primary)] font-bold' : 'bg-[var(--bg)] border-[var(--border)]'
                  }`}
                >
                  <span className="tabular-nums">{day}</span>
                  <span className={`font-mono font-bold ${meta.cls}`}>{meta.sym}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3 text-xs flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold tabular-nums">{selectedDate} 完整快照</h3>
              {selectedRec?.garmin.dataQuality.baselineExcluded && (
                <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)]">已排除基線</span>
              )}
            </div>
            {selectedRec && selectedHrv ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">夜間 HRV / RHR</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">
                    {selectedRec.garmin.hrvNightMs && selectedRec.garmin.dataQuality.validNight
                      ? `${selectedRec.garmin.hrvNightMs} ms / ${selectedRec.garmin.restingHr} bpm`
                      : '未戴錶'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">睡眠 / Hooper</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">
                    {selectedRec.garmin.sleep.totalMinutes && selectedRec.garmin.dataQuality.validNight
                      ? `${Math.floor(selectedRec.garmin.sleep.totalMinutes / 60)}h ${selectedRec.garmin.sleep.totalMinutes % 60}m`
                      : '—'}{' '}
                    · {selectedRec.hooper?.total ?? '—'}/28
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">Body Battery 充電 / 真實 NEAT</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">
                    +{selectedRec.garmin.bodyBattery.charged ?? '—'} · {selectedRec.garmin.steps.neatSteps.toLocaleString()} 步
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[var(--muted)]">體重 / 腰圍</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">
                    {selectedRec.garmin.weightKg ?? '—'} kg · {selectedRec.bodyPulse?.waistCm ?? '—'} cm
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
              <p className="text-[var(--muted)]">此日期尚無同步紀錄</p>
            )}
          </div>

          {selectedRec && (
            <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={openRetroEditor}
                className="flex-1 py-2 px-3 rounded-lg bg-[var(--secondary)] text-[var(--secondary-fg)] font-medium cursor-pointer"
              >
                補記／編輯當日 Hooper 與標籤
              </button>
              {selectedRec.garmin.dataQuality.validNight && (
                <button
                  type="button"
                  onClick={() => onMarkUnworn(selectedDate)}
                  className="py-2 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] cursor-pointer"
                >
                  標記未戴錶
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: In-App Server Connection Setup (APK Ready!) + Health Event Marker */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold">伺服器連線設定（APK / PWA 內建）</h3>
            <p className="text-[var(--muted)] mt-0.5">
              直接在此輸入你部署好的 Cloudflare Worker 網址與 Access Token（存於本機），免重新編譯 APK 即可連上真實 Garmin 與 Google Drive。
            </p>
          </div>
          <label className="block space-y-1">
            <span className="text-[var(--muted)]">Cloudflare Worker URL</span>
            <input
              type="url"
              placeholder="https://venu4-health-lab-worker.<you>.workers.dev"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] font-mono"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--muted)]">API Access Token（Bearer）</span>
            <input
              type="password"
              placeholder="與 wrangler secret API_ACCESS_TOKEN 相同"
              value={serverToken}
              onChange={(e) => setServerToken(e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] font-mono"
            />
          </label>
          {connStatus && (
            <div
              className={`p-2.5 rounded-lg border ${
                connStatus.ok ? 'border-[var(--success)] text-[var(--success)]' : 'border-[var(--error)] text-[var(--error)]'
              } bg-[var(--bg)] space-y-1`}
            >
              <div>
                {connStatus.ok
                  ? `✓ 連線成功 · Garmin: ${connStatus.garminConfigured ? '已設定' : '未設定'} · Drive: ${connStatus.driveConfigured ? '已設定' : '未設定'}`
                  : `✕ 連線失敗：${connStatus.error}`}
              </div>
              {connStatus.ok && (
                <div className="text-[var(--muted)]">
                  KV 快取：{connStatus.kvConfigured ? '已綁定持久儲存' : '記憶體暫存'} · OAuth 2.0 DCR：
                  {connStatus.oauthEnabled ? '已啟用' : '開發模式'}
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={testingConn}
              onClick={handleTestConnection}
              className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-medium cursor-pointer"
            >
              {testingConn ? '測試中...' : '測試連線'}
            </button>
            <button
              type="button"
              disabled={diagnosing}
              onClick={handleDiagnoseGarmin}
              className="px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] font-medium cursor-pointer"
            >
              {diagnosing ? '診斷中...' : '診斷 Garmin API'}
            </button>
            <button
              type="button"
              onClick={handleSaveServer}
              className="px-3.5 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
            >
              儲存並重新同步
            </button>
            <button
              type="button"
              onClick={handleResetServer}
              className="px-3 py-2 rounded-lg text-[var(--muted)] cursor-pointer"
            >
              重設示範模式
            </button>
          </div>
          {diagReport && (
            <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <strong>Garmin Personal API 實機診斷（{diagReport.checkedDate}）</strong>
                <span className={diagReport.tokenExchanged ? 'text-[var(--success)]' : 'text-[var(--error)]'}>
                  {diagReport.tokenExchanged
                    ? `Token ✓ (${diagReport.tokenSource})`
                    : `Token ✕ ${diagReport.tokenError ?? ''}`}
                </span>
              </div>
              {diagReport.endpoints.length > 0 && (
                <div className="space-y-1">
                  {diagReport.endpoints.map((ep) => (
                    <div
                      key={ep.name}
                      className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border)] pt-1"
                    >
                      <span className="font-medium">
                        <span className={ep.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}>
                          {ep.ok ? '✓' : '✕'}
                        </span>{' '}
                        {ep.name}
                      </span>
                      <span className="text-[var(--muted)] font-mono">
                        {ep.ok
                          ? `HTTP ${ep.status} · ${ep.hasData ? ep.sampleKeys.slice(0, 3).join(', ') || '有資料' : '空資料'}`
                          : ep.error || `HTTP ${ep.status}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Health Event Marker (Baseline Protection) */}
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold">標記健康事件（保護 60 天 SWC 基線）</h3>
            <p className="text-[var(--muted)] mt-0.5">
              生病、受傷或跨時區出差期間請標記排除，避免異常低 HRV 拉垮個人 60 天基準帶。
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="text-[var(--muted)]">事件類型</span>
              <select
                value={heType}
                onChange={(e) => setHeType(e.target.value as HealthEvent['eventType'])}
                className="w-full px-2 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              >
                <option value="illness">生病 / 發燒</option>
                <option value="injury">受傷</option>
                <option value="travel_jetlag">旅行 / 時差</option>
                <option value="vaccine">疫苗</option>
                <option value="medication">特殊用藥</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted)]">開始日</span>
              <input
                type="date"
                value={heStart}
                onChange={(e) => setHeStart(e.target.value)}
                className="w-full px-2 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--muted)]">結束日</span>
              <input
                type="date"
                value={heEnd}
                onChange={(e) => setHeEnd(e.target.value)}
                className="w-full px-2 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              />
            </label>
          </div>
          <input
            type="text"
            placeholder="備註（例如：輕微喉嚨痛、飛東京時差）"
            value={heNote}
            onChange={(e) => setHeNote(e.target.value)}
            className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer text-[var(--muted)]">
              <input type="checkbox" checked={heExclude} onChange={(e) => setHeExclude(e.target.checked)} />
              <span>排除於 60d SWC 基線計算</span>
            </label>
            <button
              type="button"
              onClick={() => {
                onLogHealthEvent({
                  eventType: heType,
                  startDate: heStart,
                  endDate: heEnd,
                  baselineExcluded: heExclude,
                  note: heNote.trim() || undefined,
                });
                setHeNote('');
                setHeSaved(true);
                setTimeout(() => setHeSaved(false), 1600);
              }}
              className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
            >
              {heSaved ? '已記錄事件 ✓' : '記錄事件並保護基線'}
            </button>
          </div>
          {bundle.healthEvents.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-[var(--border)]">
              {bundle.healthEvents.slice(0, 3).map((e) => (
                <div key={e.id} className="text-[var(--muted)]">
                  • <strong>{e.eventType}</strong>（{e.startDate} ~ {e.endDate}）{e.note ? `— ${e.note}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Row 3: Physiology Calibration & Backfill */}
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
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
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
            <label className="space-y-1">
              <span className="text-[var(--muted)]">Garmin Key 到期日</span>
              <input
                type="date"
                value={keyExpiry}
                onChange={(e) => setKeyExpiry(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              />
            </label>
          </div>
          <button
            type="button"
            onClick={() => {
              onUpdateProfile({
                hrMax,
                lthr,
                sleepTargetMinutes: Math.round(sleepHours * 60),
                bodyGoalPhase: bodyPhase,
                garminKeyExpiresAt: keyExpiry || undefined,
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
          <h3 className="text-sm font-semibold">Garmin 分段補抓 &amp; 安全鎖定</h3>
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

      {/* Retroactive Hooper & T-1 Tags Modal */}
      {retroOpen && (
        <div
          onClick={() => setRetroOpen(false)}
          className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl p-5 space-y-3 text-xs max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">補記 {selectedDate} Hooper 與昨夜標籤</h3>
              <button
                type="button"
                onClick={() => setRetroOpen(false)}
                className="px-2.5 py-1 rounded border border-[var(--border)] cursor-pointer"
              >
                關閉
              </button>
            </div>
            {(
              [
                ['sleep', '昨夜睡眠感受', '1 睡極飽 ↔ 7 睡極差'],
                ['stress', '心理壓力感受', '1 極放鬆 ↔ 7 極高壓'],
                ['fatigue', '身體整體疲勞', '1 充沛 ↔ 7 極疲憊'],
                ['doms', '肌肉痠痛 DOMS', '1 無痠痛 ↔ 7 劇痛'],
              ] as const
            ).map(([key, label, hint]) => (
              <div key={key} className="space-y-1">
                <div className="flex justify-between">
                  <strong>{label}</strong>
                  <span className="text-[var(--muted)]">{hint}</span>
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setRetroHooper((p) => ({ ...p, [key]: n }))}
                      className={`h-9 rounded-lg font-mono border cursor-pointer ${
                        retroHooper[key] === n
                          ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)] font-bold'
                          : 'bg-[var(--bg)] border-[var(--border)]'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="space-y-1.5 pt-2 border-t border-[var(--border)]">
              <div className="font-semibold">昨夜行為回溯（歸屬 {prevIsoDate(selectedDate)}）</div>
              <div className="flex flex-wrap gap-1.5">
                {bundle.profile.customTags.map((tag) => {
                  const on = retroTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() =>
                        setRetroTags((prev) =>
                          prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-full border cursor-pointer ${
                        on
                          ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]'
                          : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border)]'
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  onRetroSaveCheckin({
                    morningDate: selectedDate,
                    hooper: retroHooper,
                    behaviorDate: prevIsoDate(selectedDate),
                    tags: retroTags,
                  });
                  setRetroOpen(false);
                }}
                className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
              >
                儲存補記並重算趨勢
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
