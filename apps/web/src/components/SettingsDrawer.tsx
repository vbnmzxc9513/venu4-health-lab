import { useEffect, useState } from 'react';
import {
  getTodayInTimezone,
  isEffectiveBaselineExcluded,
  isEffectiveValidNight,
  type HealthEvent,
  type PhysiologyProfile,
} from '@venu4/shared';
import {
  clearServerConfig,
  enterDemoMode,
  enterLocalDeviceMode,
  exportLocalVaultJson,
  fetchIssuedOAuthTokens,
  flushDriveSyncQueue,
  getAppDataMode,
  getDefaultCloudBaseUrl,
  getServerConfig,
  importLocalVaultJson,
  ingestHealthConnectRecords,
  revokeIssuedOAuthToken,
  runChunkedBackfill,
  runGarminDiagnose,
  saveServerConfig,
  syncGarminActivities,
  testServerConnection,
  type DashboardBundle,
  type GarminDiagnoseReport,
  type IssuedOAuthTokenSummary,
  type ServerHealthStatus,
} from '../api';
import { startGoogleSignIn } from '../native/googleAuth';
import {
  checkNativeHealthConnectAvailability,
  configureNativeBackgroundSync,
  openNativeHealthConnectSettings,
  requestNativeBackgroundHealthPermission,
  requestNativeHealthConnectPermissions,
  syncFromNativeHealthConnect,
  type HealthConnectAvailabilityResult,
} from '../native/healthConnect';

export type SettingsTabId = 'connect' | 'calendar' | 'profile' | 'backup';

interface Props {
  open: boolean;
  initialTab?: SettingsTabId;
  onClose: () => void;
  bundle: DashboardBundle;
  onUpdateProfile: (patch: Partial<PhysiologyProfile>) => Promise<void>;
  onServerReconnected: () => void;
  onLogHealthEvent: (event: Omit<HealthEvent, 'id' | 'updatedAt' | 'writtenBy'>) => Promise<void>;
  onRetroSaveCheckin: (params: {
    morningDate: string;
    hooper: { sleep: number; stress: number; fatigue: number; doms: number };
    behaviorDate: string;
    tags: string[];
    expectedVersion?: number;
  }) => Promise<void>;
  onMarkUnworn: (date: string) => Promise<void>;
}

function prevIsoDate(iso: string): string {
  const dt = new Date(iso + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'connect', label: '資料連線' },
  { id: 'calendar', label: '月曆' },
  { id: 'profile', label: '參數' },
  { id: 'backup', label: '備份安全' },
];

