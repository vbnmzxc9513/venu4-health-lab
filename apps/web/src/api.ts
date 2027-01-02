import {
  DEFAULT_PROFILE,
  VAULT_SCHEMA_VERSION,
  type AgentSource,
  type AiConsultReview,
  type AuditEntry,
  type BehaviorEvent,
  type DailyVaultRecord,
  type ExpertProtocolId,
  type HealthConnectDailyPayload,
  type HealthEvent,
  type HooperCheckin,
  type HrvDayAnalysis,
  type Nof1Experiment,
  type PhysiologyProfile,
  type ReadinessAssessment,
  type SyncHealthStatus,
  type AerobicPmcDay,
  type AerobicZoneSummary,
  type BodyAnalyticsSummary,
  type SleepAnalyticsSummary,
  type SportBreakdownSummary,
  type SrpeLoadDay,
  type TagLagImpact,
  computeAerobicPmcTrack,
  computeAerobicZoneDistribution,
  computeBodyAnalytics,
  computeDailyReadiness,
  computeHrvSeries,
  computeLagAttribution,
  computeSleepAnalytics,
  computeSportBreakdown,
  computeSrpeLoadTrack,
  createEmptyDailyMetrics,
  generateDemoDataset,
  getTodayInTimezone,
  mergeHealthConnectPayload,
  shiftIsoDate,
} from '@venu4/shared';

export interface DashboardBundle {
  schemaVersion?: number;
  storageMode: 'google_drive_do' | 'google_drive' | 'memory_local' | 'memory_demo';
  syncStatus?: SyncHealthStatus;
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  hrvSeries: HrvDayAnalysis[];
  srpeTrack: SrpeLoadDay[];
  pmcTrack: AerobicPmcDay[];
  zones: AerobicZoneSummary;
  sportBreakdown: SportBreakdownSummary;
  sleep: SleepAnalyticsSummary;
  body: BodyAnalyticsSummary;
  attribution: TagLagImpact[];
  readiness: ReadinessAssessment;
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
}

export interface ServerConfig {
  baseUrl: string;
  accessToken: string;
  refreshToken?: string;
  userEmail?: string;
}

export interface ServerHealthStatus {
  ok: boolean;
  service?: string;
  version?: string;
  garminConfigured?: boolean;
  driveConfigured?: boolean;
  googleLoginConfigured?: boolean;
  kvConfigured?: boolean;
  coordinatorBound?: boolean;
  oauthEnabled?: boolean;
  mcpEndpoint?: string;
  oauthMetadata?: string;
  error?: string;
}

export interface GarminEndpointDiagnostic {
  name: string;
  path: string;
  status: number | null;
  ok: boolean;
  hasData: boolean;
  sampleKeys: string[];
  error?: string;
}

export interface GarminDiagnoseReport {
  ok: boolean;
  checkedDate: string;
  tokenExchanged: boolean;
  tokenSource: 'memory_cache' | 'kv_cache' | 'fresh_exchange' | 'failed';
  tokenError?: string;
  endpoints: GarminEndpointDiagnostic[];
  parsedPreview?: {
    hrvNightMs: number | null;
    restingHr: number | null;
    sleepTotalMinutes: number | null;
    midSleepMinFromMidnight: number | null;
    bodyBatteryCurrent?: number | null;
    bodyBatteryWake: number | null;
    bodyBatteryCharged: number | null;
    stressAvg: number | null;
    stressNightAvg: number | null;
    skinTempDeviationC: number | null;
    totalSteps: number;
    weightKg: number | null;
    bodyFatPct?: number | null;
    workoutsCount: number;
  };
}

export interface IssuedOAuthTokenSummary {
  tokenId: string;
  clientId: string;
  clientName: string;
  inferredAgent: AgentSource;
  scopes: string[];
  issuedAt: string;
  expiresAt: string;
}

export interface CheckinConflictPayload {
  conflict: true;
  error: string;
  morningDate: string;
  expectedVersion: number;
  remoteVersion: number;
  remoteHooper: HooperCheckin;
  remoteBehaviors: BehaviorEvent[];
}

export type CheckinResult =
  | { status: 'ok' }
  | { status: 'local_demo' }
  | { status: 'conflict'; payload: CheckinConflictPayload };

export class ApiRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

