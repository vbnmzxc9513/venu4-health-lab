import {
  type AgentSource,
  type AiConsultReview,
  type AuditEntry,
  type DailyVaultRecord,
  type ExpertProtocolId,
  type HealthEvent,
  type HrvDayAnalysis,
  type Nof1Experiment,
  type PhysiologyProfile,
  type ReadinessAssessment,
  type AerobicPmcDay,
  type AerobicZoneSummary,
  type BodyAnalyticsSummary,
  type SleepAnalyticsSummary,
  type SrpeLoadDay,
  type TagLagImpact,
  computeAerobicPmcTrack,
  computeAerobicZoneDistribution,
  computeBodyAnalytics,
  computeDailyReadiness,
  computeHrvSeries,
  computeLagAttribution,
  computeSleepAnalytics,
  computeSrpeLoadTrack,
  generateDemoDataset,
} from '@venu4/shared';

export interface DashboardBundle {
  storageMode: 'google_drive' | 'memory_demo';
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  hrvSeries: HrvDayAnalysis[];
  srpeTrack: SrpeLoadDay[];
  pmcTrack: AerobicPmcDay[];
  zones: AerobicZoneSummary;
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
}

export interface ServerHealthStatus {
  ok: boolean;
  service?: string;
  garminConfigured?: boolean;
  driveConfigured?: boolean;
  mcpEndpoint?: string;
  error?: string;
}

const LS_BASE_URL = 'venu4_api_base_url';
const LS_ACCESS_TOKEN = 'venu4_api_access_token';

const ENV_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const ENV_API_TOKEN = (import.meta.env.VITE_API_ACCESS_TOKEN as string | undefined) ?? '';

export function getServerConfig(): ServerConfig {
  try {
    const storedUrl = localStorage.getItem(LS_BASE_URL);
    const storedToken = localStorage.getItem(LS_ACCESS_TOKEN);
    return {
      baseUrl: (storedUrl !== null ? storedUrl : ENV_API_BASE).trim().replace(/\/$/, ''),
      accessToken: (storedToken !== null ? storedToken : ENV_API_TOKEN).trim(),
    };
  } catch {
    return { baseUrl: ENV_API_BASE, accessToken: ENV_API_TOKEN };
  }
}

export function saveServerConfig(cfg: ServerConfig): void {
  try {
    localStorage.setItem(LS_BASE_URL, cfg.baseUrl.trim().replace(/\/$/, ''));
    localStorage.setItem(LS_ACCESS_TOKEN, cfg.accessToken.trim());
  } catch {
    // ignore storage errors
  }
}

export function clearServerConfig(): void {
  try {
    localStorage.removeItem(LS_BASE_URL);
    localStorage.removeItem(LS_ACCESS_TOKEN);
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

export async function testServerConnection(cfg: ServerConfig): Promise<ServerHealthStatus> {
  const cleanUrl = cfg.baseUrl.trim().replace(/\/$/, '');
  if (!cleanUrl) return { ok: false, error: '請先填入 Cloudflare Worker 網址' };
  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      headers: authHeaders(cfg.accessToken),
    });
    if (!res.ok) return { ok: false, error: `伺服器回應 HTTP ${res.status}` };
    const data = (await res.json()) as ServerHealthStatus;
    return { ...data, ok: Boolean(data.ok) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '無法連線至伺服器' };
  }
}

export function buildLocalBundle(raw: {
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
}): DashboardBundle {
  const hrvSeries = computeHrvSeries(raw.records);
  const srpeTrack = computeSrpeLoadTrack(raw.records);
  const pmcTrack = computeAerobicPmcTrack(raw.records, raw.profile);
  const zones = computeAerobicZoneDistribution(raw.records, 28);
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
    storageMode: 'memory_demo',
    ...raw,
    hrvSeries,
    srpeTrack,
    pmcTrack,
    zones,
    sleep,
    body,
    attribution,
    readiness,
  };
}

export async function fetchDashboard(): Promise<DashboardBundle> {
  const { baseUrl } = getServerConfig();
  if (baseUrl) {
    try {
      const res = await fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders() });
      if (res.ok) return (await res.json()) as DashboardBundle;
    } catch {
      // Fall back to local demo bundle when worker isn't reachable
    }
  }
  return buildLocalBundle(generateDemoDataset(65));
}

export async function postRemoteIfConfigured(
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' = 'POST'
) {
  const { baseUrl } = getServerConfig();
  if (!baseUrl) return null;
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: authHeaders(),
      body: JSON.stringify(body),
    });
    if (res.ok) return await res.json();
  } catch {
    // Graceful local fallback
  }
  return null;
}

export function getMcpEndpointUrl(): string {
  const { baseUrl } = getServerConfig();
  return baseUrl ? `${baseUrl}/mcp` : 'https://venu4-health-lab-worker.<your-subdomain>.workers.dev/mcp';
}

export type { AgentSource, ExpertProtocolId };