export function SettingsDrawer(props: Props) {
  const {
    open,
    initialTab = 'connect',
    onClose,
    bundle,
    onUpdateProfile,
    onServerReconnected,
    onLogHealthEvent,
    onRetroSaveCheckin,
    onMarkUnworn,
  } = props;

  const [tab, setTab] = useState<SettingsTabId>(initialTab);

  // Server & Cloud Sync
  const initCfg = getServerConfig();
  const [serverUrl, setServerUrl] = useState(initCfg.baseUrl || getDefaultCloudBaseUrl());
  const [serverToken, setServerToken] = useState(initCfg.accessToken);
  const [signedInEmail, setSignedInEmail] = useState(initCfg.userEmail ?? '');
  const [manualTokenOpen, setManualTokenOpen] = useState(!getDefaultCloudBaseUrl() && !initCfg.userEmail);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [connStatus, setConnStatus] = useState<ServerHealthStatus | null>(null);
  const [testingConn, setTestingConn] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [diagReport, setDiagReport] = useState<GarminDiagnoseReport | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [backfillMsg, setBackfillMsg] = useState<string | null>(null);
  const [backfillRunning, setBackfillRunning] = useState(false);

  // Health Connect
  const [hcInfo, setHcInfo] = useState<HealthConnectAvailabilityResult>({
    isAndroidNative: false,
    available: false,
    availability: 'web_browser',
    grantedCount: 0,
    totalCount: 9,
    allGranted: false,
    backgroundSupported: false,
    backgroundGranted: false,
    backgroundSyncEnabled: false,
    statusMessage: '偵測中...',
  });
  const [hcBusy, setHcBusy] = useState(false);
  const [hcMsg, setHcMsg] = useState<string | null>(null);
  const [hcWeight, setHcWeight] = useState('');
  const [hcBodyFat, setHcBodyFat] = useState('');

  // Calendar & Events
  const latestDate =
    bundle.records[bundle.records.length - 1]?.date ??
    getTodayInTimezone(bundle.profile.timezone);
  const [viewYear, setViewYear] = useState(Number(latestDate.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState(Number(latestDate.slice(5, 7)));
  const [selectedDate, setSelectedDate] = useState(latestDate);
  const [retroOpen, setRetroOpen] = useState(false);
  const [retroHooper, setRetroHooper] = useState({ sleep: 3, stress: 3, fatigue: 3, doms: 3 });
  const [retroTags, setRetroTags] = useState<string[]>([]);
  const [eventOpen, setEventOpen] = useState(false);
  const [heType, setHeType] = useState<HealthEvent['eventType']>('illness');
  const [heStart, setHeStart] = useState(latestDate);
  const [heEnd, setHeEnd] = useState(latestDate);
  const [heNote, setHeNote] = useState('');
  const [heSaved, setHeSaved] = useState(false);

  // Profile
  const [hrMax, setHrMax] = useState(bundle.profile.hrMax);
  const [lthr, setLthr] = useState(bundle.profile.lthr);
  const [sleepHours, setSleepHours] = useState(bundle.profile.sleepTargetMinutes / 60);
  const [bodyPhase, setBodyPhase] = useState(bundle.profile.bodyGoalPhase);
  const [timezone, setTimezone] = useState(bundle.profile.timezone || 'Asia/Taipei');
  const [keyExpiry, setKeyExpiry] = useState(bundle.profile.garminKeyExpiresAt ?? '');
  const [profileSaved, setProfileSaved] = useState(false);

  // Backup & OAuth
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [oauthTokens, setOauthTokens] = useState<IssuedOAuthTokenSummary[] | null>(null);
  const [oauthErr, setOauthErr] = useState<string | null>(null);
  const [loadingTokens, setLoadingTokens] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      const cfg = getServerConfig();
      setServerUrl(cfg.baseUrl || getDefaultCloudBaseUrl());
      setServerToken(cfg.accessToken);
      setSignedInEmail(cfg.userEmail ?? '');
      checkNativeHealthConnectAvailability().then(setHcInfo);
    }
  }, [open, initialTab]);

  if (!open) return null;

  const mode = getAppDataMode();
  const modeLabel =
    mode === 'cloud'
      ? '☁️ 雲端同步（Garmin + Drive）'
      : mode === 'local_device'
        ? '📱 本機真實資料'
        : '👀 示範體驗模式';

  const handleConnectCloud = async () => {
    const cleanUrl = serverUrl.trim().replace(/\/$/, '');
    if (!cleanUrl) {
      setConnStatus({ ok: false, error: '請先填入伺服器網址' });
      return;
    }
    setTestingConn(true);
    const res = await testServerConnection({ baseUrl: cleanUrl, accessToken: serverToken });
    setConnStatus(res);
    setTestingConn(false);
    if (res.ok) {
      saveServerConfig({ baseUrl: cleanUrl, accessToken: serverToken });
      onServerReconnected();
    }
  };

  const handleSwitchLocal = () => {
    enterLocalDeviceMode();
    onServerReconnected();
  };

  const handleSwitchDemo = () => {
    enterDemoMode();
    onServerReconnected();
  };

  const handleNativeHcSync = async () => {
    setHcBusy(true);
    setHcMsg(null);
    try {
      const res = await syncFromNativeHealthConnect(30);
      setHcMsg(res.message);
      if (res.synced) onServerReconnected();
    } catch (err) {
      setHcMsg(err instanceof Error ? err.message : '同步失敗');
    } finally {
      setHcBusy(false);
    }
  };

  const handleManualWeightPush = async () => {
    const w = hcWeight.trim() ? Number(hcWeight) : undefined;
    const bf = hcBodyFat.trim() ? Number(hcBodyFat) : undefined;
    if (!w && !bf) {
      setHcMsg('請輸入體重或體脂');
      return;
    }
    setHcBusy(true);
    setHcMsg(null);
    try {
      const today = getTodayInTimezone(bundle.profile.timezone);
      const res = await ingestHealthConnectRecords([{ date: today, weightKg: w, bodyFatPct: bf }]);
      setHcMsg(
        res.mode === 'local_device'
          ? `已寫入 ${today} 體態至本機資料庫 ✓`
          : `已寫入 ${today} 體態並同步至雲端 ✓`
      );
      setHcWeight('');
      setHcBodyFat('');
      onServerReconnected();
    } catch (err) {
      setHcMsg(err instanceof Error ? err.message : '寫入失敗');
    } finally {
      setHcBusy(false);
    }
  };

  // Calendar data
  const firstDayDow = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const recByDate = new Map(bundle.records.map((r) => [r.date, r]));
  const hrvByDate = new Map(bundle.hrvSeries.map((h) => [h.date, h]));
  const selectedRec = recByDate.get(selectedDate);

  const shiftMonth = (delta: number) => {
    const dt = new Date(Date.UTC(viewYear, viewMonth - 1 + delta, 1));
    setViewYear(dt.getUTCFullYear());
    setViewMonth(dt.getUTCMonth() + 1);
  };

  const symbolFor = (date: string) => {
    const rec = recByDate.get(date);
    const h = hrvByDate.get(date);
    if (!rec) return null;
    if (!isEffectiveValidNight(rec) || h?.quadrant === 'missing_data') {
      return { sym: '○', cls: 'text-[var(--muted)]' };
    }
    if (isEffectiveBaselineExcluded(rec)) {
      return { sym: '✕', cls: 'text-[var(--muted)]' };
    }
    if (h?.quadrant === 'q3a_parasympathetic_nfor') return { sym: '!', cls: 'text-[var(--error)]' };
    if (h?.quadrant === 'q2_sympathetic_load') return { sym: '▲', cls: 'text-[var(--warning)]' };
    return { sym: '✓', cls: 'text-[var(--success)]' };
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[2px] flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl h-full overflow-y-auto bg-[var(--bg)] border-l-[3px] border-[var(--ink)] p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="sticky top-0 z-10 -mx-4 sm:-mx-5 px-4 sm:px-5 py-3 bg-[var(--bg)]/95 backdrop-blur border-b-2 border-[var(--border)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-black">⚙️ 設定與資料</h2>
            <button
              type="button"
              onClick={onClose}
              className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs"
            >
              完成 ✕
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {SETTINGS_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`btn-3d py-2 text-xs ${
                  tab === t.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* TAB 1: CONNECT & MODE */}
        {tab === 'connect' && (
          <div className="space-y-4 text-xs">
            {/* Current Mode Card */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-[var(--muted)]">目前模式</span>
                <span className="px-2.5 py-1 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] font-black">
                  {modeLabel}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleSwitchLocal}
                  className={`btn-3d py-2.5 text-xs ${
                    mode === 'local_device' ? 'btn-3d-green' : 'btn-3d-primary'
                  }`}
                >
                  {mode === 'local_device' ? '📱 使用本機中 ✓' : '📱 本機真實模式'}
                </button>
                <button
                  type="button"
                  onClick={handleSwitchDemo}
                  className={`btn-3d py-2.5 text-xs ${
                    mode === 'demo' ? 'btn-3d-orange' : 'btn-3d-ghost text-[var(--muted)]'
                  }`}
                >
                  {mode === 'demo' ? '👀 示範模式中' : '👀 檢視示範'}
                </button>
              </div>
              <p className="text-[11px] font-bold text-[var(--muted)]">
                本機模式免架伺服器，直接保存真實紀錄並支援 Android Health Connect；切換示範不會刪除你的本機資料。
              </p>
            </div>

            {/* Android Health Connect Card */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-black">📱 Android Health Connect</h3>
                <span className="text-[11px] font-extrabold text-[var(--muted)]">
                  {hcInfo.available ? `${hcInfo.grantedCount}/${hcInfo.totalCount} 權限` : '網頁端'}
                </span>
              </div>
              <p className="font-bold text-[var(--muted)]">{hcInfo.statusMessage}</p>

              <div className="flex flex-wrap gap-2">
                {hcInfo.isAndroidNative && hcInfo.available && !hcInfo.allGranted && (
                  <button
                    type="button"
                    disabled={hcBusy}
                    onClick={async () => {
                      setHcBusy(true);
                      try {
                        const perm = await requestNativeHealthConnectPermissions();
                        setHcMsg(`已授權 ${perm.grantedCount}/${perm.totalCount} 項權限`);
                        setHcInfo(await checkNativeHealthConnectAvailability());
                      } catch (err) {
                        setHcMsg(err instanceof Error ? err.message : '授權失敗');
                      } finally {
                        setHcBusy(false);
                      }
                    }}
                    className="btn-3d btn-3d-soft px-3.5 py-2 text-xs"
                  >
                    授權讀取權限
                  </button>
                )}
                <button
                  type="button"
                  disabled={hcBusy || !hcInfo.available}
                  onClick={handleNativeHcSync}
                  className="btn-3d btn-3d-primary px-4 py-2 text-xs"
                >
                  {hcBusy ? '同步中...' : '同步最近 30 天'}
                </button>
                {hcInfo.isAndroidNative && (
                  <button
                    type="button"
                    onClick={() => openNativeHealthConnectSettings().catch(() => {})}
                    className="btn-3d btn-3d-ghost px-3 py-2 text-xs"
                  >
                    系統設定
                  </button>
                )}
              </div>

              {/* Android WorkManager 2-hour Background Health Connect Sync */}
              {hcInfo.isAndroidNative && hcInfo.available && (
                <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-black text-xs">🌙 背景自動同步體脂計（每 2 小時）</div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        hcInfo.backgroundSyncEnabled && hcInfo.backgroundGranted
                          ? 'bg-[var(--success-soft)] text-[var(--success-lip)]'
                          : 'bg-[var(--card)] text-[var(--muted)]'
                      }`}
                    >
                      {hcInfo.backgroundSyncEnabled && hcInfo.backgroundGranted ? '自動排程中 ✓' : '未開啟'}
                    </span>
                  </div>
                  <p className="text-[11px] font-bold text-[var(--muted)] leading-relaxed">
                    開啟後即使沒打開 App，手機每 2 小時也會自動把 Health Connect 裡新量到的 Tanita 體脂／體重上傳雲端給 Gemini 讀取。
                  </p>
                  {hcInfo.lastBgSyncAt && (
                    <div className="text-[11px] font-bold text-[var(--primary)]">
                      上次背景執行：{hcInfo.lastBgSyncAt.slice(5, 16).replace('T', ' ')}
                      {hcInfo.lastBgSyncMessage ? ` · ${hcInfo.lastBgSyncMessage}` : ''}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!(hcInfo.backgroundSyncEnabled && hcInfo.backgroundGranted) ? (
                      <button
                        type="button"
                        disabled={hcBusy}
                        onClick={async () => {
                          setHcBusy(true);
                          setHcMsg(null);
                          try {
                            if (hcInfo.grantedCount === 0) {
                              const basePerm = await requestNativeHealthConnectPermissions();
                              if (!basePerm.granted) {
                                setHcMsg('請先允許基本的 Health Connect 讀取權限');
                                return;
                              }
                            }
                            if (!hcInfo.backgroundGranted) {
                              const bgPerm = await requestNativeBackgroundHealthPermission();
                              if (bgPerm.supported === false) {
                                setHcMsg('此裝置系統版本暫不支援 Health Connect 背景讀取（開 App 時仍會自動同步）');
                                return;
                              }
                              if (!bgPerm.backgroundGranted) {
                                setHcMsg('尚未允許「背景讀取健康資料」權限，可再試一次或到系統設定開啟');
                                return;
                              }
                            }
                            const res = await configureNativeBackgroundSync(true);
                            setHcMsg(res.message);
                            setHcInfo(await checkNativeHealthConnectAvailability());
                          } catch (err) {
                            setHcMsg(err instanceof Error ? err.message : '開啟背景同步失敗');
                          } finally {
                            setHcBusy(false);
                          }
                        }}
                        className="btn-3d btn-3d-green px-3.5 py-2 text-xs"
                      >
                        {hcBusy ? '設定中...' : '開啟背景自動同步'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={hcBusy}
                        onClick={async () => {
                          setHcBusy(true);
                          try {
                            const res = await configureNativeBackgroundSync(false);
                            setHcMsg(res.message);
                            setHcInfo(await checkNativeHealthConnectAvailability());
                          } finally {
                            setHcBusy(false);
                          }
                        }}
                        className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs text-[var(--muted)]"
                      >
                        關閉背景同步
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Quick weight / bodyfat entry */}
              <div className="pt-2 border-t-2 border-[var(--bg)] grid grid-cols-3 gap-2">
                <input
                  type="number"
                  step="0.1"
                  placeholder="體重 kg"
                  value={hcWeight}
                  onChange={(e) => setHcWeight(e.target.value)}
                  className="px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold tabular-nums"
                />
                <input
                  type="number"
                  step="0.1"
                  placeholder="體脂 %"
                  value={hcBodyFat}
                  onChange={(e) => setHcBodyFat(e.target.value)}
                  className="px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold tabular-nums"
                />
                <button
                  type="button"
                  disabled={hcBusy}
                  onClick={handleManualWeightPush}
                  className="btn-3d btn-3d-soft py-2 text-xs"
                >
                  快速寫入
                </button>
              </div>
              {hcMsg && <div className="font-extrabold text-[var(--primary)]">{hcMsg}</div>}
            </div>

            {/* Cloud Worker + Garmin + Google Drive Card */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-black">☁️ Google 帳號與雲端同步</h3>
                {bundle.storageMode === 'google_drive_do' && (
                  <span className="px-2 py-0.5 rounded-full bg-[var(--success-soft)] text-[var(--success-lip)] text-[10px] font-black">
                    Drive 備份中 ✓
                  </span>
                )}
              </div>
              <p className="text-[11px] font-bold text-[var(--muted)]">
                ⏱️ 雲端每 1 小時自動從 Garmin Connect 同步一次；打開或切回 App 間隔超過 15 分鐘也會自動靜默刷新。
              </p>

              {signedInEmail ? (
                <div className="p-3 rounded-2xl bg-[var(--success-soft)] border-2 border-[var(--success)] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-black text-[var(--success-lip)]">
                      ✓ 已綁定 Google 帳號
                    </div>
                    <div className="font-extrabold text-[var(--fg)] truncate">{signedInEmail}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      clearServerConfig();
                      setSignedInEmail('');
                      setServerToken('');
                      setConnStatus(null);
                      onServerReconnected();
                    }}
                    className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs shrink-0"
                  >
                    登出
                  </button>
                </div>
              ) : (
                <p className="text-[11px] font-bold text-[var(--muted)]">
                  點下方一鍵登入你的 Google 帳號，自動連上 Garmin 手錶伺服器並開通 Google Drive 每日備份，換手機免貼網址與 Token！
                </p>
              )}

              <button
                type="button"
                disabled={googleBusy}
                onClick={async () => {
                  setGoogleBusy(true);
                  setConnStatus(null);
                  try {
                    await startGoogleSignIn(serverUrl);
                  } catch (err) {
                    setConnStatus({
                      ok: false,
                      error: err instanceof Error ? err.message : '無法啟動 Google 登入',
                    });
                  } finally {
                    setGoogleBusy(false);
                  }
                }}
                className="btn-3d btn-3d-primary w-full py-3 text-sm"
              >
                {googleBusy
                  ? '正在開啟 Google 登入...'
                  : signedInEmail
                    ? '🔄 重新授權 Google 帳號（同步 Drive 權限）'
                    : '🔵 使用 Google 帳號一鍵登入'}
              </button>

              <button
                type="button"
                onClick={() => setManualTokenOpen((v) => !v)}
                className="w-full pt-2 border-t-2 border-[var(--bg)] flex items-center justify-between font-extrabold text-[var(--muted)] cursor-pointer"
              >
                <span>手動輸入伺服器網址 / Token</span>
                <span>{manualTokenOpen ? '收折 ▲' : '展開 ▾'}</span>
              </button>

              {manualTokenOpen && (
                <div className="space-y-2.5">
                  <input
                    type="url"
                    placeholder="Cloudflare Worker 網址（https://...workers.dev）"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-mono font-bold"
                  />
                  <input
                    type="password"
                    placeholder="API Access Token（存取密碼）"
                    value={serverToken}
                    onChange={(e) => setServerToken(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={testingConn}
                    onClick={handleConnectCloud}
                    className="btn-3d btn-3d-soft w-full py-2.5 text-xs"
                  >
                    {testingConn ? '測試連線中...' : '測試並以 Token 連線'}
                  </button>
                </div>
              )}

              {connStatus && (
                <div
                  className={`p-2.5 rounded-xl border-2 font-extrabold ${
                    connStatus.ok
                      ? 'bg-[var(--success-soft)] border-[var(--success)] text-[var(--success-lip)]'
                      : 'bg-[var(--error-soft)] border-[var(--error)] text-[var(--error-lip)]'
                  }`}
                >
                  {connStatus.ok
                    ? `✓ 連線成功 · Garmin ${connStatus.garminConfigured ? '✓' : '未設'} · Drive ${connStatus.driveConfigured ? '✓' : '未設'}`
                    : `✕ ${connStatus.error}`}
                </div>
              )}

              {/* Collapsible Advanced Garmin / Drive Tools */}
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="w-full pt-2 border-t-2 border-[var(--bg)] flex items-center justify-between font-extrabold text-[var(--muted)] cursor-pointer"
              >
                <span>進階同步與 Garmin 診斷</span>
                <span>{advancedOpen ? '收折 ▲' : '展開 ▾'}</span>
              </button>

              {advancedOpen && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex flex-wrap gap-2">
                    {[7, 30, 90].map((d) => (
                      <button
                        key={d}
                        type="button"
                        disabled={backfillRunning || mode !== 'cloud'}
                        onClick={async () => {
                          setBackfillRunning(true);
                          setBackfillMsg('同步中...');
                          try {
                            const res = await runChunkedBackfill(d, bundle.profile.timezone);
                            setBackfillMsg(`已完成 ${res.totalUpdated} 天同步 ✓`);
                            onServerReconnected();
                          } catch (err) {
                            setBackfillMsg(err instanceof Error ? err.message : '失敗');
                          } finally {
                            setBackfillRunning(false);
                          }
                        }}
                        className="btn-3d btn-3d-soft px-3 py-1.5 text-xs"
                      >
                        補抓 {d} 天
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={backfillRunning || mode !== 'cloud'}
                      onClick={async () => {
                        setBackfillRunning(true);
                        setBackfillMsg('正在快抓過去 365 天運動活動（約 3 秒）...');
                        try {
                          const res = await syncGarminActivities(365);
                          if (!res.localDemo) {
                            setBackfillMsg(
                              `已補齊 ${res.activitiesFetched} 筆運動（最早 ${res.start}）✓${res.driveSyncQueued ? ' · Drive 背景備份中' : ''}`
                            );
                            onServerReconnected();
                          }
                        } catch (err) {
                          setBackfillMsg(err instanceof Error ? err.message : '失敗');
                        } finally {
                          setBackfillRunning(false);
                        }
                      }}
                      className="btn-3d btn-3d-primary px-3 py-1.5 text-xs"
                    >
                      ⚡ 365 天運動快抓
                    </button>
                    <button
                      type="button"
                      disabled={diagnosing || !serverUrl.trim()}
                      onClick={async () => {
                        setDiagnosing(true);
                        setDiagReport(
                          await runGarminDiagnose({ baseUrl: serverUrl, accessToken: serverToken })
                        );
                        setDiagnosing(false);
                      }}
                      className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs"
                    >
                      {diagnosing ? '診斷中...' : '診斷 Garmin'}
                    </button>
                    <button
                      type="button"
                      disabled={mode !== 'cloud'}
                      onClick={async () => {
                        const res = await flushDriveSyncQueue();
                        setBackfillMsg(
                          res.localDemo
                            ? '僅雲端模式適用'
                            : `已補推 ${res.data.flushed} 筆至 Drive`
                        );
                      }}
                      className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs"
                    >
                      補推 Drive
                    </button>
                  </div>
                  {backfillMsg && <div className="font-bold text-[var(--primary)]">{backfillMsg}</div>}
                  {diagReport && (
                    <div className="p-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-1 font-mono text-[11px]">
                      <div className="font-bold">
                        {diagReport.checkedDate} · Token {diagReport.tokenExchanged ? '✓' : '✕'}
                      </div>
                      {diagReport.parsedPreview && (
                        <div className="text-[var(--muted)]">
                          HRV {diagReport.parsedPreview.hrvNightMs ?? '—'} · RHR{' '}
                          {diagReport.parsedPreview.restingHr ?? '—'} · 睡眠{' '}
                          {diagReport.parsedPreview.sleepTotalMinutes ?? '—'}m · 步數{' '}
                          {diagReport.parsedPreview.totalSteps}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: CALENDAR & EVENTS */}
        {tab === 'calendar' && (
          <div className="space-y-4 text-xs">
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => shiftMonth(-1)}
                    className="btn-3d btn-3d-ghost px-2.5 py-1 text-xs"
                  >
                    ◀
                  </button>
                  <span className="text-sm font-black tabular-nums">
                    {viewYear}/{String(viewMonth).padStart(2, '0')}
                  </span>
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    className="btn-3d btn-3d-ghost px-2.5 py-1 text-xs"
                  >
                    ▶
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setEventOpen((v) => !v)}
                  className="btn-3d btn-3d-soft px-3 py-1.5 text-xs"
                >
                  + 生病/事件
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center font-extrabold text-[var(--muted)]">
                <div>日</div><div>一</div><div>二</div><div>三</div><div>四</div><div>五</div><div>六</div>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {Array.from({ length: firstDayDow }, (_, idx) => (
                  <div key={`pad-${idx}`} />
                ))}
                {Array.from({ length: daysInMonth }, (_, idx) => {
                  const day = idx + 1;
                  const iso = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                  const meta = symbolFor(iso);
                  const active = iso === selectedDate;
                  return (
                    <button
                      key={iso}
                      type="button"
                      onClick={() => setSelectedDate(iso)}
                      className={`h-11 rounded-xl border-2 flex flex-col items-center justify-center cursor-pointer tabular-nums ${
                        active
                          ? 'bg-[var(--secondary)] border-[var(--primary)] font-black'
                          : 'bg-[var(--bg)] border-transparent font-bold'
                      }`}
                    >
                      <span>{day}</span>
                      {meta && <span className={`text-[10px] leading-none ${meta.cls}`}>{meta.sym}</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Day Compact Snapshot */}
            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-black tabular-nums">{selectedDate}</span>
                {selectedRec && isEffectiveValidNight(selectedRec) && (
                  <button
                    type="button"
                    onClick={() => onMarkUnworn(selectedDate)}
                    className="btn-3d btn-3d-ghost px-2.5 py-1 text-[11px]"
                  >
                    標記未戴錶
                  </button>
                )}
              </div>

              {selectedRec ? (
                <div className="grid grid-cols-2 gap-2 font-bold tabular-nums">
                  <div className="p-2.5 rounded-xl bg-[var(--bg)]">
                    HRV {selectedRec.garmin.hrvNightMs ?? '—'} · RHR {selectedRec.garmin.restingHr ?? '—'}
                  </div>
                  <div className="p-2.5 rounded-xl bg-[var(--bg)]">
                    睡眠{' '}
                    {selectedRec.garmin.sleep.totalMinutes
                      ? `${(selectedRec.garmin.sleep.totalMinutes / 60).toFixed(1)}h`
                      : '—'}{' '}
                    · Hooper {selectedRec.hooper?.total ?? '—'}
                  </div>
                </div>
              ) : (
                <div className="font-bold text-[var(--muted)]">這天尚無同步數據</div>
              )}

              <button
                type="button"
                onClick={() => {
                  setRetroHooper({
                    sleep: selectedRec?.hooper?.sleep ?? 3,
                    stress: selectedRec?.hooper?.stress ?? 3,
                    fatigue: selectedRec?.hooper?.fatigue ?? 3,
                    doms: selectedRec?.hooper?.doms ?? 3,
                  });
                  setRetroTags(selectedRec?.behaviors.map((b) => b.tag) ?? []);
                  setRetroOpen(true);
                }}
                className="btn-3d btn-3d-primary w-full py-2.5 text-xs"
              >
                補記這天體感與標籤
              </button>
            </div>

            {/* Collapsible Health Event Form */}
            {eventOpen && (
              <div className="cartoon-card p-4 space-y-2.5">
                <div className="text-sm font-black">標記生病／受傷／時差（保護基線）</div>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={heType}
                    onChange={(e) => setHeType(e.target.value as HealthEvent['eventType'])}
                    className="px-2 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
                  >
                    <option value="illness">生病</option>
                    <option value="injury">受傷</option>
                    <option value="travel_jetlag">時差</option>
                    <option value="vaccine">疫苗</option>
                    <option value="medication">用藥</option>
                  </select>
                  <input
                    type="date"
                    value={heStart}
                    onChange={(e) => setHeStart(e.target.value)}
                    className="px-2 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
                  />
                  <input
                    type="date"
                    value={heEnd}
                    onChange={(e) => setHeEnd(e.target.value)}
                    className="px-2 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
                  />
                </div>
                <input
                  type="text"
                  placeholder="備註（選填）"
                  value={heNote}
                  onChange={(e) => setHeNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
                />
                <button
                  type="button"
                  onClick={async () => {
                    await onLogHealthEvent({
                      eventType: heType,
                      startDate: heStart,
                      endDate: heEnd,
                      baselineExcluded: true,
                      note: heNote.trim() || undefined,
                    });
                    setHeNote('');
                    setHeSaved(true);
                    setTimeout(() => {
                      setHeSaved(false);
                      setEventOpen(false);
                    }, 1200);
                  }}
                  className="btn-3d btn-3d-green w-full py-2.5 text-xs"
                >
                  {heSaved ? '已記錄 ✓' : '儲存事件'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: PHYSIOLOGY PROFILE */}
        {tab === 'profile' && (
          <div className="cartoon-card p-4 space-y-3 text-xs">
            <h3 className="text-sm font-black">生理閾值與目標</h3>
            <div className="grid grid-cols-3 gap-2.5">
              <label className="space-y-1 font-extrabold">
                <span className="text-[var(--muted)]">最大心率</span>
                <input
                  type="number"
                  value={hrMax}
                  onChange={(e) => setHrMax(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] tabular-nums"
                />
              </label>
              <label className="space-y-1 font-extrabold">
                <span className="text-[var(--muted)]">乳酸閾值 LTHR</span>
                <input
                  type="number"
                  value={lthr}
                  onChange={(e) => setLthr(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] tabular-nums"
                />
              </label>
              <label className="space-y-1 font-extrabold">
                <span className="text-[var(--muted)]">睡眠目標 (h)</span>
                <input
                  type="number"
                  step="0.5"
                  value={sleepHours}
                  onChange={(e) => setSleepHours(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] tabular-nums"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1 font-extrabold">
                <span className="text-[var(--muted)]">體態目標</span>
                <select
                  value={bodyPhase}
                  onChange={(e) => setBodyPhase(e.target.value as PhysiologyProfile['bodyGoalPhase'])}
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)]"
                >
                  <option value="cut">減脂</option>
                  <option value="maintain">維持</option>
                  <option value="bulk">增肌</option>
                </select>
              </label>
              <label className="space-y-1 font-extrabold">
                <span className="text-[var(--muted)]">時區</span>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)]"
                >
                  <option value="Asia/Taipei">台北 (UTC+8)</option>
                  <option value="Asia/Tokyo">東京 (UTC+9)</option>
                  <option value="America/Los_Angeles">美西</option>
                  <option value="UTC">UTC</option>
                </select>
              </label>
            </div>
            <label className="block space-y-1 font-extrabold">
              <span className="text-[var(--muted)]">Garmin Key 到期提醒日（選填）</span>
              <input
                type="date"
                value={keyExpiry}
                onChange={(e) => setKeyExpiry(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)]"
              />
            </label>
            <button
              type="button"
              onClick={async () => {
                await onUpdateProfile({
                  hrMax,
                  lthr,
                  sleepTargetMinutes: Math.round(sleepHours * 60),
                  bodyGoalPhase: bodyPhase,
                  timezone,
                  garminKeyExpiresAt: keyExpiry || '',
                });
                setProfileSaved(true);
                setTimeout(() => setProfileSaved(false), 1500);
              }}
              className="btn-3d btn-3d-green w-full py-2.5 text-sm"
            >
              {profileSaved ? '已儲存參數 ✓' : '儲存參數'}
            </button>
          </div>
        )}

        {/* TAB 4: BACKUP & OAUTH SECURITY */}
        {tab === 'backup' && (
          <div className="space-y-4 text-xs">
            <div className="cartoon-card p-4 space-y-3">
              <h3 className="text-sm font-black">💾 本機資料備份與還原</h3>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([exportLocalVaultJson()], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `garmin-fox-coach-backup-${latestDate}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    setBackupMsg('已下載 JSON 備份檔 ✓');
                  }}
                  className="btn-3d btn-3d-soft py-2.5 text-xs"
                >
                  匯出 JSON
                </button>
                <label className="btn-3d btn-3d-ghost py-2.5 text-xs cursor-pointer">
                  匯入還原
                  <input
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      try {
                        const res = importLocalVaultJson(await f.text());
                        setBackupMsg(`已還原 ${res.recordsCount} 天紀錄 ✓`);
                        onServerReconnected();
                      } catch (err) {
                        setBackupMsg(err instanceof Error ? err.message : '匯入失敗');
                      }
                    }}
                  />
                </label>
              </div>
              {backupMsg && <div className="font-extrabold text-[var(--primary)]">{backupMsg}</div>}
            </div>

            <div className="cartoon-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black">🔐 已授權 AI Agent</h3>
                <button
                  type="button"
                  disabled={loadingTokens || mode !== 'cloud'}
                  onClick={async () => {
                    setLoadingTokens(true);
                    setOauthErr(null);
                    try {
                      setOauthTokens(await fetchIssuedOAuthTokens());
                    } catch (err) {
                      setOauthErr(err instanceof Error ? err.message : '無法查詢');
                    } finally {
                      setLoadingTokens(false);
                    }
                  }}
                  className="btn-3d btn-3d-ghost px-3 py-1.5 text-xs"
                >
                  {loadingTokens ? '查詢中...' : '查詢清單'}
                </button>
              </div>
              {oauthErr && <div className="text-[var(--error)] font-bold">{oauthErr}</div>}
              {oauthTokens && oauthTokens.length === 0 && (
                <div className="text-[var(--muted)] font-bold">目前無綁定外部 AI</div>
              )}
              {oauthTokens && oauthTokens.length > 0 && (
                <div className="space-y-2">
                  {oauthTokens.map((t) => (
                    <div
                      key={t.tokenId}
                      className="p-2.5 rounded-xl bg-[var(--bg)] flex items-center justify-between gap-2"
                    >
                      <span className="font-extrabold truncate">{t.clientName}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          await revokeIssuedOAuthToken(t.tokenId);
                          setOauthTokens((prev) => (prev ? prev.filter((x) => x.tokenId !== t.tokenId) : prev));
                        }}
                        className="btn-3d btn-3d-ghost px-2.5 py-1 text-[var(--error)] text-xs"
                      >
                        撤銷
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Retroactive Hooper Modal */}
        {retroOpen && (
          <div
            onClick={() => setRetroOpen(false)}
            className="fixed inset-0 bg-slate-900/55 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md bg-[var(--card)] border-t-[3px] sm:border-[2.5px] border-[var(--ink)] rounded-t-3xl sm:rounded-3xl p-5 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-black">補記 {selectedDate}</h3>
                <button
                  type="button"
                  onClick={() => setRetroOpen(false)}
                  className="btn-3d btn-3d-ghost px-3 py-1 text-xs"
                >
                  ✕
                </button>
              </div>
              {(
                [
                  ['sleep', '😴 睡眠'],
                  ['stress', '🧠 壓力'],
                  ['fatigue', '🔋 疲勞'],
                  ['doms', '🦵 痠痛'],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="space-y-1">
                  <div className="font-extrabold">{label}</div>
                  <div className="grid grid-cols-7 gap-1">
                    {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setRetroHooper((p) => ({ ...p, [key]: n }))}
                        className={`btn-3d h-9 text-xs tabular-nums ${
                          retroHooper[key] === n ? 'btn-3d-primary' : 'btn-3d-ghost'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {bundle.profile.customTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      setRetroTags((prev) =>
                        prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]
                      )
                    }
                    className={`btn-3d px-2.5 py-1 text-xs ${
                      retroTags.includes(tag) ? 'btn-3d-green' : 'btn-3d-ghost text-[var(--muted)]'
                    }`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={async () => {
                  await onRetroSaveCheckin({
                    morningDate: selectedDate,
                    hooper: retroHooper,
                    behaviorDate: prevIsoDate(selectedDate),
                    tags: retroTags,
                    expectedVersion: selectedRec?.hooper?.version,
                  });
                  setRetroOpen(false);
                }}
                className="btn-3d btn-3d-green w-full py-2.5 text-sm"
              >
                儲存補記 ✓
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