export type AppDataMode = 'cloud' | 'local_device' | 'demo';

export interface LocalVaultRaw {
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
  syncStatus?: SyncHealthStatus;
}

const LS_BASE_URL = 'venu4_api_base_url';
const LS_ACCESS_TOKEN = 'venu4_api_access_token';
const LS_REFRESH_TOKEN = 'venu4_api_refresh_token';
const LS_USER_EMAIL = 'venu4_user_email';
const LS_APP_MODE = 'venu4_app_mode';
const LS_LOCAL_VAULT = 'venu4_local_vault_v1';
const LS_TOKENS_UPDATED_AT = 'venu4_tokens_updated_at_ms';

/**
 * Only optional non-secret API base URL may be provided at build time.
 * API_ACCESS_TOKEN is NEVER embedded in build artifacts (security fix for public APK/PWA builds).
 */
const ENV_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export function getDefaultCloudBaseUrl(): string {
  return ENV_API_BASE;
}

export function isExplicitDemoQuery(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('demo') === '1';
  } catch {
    return false;
  }
}

export function getServerConfig(): ServerConfig {
  try {
    const storedUrl = localStorage.getItem(LS_BASE_URL);
    const storedToken = localStorage.getItem(LS_ACCESS_TOKEN);
    const storedRefresh = localStorage.getItem(LS_REFRESH_TOKEN);
    const storedEmail = localStorage.getItem(LS_USER_EMAIL);
    return {
      baseUrl: (storedUrl !== null ? storedUrl : ENV_API_BASE).trim().replace(/\/$/, ''),
      accessToken: (storedToken ?? '').trim(),
      refreshToken: (storedRefresh ?? '').trim() || undefined,
      userEmail: (storedEmail ?? '').trim() || undefined,
    };
  } catch {
    return { baseUrl: ENV_API_BASE, accessToken: '' };
  }
}

export function getAppDataMode(): AppDataMode {
  if (isExplicitDemoQuery()) return 'demo';
  try {
    const storedMode = localStorage.getItem(LS_APP_MODE);
    if (storedMode === 'local_device') return 'local_device';
    if (storedMode === 'demo') return 'demo';
  } catch {
    // ignore
  }
  const cfg = getServerConfig();
  if (cfg.baseUrl && cfg.accessToken) return 'cloud';
  return 'demo';
}

export function isRemoteConfigured(): boolean {
  return getAppDataMode() === 'cloud';
}

export function createEmptyLocalVault(): LocalVaultRaw {
  return {
    profile: structuredClone(DEFAULT_PROFILE),
    records: [],
    healthEvents: [],
    reviews: [],
    experiments: [],
    auditLogs: [],
    syncStatus: {},
  };
}

export function loadLocalVaultRaw(): LocalVaultRaw {
  try {
    const raw = localStorage.getItem(LS_LOCAL_VAULT);
    if (!raw) return createEmptyLocalVault();
    const parsed = JSON.parse(raw) as Partial<LocalVaultRaw>;
    return {
      profile: { ...structuredClone(DEFAULT_PROFILE), ...(parsed.profile ?? {}) },
      records: Array.isArray(parsed.records) ? parsed.records : [],
      healthEvents: Array.isArray(parsed.healthEvents) ? parsed.healthEvents : [],
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      experiments: Array.isArray(parsed.experiments) ? parsed.experiments : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      syncStatus: parsed.syncStatus ?? {},
    };
  } catch {
    return createEmptyLocalVault();
  }
}

export function saveLocalVaultRaw(vault: LocalVaultRaw): void {
  try {
    localStorage.setItem(LS_LOCAL_VAULT, JSON.stringify(vault));
  } catch {
    // ignore storage quota errors
  }
}

export function ensureLocalRecord(records: DailyVaultRecord[], date: string): DailyVaultRecord {
  let rec = records.find((r) => r.date === date);
  if (!rec) {
    rec = {
      date,
      garmin: createEmptyDailyMetrics(date, new Date().toISOString()),
      sources: [],
      workoutContexts: [],
      behaviors: [],
    };
    records.push(rec);
    records.sort((a, b) => a.date.localeCompare(b.date));
  }
  return rec;
}

export function enterLocalDeviceMode(): void {
  try {
    localStorage.setItem(LS_APP_MODE, 'local_device');
    if (!localStorage.getItem(LS_LOCAL_VAULT)) {
      saveLocalVaultRaw(createEmptyLocalVault());
    }
  } catch {
    // ignore
  }
}

export function enterDemoMode(): void {
  try {
    localStorage.setItem(LS_APP_MODE, 'demo');
  } catch {
    // ignore
  }
}

export function exportLocalVaultJson(): string {
  return JSON.stringify(loadLocalVaultRaw(), null, 2);
}

export function importLocalVaultJson(jsonText: string): { recordsCount: number } {
  const parsed = JSON.parse(jsonText) as Partial<LocalVaultRaw>;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
    throw new Error('備份檔案格式不正確（缺少 records 陣列）');
  }
  const normalized: LocalVaultRaw = {
    profile: { ...structuredClone(DEFAULT_PROFILE), ...(parsed.profile ?? {}) },
    records: parsed.records,
    healthEvents: Array.isArray(parsed.healthEvents) ? parsed.healthEvents : [],
    reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
    experiments: Array.isArray(parsed.experiments) ? parsed.experiments : [],
    auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    syncStatus: parsed.syncStatus ?? {},
  };
  saveLocalVaultRaw(normalized);
  enterLocalDeviceMode();
  return { recordsCount: normalized.records.length };
}

type CredentialsListener = (cfg: ServerConfig | null) => void;
const credListeners = new Set<CredentialsListener>();

export function onServerCredentialsChanged(cb: CredentialsListener): () => void {
  credListeners.add(cb);
  return () => {
    credListeners.delete(cb);
  };
}

function notifyCredentialsChanged(cfg: ServerConfig | null): void {
  for (const cb of credListeners) {
    try {
      cb(cfg);
    } catch {
      // ignore listener errors
    }
  }
}

export function getTokensUpdatedAtMs(): number {
  try {
    return Number(localStorage.getItem(LS_TOKENS_UPDATED_AT) ?? '0') || 0;
  } catch {
    return 0;
  }
}

export function adoptRotatedServerTokens(
  accessToken: string,
  refreshToken: string | undefined,
  updatedAtMs: number
): boolean {
  const cleanAccess = accessToken.trim();
  if (!cleanAccess) return false;
  if (updatedAtMs <= getTokensUpdatedAtMs()) return false;
  try {
    localStorage.setItem(LS_ACCESS_TOKEN, cleanAccess);
    if (refreshToken && refreshToken.trim()) {
      localStorage.setItem(LS_REFRESH_TOKEN, refreshToken.trim());
    }
    localStorage.setItem(LS_TOKENS_UPDATED_AT, String(updatedAtMs));
    return true;
  } catch {
    return false;
  }
}

export function saveServerConfig(cfg: ServerConfig): void {
  try {
    const cleanUrl = cfg.baseUrl.trim().replace(/\/$/, '');
    const cleanToken = cfg.accessToken.trim();
    localStorage.setItem(LS_BASE_URL, cleanUrl);
    localStorage.setItem(LS_ACCESS_TOKEN, cleanToken);
    localStorage.setItem(LS_TOKENS_UPDATED_AT, String(Date.now()));
    if (cfg.refreshToken) {
      localStorage.setItem(LS_REFRESH_TOKEN, cfg.refreshToken.trim());
    } else if (cfg.refreshToken === '') {
      localStorage.removeItem(LS_REFRESH_TOKEN);
    }
    if (cfg.userEmail) {
      localStorage.setItem(LS_USER_EMAIL, cfg.userEmail.trim());
    } else if (cfg.userEmail === '') {
      localStorage.removeItem(LS_USER_EMAIL);
    }
    if (cleanUrl && cleanToken) {
      localStorage.setItem(LS_APP_MODE, 'cloud');
    }
    notifyCredentialsChanged(getServerConfig());
  } catch {
    // ignore storage errors
  }
}

export function clearServerConfig(): void {
  try {
    localStorage.removeItem(LS_BASE_URL);
    localStorage.removeItem(LS_ACCESS_TOKEN);
    localStorage.removeItem(LS_REFRESH_TOKEN);
    localStorage.removeItem(LS_USER_EMAIL);
    localStorage.removeItem(LS_TOKENS_UPDATED_AT);
    localStorage.setItem(LS_APP_MODE, 'demo');
    notifyCredentialsChanged(null);
  } catch {
    // ignore storage errors
  }
}

function authHeaders(tokenOverride?: string): Record<string, string> {
  const token = tokenOverride ?? getServerConfig().accessToken;
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

let inFlightRefresh: Promise<boolean> | null = null;

async function tryRefreshAccessToken(): Promise<boolean> {
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = (async () => {
    const cfg = getServerConfig();
    if (!cfg.baseUrl || !cfg.refreshToken) return false;
    try {
      const res = await fetch(`${cfg.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: cfg.refreshToken,
        }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        user_email?: string;
      };
      if (!data.access_token) return false;
      saveServerConfig({
        baseUrl: cfg.baseUrl,
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? cfg.refreshToken,
        userEmail: data.user_email ?? cfg.userEmail,
      });
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();
  return inFlightRefresh;
}

async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { baseUrl } = getServerConfig();
  const buildInit = (): RequestInit => ({
    ...init,
    headers: {
      ...authHeaders(),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  let res = await fetch(`${baseUrl}${path}`, buildInit());
  if (res.status === 401 && (await tryRefreshAccessToken())) {
    res = await fetch(`${baseUrl}${path}`, buildInit());
  }
  return res;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: string };
    if (json?.error) return json.error;
  } catch {
    // ignore json parse failure
  }
  return `伺服器錯誤 (HTTP ${res.status})`;
}

export async function testServerConnection(cfg: ServerConfig): Promise<ServerHealthStatus> {
  const cleanUrl = cfg.baseUrl.trim().replace(/\/$/, '');
  if (!cleanUrl) return { ok: false, error: '請先填入 Cloudflare Worker 網址' };
  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      headers: authHeaders(cfg.accessToken),
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    const data = (await res.json()) as ServerHealthStatus;
    return { ...data, ok: Boolean(data.ok) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '無法連線至伺服器' };
  }
}

export async function runGarminDiagnose(cfgOverride?: ServerConfig): Promise<GarminDiagnoseReport> {
  const cfg = cfgOverride ?? getServerConfig();
  const cleanUrl = cfg.baseUrl.trim().replace(/\/$/, '');
  const fallbackDate = shiftIsoDate(getTodayInTimezone('Asia/Taipei'), -1);
  if (!cleanUrl) {
    return {
      ok: false,
      checkedDate: fallbackDate,
      tokenExchanged: false,
      tokenSource: 'failed',
      tokenError: '請先填入 Cloudflare Worker 網址再執行 Garmin 診斷',
      endpoints: [],
    };
  }
  try {
    const res = await fetch(`${cleanUrl}/api/garmin-diagnose`, {
      headers: authHeaders(cfg.accessToken),
    });
    if (!res.ok) {
      return {
        ok: false,
        checkedDate: fallbackDate,
        tokenExchanged: false,
        tokenSource: 'failed',
        tokenError: await readErrorMessage(res),
        endpoints: [],
      };
    }
    return (await res.json()) as GarminDiagnoseReport;
  } catch (err) {
    return {
      ok: false,
      checkedDate: fallbackDate,
      tokenExchanged: false,
      tokenSource: 'failed',
      tokenError: err instanceof Error ? err.message : '無法連線至 Worker',
      endpoints: [],
    };
  }
}

export function buildLocalBundle(
  raw: {
    profile: PhysiologyProfile;
    records: DailyVaultRecord[];
    healthEvents: HealthEvent[];
    reviews: AiConsultReview[];
    experiments: Nof1Experiment[];
    auditLogs: AuditEntry[];
    syncStatus?: SyncHealthStatus;
  },
  storageMode: DashboardBundle['storageMode'] = 'memory_demo'
): DashboardBundle {
  const hrvSeries = computeHrvSeries(raw.records);
  const srpeTrack = computeSrpeLoadTrack(raw.records);
  const pmcTrack = computeAerobicPmcTrack(raw.records, raw.profile);
  const zones = computeAerobicZoneDistribution(raw.records, 28);
  const sportBreakdown = computeSportBreakdown(raw.records, raw.profile, 28);
  const sleep = computeSleepAnalytics(raw.records, raw.profile.sleepTargetMinutes);
  const body = computeBodyAnalytics(raw.records, raw.profile);
  const attribution = computeLagAttribution(raw.records);
  const readiness = computeDailyReadiness({
    records: raw.records,
    hrvSeries,
    srpeTrack,
    sleep,
    body,
    profile: raw.profile,
    healthEvents: raw.healthEvents,
  });
  return {
    schemaVersion: VAULT_SCHEMA_VERSION,
    storageMode,
    ...raw,
    hrvSeries,
    srpeTrack,
    pmcTrack,
    zones,
    sportBreakdown,
    sleep,
    body,
    attribution,
    readiness,
  };
}

/**
 * Honest dashboard loader:
 * - When a Worker URL is configured (and not `?demo=1`), failures THROW ApiRequestError instead of silently serving fake demo data!
 * - When unconfigured or `?demo=1`, returns explicit local demo dataset.
 */
export async function fetchDashboard(): Promise<DashboardBundle> {
  const mode = getAppDataMode();
  if (mode === 'demo') {
    return buildLocalBundle(generateDemoDataset(65), 'memory_demo');
  }
  if (mode === 'local_device') {
    return buildLocalBundle(loadLocalVaultRaw(), 'memory_local');
  }
  let res: Response;
  try {
    res = await authorizedFetch('/api/dashboard');
  } catch (err) {
    throw new ApiRequestError(0, err instanceof Error ? `無法連線伺服器：${err.message}` : '無法連線伺服器');
  }
  if (!res.ok) {
    throw new ApiRequestError(res.status, await readErrorMessage(res));
  }
  return (await res.json()) as DashboardBundle;
}

/**
 * Honest remote write helper:
 * - Returns `{ localDemo: true }` when operating in local_device or demo mode (caller persists local_device to localStorage).
 * - Throws ApiRequestError on ANY HTTP/network failure when connected to a real server (never fakes success!).
 */
export async function postRemote<T = unknown>(
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' = 'POST'
): Promise<{ localDemo: true; data: null } | { localDemo: false; data: T }> {
  if (!isRemoteConfigured()) {
    return { localDemo: true, data: null };
  }
  let res: Response;
  try {
    res = await authorizedFetch(path, {
      method,
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiRequestError(0, err instanceof Error ? `網路寫入失敗：${err.message}` : '網路寫入失敗');
  }
  if (!res.ok) {
    throw new ApiRequestError(res.status, await readErrorMessage(res));
  }
  const data = (await res.json()) as T;
  return { localDemo: false, data };
}

export async function postCheckinWithConflictHandling(body: {
  morningDate: string;
  hooper?: { sleep?: number; stress?: number; fatigue?: number; doms?: number; note?: string };
  behaviors?: Array<{ behaviorDate: string; tag: string; dose?: string; note?: string }>;
  replaceBehaviors?: boolean;
  writtenBy: AgentSource;
  expectedVersion?: number;
  forceOverwrite?: boolean;
}): Promise<CheckinResult> {
  if (!isRemoteConfigured()) return { status: 'local_demo' };
  let res: Response;
  try {
    res = await authorizedFetch('/api/checkin', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiRequestError(0, err instanceof Error ? `網路寫入失敗：${err.message}` : '網路寫入失敗');
  }
  if (res.status === 409) {
    const payload = (await res.json()) as CheckinConflictPayload;
    return { status: 'conflict', payload };
  }
  if (!res.ok) {
    throw new ApiRequestError(res.status, await readErrorMessage(res));
  }
  return { status: 'ok' };
}

/**
 * Frontend-driven 7-day chunked backfill so each chunk commits durably to SQLite + Google Drive
 * without hitting Cloudflare Workers subrequest or duration limits.
 */
export async function runChunkedBackfill(
  totalDays: number,
  timezone: string | undefined,
  onProgress?: (info: { doneChunks: number; totalChunks: number; rangeLabel: string }) => void
): Promise<{ totalUpdated: number; chunksCompleted: number }> {
  if (!isRemoteConfigured()) {
    return { totalUpdated: 0, chunksCompleted: 0 };
  }
  const today = getTodayInTimezone(timezone);
  const chunks: Array<{ startDate: string; endDate: string }> = [];
  let cursorEnd = today;
  let remaining = Math.max(1, Math.min(90, totalDays));
  while (remaining > 0) {
    const span = Math.min(7, remaining);
    const startDate = shiftIsoDate(cursorEnd, -(span - 1));
    chunks.push({ startDate, endDate: cursorEnd });
    cursorEnd = shiftIsoDate(startDate, -1);
    remaining -= span;
  }

  let totalUpdated = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    onProgress?.({
      doneChunks: i,
      totalChunks: chunks.length,
      rangeLabel: `${c.startDate} ~ ${c.endDate}`,
    });
    const res = await postRemote<{ updated?: number }>('/api/sync', c);
    if (!res.localDemo) {
      totalUpdated += res.data.updated ?? 0;
    }
    onProgress?.({
      doneChunks: i + 1,
      totalChunks: chunks.length,
      rangeLabel: `${c.startDate} ~ ${c.endDate}`,
    });
  }
  return { totalUpdated, chunksCompleted: chunks.length };
}

/**
 * Fast lightweight Garmin activity-only backfill (up to 365 days in a single 2-4s API call).
 * Preserves all existing HRV/sleep/stress/dayFlags and queues Google Drive backup asynchronously.
 */
export async function syncGarminActivities(days = 365): Promise<{
  localDemo: boolean;
  start?: string;
  end?: string;
  activitiesFetched: number;
  daysTouched: number;
  monthsTouched: number;
  driveSyncQueued: boolean;
}> {
  const res = await postRemote<{
    synced: boolean;
    start: string;
    end: string;
    activitiesFetched: number;
    daysTouched: number;
    monthsTouched: number;
    driveSyncQueued: boolean;
  }>('/api/sync/activities', { days: Math.max(1, Math.min(365, Math.round(days))) });
  if (res.localDemo) {
    return {
      localDemo: true,
      activitiesFetched: 0,
      daysTouched: 0,
      monthsTouched: 0,
      driveSyncQueued: false,
    };
  }
  return {
    localDemo: false,
    start: res.data.start,
    end: res.data.end,
    activitiesFetched: res.data.activitiesFetched ?? 0,
    daysTouched: res.data.daysTouched ?? 0,
    monthsTouched: res.data.monthsTouched ?? 0,
    driveSyncQueued: Boolean(res.data.driveSyncQueued),
  };
}

export async function ingestHealthConnectRecords(
  records: HealthConnectDailyPayload[]
): Promise<{ mode: 'cloud' | 'local_device'; updated: number }> {
  if (isRemoteConfigured()) {
    const res = await postRemote<{ saved: boolean; updated: number }>('/api/ingest/health-connect', {
      records,
    });
    if (!res.localDemo) {
      return { mode: 'cloud', updated: res.data.updated };
    }
  }

  // Persist real Android Health Connect records directly to the user's on-device local vault
  enterLocalDeviceMode();
  const vault = loadLocalVaultRaw();
  const nowIso = new Date().toISOString();
  const byDate = new Map(vault.records.map((r) => [r.date, r]));
  for (const hc of records) {
    byDate.set(hc.date, mergeHealthConnectPayload(byDate.get(hc.date), hc, nowIso));
  }
  vault.records = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  vault.syncStatus = {
    ...(vault.syncStatus ?? {}),
    lastHealthConnectSyncAt: nowIso,
  };
  saveLocalVaultRaw(vault);
  return { mode: 'local_device', updated: records.length };
}

export async function flushDriveSyncQueue() {
  return postRemote<{ flushed: number; remaining: number; error?: string }>('/api/drive/flush', {});
}

export async function fetchIssuedOAuthTokens(): Promise<IssuedOAuthTokenSummary[]> {
  if (!isRemoteConfigured()) return [];
  const { baseUrl } = getServerConfig();
  const res = await fetch(`${baseUrl}/api/oauth/tokens`, { headers: authHeaders() });
  if (!res.ok) throw new ApiRequestError(res.status, await readErrorMessage(res));
  const json = (await res.json()) as { tokens?: IssuedOAuthTokenSummary[] };
  return json.tokens ?? [];
}

export async function revokeIssuedOAuthToken(tokenId: string): Promise<void> {
  await postRemote('/api/oauth/tokens/revoke', { tokenId });
}

export function getMcpEndpointUrl(): string {
  const { baseUrl } = getServerConfig();
  return baseUrl ? `${baseUrl}/mcp` : 'https://venu4-health-lab-worker.<your-subdomain>.workers.dev/mcp';
}

export type { AgentSource, ExpertProtocolId };
