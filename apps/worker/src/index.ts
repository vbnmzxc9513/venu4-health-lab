import {
  getTodayInTimezone,
  shiftIsoDate,
  type DailyGarminMetrics,
  type HealthConnectDailyPayload,
} from '@venu4/shared';
import { VaultService } from './domain/commands.js';
import {
  AiReviewInputSchema,
  BodyPulseInputSchema,
  CheckinInputSchema,
  ExperimentInputSchema,
  HealthConnectIngestSchema,
  HealthEventInputSchema,
  MarkUnwornInputSchema,
  ProfilePatchSchema,
  SyncRangeRequestSchema,
  WorkoutContextInputSchema,
  parseOrThrow,
} from './domain/schemas.js';
import type { WorkerEnv } from './env.js';
import { GarminPersonalApiClient } from './garmin.js';
import { VaultKvStore } from './kv.js';
import { handleMcpJsonRpc, type JsonRpcRequest, type McpVaultGateway } from './mcp.js';
import {
  buildWwwAuthenticateHeader,
  handleOAuthRequest,
  listIssuedTokens,
  revokeTokenById,
  verifyBearerAuthorization,
} from './oauth.js';
import { VaultCoordinator } from './storage/coordinator.js';
import { DirectDriveVaultRepository } from './storage/repository.js';
import {
  DriveApiError,
  ValidationError,
  VaultUnavailableError,
  VersionConflictError,
} from './storage/types.js';

export { VaultCoordinator };

function corsHeaders(env: WorkerEnv): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.CORS_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  };
}

function jsonResponse(
  data: unknown,
  env: WorkerEnv,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(env),
      ...extraHeaders,
    },
  });
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ValidationError('無效的 JSON 請求內容');
  }
}

/**
 * Unified Vault gateway: routes through single-writer SQLite Durable Object (`VAULT_COORDINATOR`)
 * whenever bound in Cloudflare Workers, or direct fail-closed `VaultService` in unit tests.
 */
function createVaultGateway(env: WorkerEnv, kv: VaultKvStore) {
  if (env.VAULT_COORDINATOR) {
    const id = env.VAULT_COORDINATOR.idFromName('single-user-vault');
    const stub = env.VAULT_COORDINATOR.get(id);

    const callDo = async <T>(action: string, payload?: unknown): Promise<T> => {
      const res = await stub.fetch('https://vault.internal/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (res.status === 409 && json.conflict) {
        throw new VersionConflictError({
          morningDate: String(json.morningDate),
          expectedVersion: Number(json.expectedVersion),
          remoteHooper: json.remoteHooper as VersionConflictError['remoteHooper'],
          remoteBehaviors: json.remoteBehaviors as VersionConflictError['remoteBehaviors'],
        });
      }
      if (res.status === 503) {
        throw new VaultUnavailableError(String(json.error ?? '資料庫暫時無法存取'));
      }
      if (res.status === 400) {
        throw new ValidationError(String(json.error ?? '參數驗證失敗'), json.issues);
      }
      if (!res.ok) {
        throw new Error(String(json.error ?? `Coordinator HTTP ${res.status}`));
      }
      return json.result as T;
    };

    const gateway: McpVaultGateway & {
      ingestHealthConnect: (
        payloads: HealthConnectDailyPayload[]
      ) => Promise<{ updated: number; months: string[]; audit: unknown }>;
      markUnwornNight: (date: string, writtenBy: 'web_ui', unworn?: boolean) => Promise<unknown>;
      undoAuditEntry: (auditId: string) => Promise<unknown>;
      flushDriveQueue: () => Promise<unknown>;
    } = {
      computeDashboardBundle: () => callDo('dashboard'),
      upsertGarminMetrics: (metrics: DailyGarminMetrics[], rawByDate?: Record<string, unknown>, syncError?: string) =>
        callDo('upsert_garmin', { metrics, rawByDate, syncError }),
      ingestHealthConnect: (payloads) => callDo('ingest_health_connect', payloads),
      writeDailyCheckin: (params) => callDo('checkin', params),
      writeWorkoutContext: (ctx) => callDo('workout_context', ctx),
      writeHealthEvent: (event) => callDo('health_event', event),
      writeBodyPulse: (pulse) => callDo('body_pulse', pulse),
      markUnwornNight: (date, writtenBy, unworn) => callDo('mark_unworn', { date, writtenBy, unworn }),
      saveAiReview: (review) => callDo('save_review', review),
      manageExperiment: (params) => callDo('manage_experiment', params),
      updateProfile: (patch, writtenBy) => callDo('update_profile', { patch, writtenBy }),
      undoAuditEntry: (auditId) => callDo('undo_audit', { auditId }),
      flushDriveQueue: () => callDo('flush_drive'),
    };
    return gateway;
  }

  const direct = new VaultService(new DirectDriveVaultRepository(env, kv));
  return Object.assign(direct, {
    flushDriveQueue: async () => ({ flushed: 0, remaining: 0 }),
  });
}

function handleCaughtError(err: unknown, env: WorkerEnv): Response {
  if (err instanceof ValidationError) {
    return jsonResponse({ error: err.message, issues: err.issues }, env, 400);
  }
  if (err instanceof VersionConflictError) {
    return jsonResponse(
      {
        conflict: true,
        error: err.message,
        morningDate: err.morningDate,
        expectedVersion: err.expectedVersion,
        remoteVersion: err.remoteVersion,
        remoteHooper: err.remoteHooper,
        remoteBehaviors: err.remoteBehaviors,
      },
      env,
      409
    );
  }
  if (err instanceof VaultUnavailableError) {
    return jsonResponse({ error: err.message, code: 'VAULT_UNAVAILABLE' }, env, 503);
  }
  if (err instanceof DriveApiError) {
    return jsonResponse({ error: err.message, code: 'DRIVE_API_ERROR' }, env, 503);
  }
  return jsonResponse(
    { error: err instanceof Error ? err.message : 'Internal Server Error' },
    env,
    500
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const kv = new VaultKvStore(env);

      // Public OAuth 2.0 Discovery, DCR, PKCE Authorization, Refresh & Revocation
      const oauthRes = await handleOAuthRequest(request, env, kv);
      if (oauthRes) {
        return oauthRes;
      }

      if (path === '/api/health') {
        const hasKvDriveRefresh = Boolean(
          await kv.getJson<{ token?: string }>('google:drive_refresh_token')
        );
        const driveConfigured = Boolean(
          env.GOOGLE_CLIENT_ID &&
            env.GOOGLE_CLIENT_SECRET &&
            (env.GOOGLE_REFRESH_TOKEN || hasKvDriveRefresh)
        );
        const googleLoginConfigured = Boolean(
          env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ALLOWED_USER_EMAIL
        );
        return jsonResponse(
          {
            ok: true,
            service: 'venu4-health-lab-worker',
            version: '0.11.1',
            garminConfigured: Boolean(env.GARMIN_PERSONAL_API_KEY),
            driveConfigured,
            googleLoginConfigured,
            kvConfigured: kv.isPersistent,
            coordinatorBound: Boolean(env.VAULT_COORDINATOR),
            oauthEnabled: Boolean(env.GOOGLE_CLIENT_ID || env.API_ACCESS_TOKEN),
            mcpEndpoint: `${url.origin}/mcp`,
            oauthMetadata: `${url.origin}/.well-known/oauth-authorization-server`,
          },
          env
        );
      }

      const authCheck = await verifyBearerAuthorization(request, env, kv);
      if (!authCheck.authorized) {
        const extra: Record<string, string> =
          path === '/mcp' ? { 'WWW-Authenticate': buildWwwAuthenticateHeader(url.origin) } : {};
        return jsonResponse({ error: 'Unauthorized' }, env, 401, extra);
      }

      const vault = createVaultGateway(env, kv);
      const garminClient = env.GARMIN_PERSONAL_API_KEY
        ? new GarminPersonalApiClient(env.GARMIN_PERSONAL_API_KEY, env.GARMIN_BASE_URL, kv)
        : null;

      // Remote MCP Server (Streamable HTTP JSON-RPC 2.0)
      if (path === '/mcp') {
        if (request.method === 'DELETE') {
          return new Response(null, { status: 204, headers: corsHeaders(env) });
        }
        if (request.method === 'GET') {
          return jsonResponse(
            {
              name: 'venu4-health-lab-mcp',
              version: '0.11.1',
              transport: 'streamable-http',
              status: 'ready',
              authenticatedAs: authCheck.subject,
              inferredAgent: authCheck.inferredAgent ?? 'owner',
            },
            env
          );
        }
        if (request.method === 'POST') {
          const body = (await parseJsonBody(request)) as JsonRpcRequest;
          const envelope = await handleMcpJsonRpc(body, vault, garminClient, authCheck);
          if (envelope.status === 202 || envelope.body === null) {
            return new Response(null, { status: 202, headers: corsHeaders(env) });
          }
          return jsonResponse(envelope.body, env, envelope.status);
        }
      }

      // Owner OAuth Token Inspection & Revocation
      if (path === '/api/oauth/tokens' && request.method === 'GET') {
        if (!authCheck.isStaticOwnerToken) {
          return jsonResponse({ error: 'Owner token required' }, env, 403);
        }
        const tokens = await listIssuedTokens(kv);
        return jsonResponse({ tokens }, env);
      }
      if (path === '/api/oauth/tokens/revoke' && request.method === 'POST') {
        if (!authCheck.isStaticOwnerToken) {
          return jsonResponse({ error: 'Owner token required' }, env, 403);
        }
        const body = (await parseJsonBody(request)) as { tokenId?: string };
        if (!body.tokenId) throw new ValidationError('tokenId 為必填');
        const revoked = await revokeTokenById(kv, body.tokenId);
        return jsonResponse({ revoked }, env);
      }

      // Garmin Personal API Diagnostics
      if (path === '/api/garmin-diagnose' && request.method === 'GET') {
        if (!garminClient) {
          return jsonResponse(
            {
              ok: false,
              checkedDate: shiftIsoDate(getTodayInTimezone('Asia/Taipei'), -1),
              tokenExchanged: false,
              tokenSource: 'failed',
              tokenError: 'GARMIN_PERSONAL_API_KEY 尚未設定，無法執行實機診斷',
              endpoints: [],
            },
            env
          );
        }
        const refDate = url.searchParams.get('date') ?? undefined;
        const report = await garminClient.diagnose(refDate);
        return jsonResponse(report, env);
      }

      // Flush queued Drive sync partitions manually
      if (path === '/api/drive/flush' && request.method === 'POST') {
        const res = await vault.flushDriveQueue();
        return jsonResponse(res, env);
      }

      // Dashboard Bundle
      if (path === '/api/dashboard' && request.method === 'GET') {
        const bundle = await vault.computeDashboardBundle();
        return jsonResponse(bundle, env);
      }

      // Chunked Garmin Sync / Backfill (max 14 days per request; frontend drives 7-day chunks!)
      if (path === '/api/sync' && request.method === 'POST') {
        const rawBody = await request.json().catch(() => ({}));
        const parsed = parseOrThrow(SyncRangeRequestSchema, rawBody);
        if (!garminClient) {
          return jsonResponse(
            { synced: false, error: 'GARMIN_PERSONAL_API_KEY 尚未設定，請先於 Cloudflare Workers 設定 Secret' },
            env,
            400
          );
        }
        const bundle = await vault.computeDashboardBundle();
        const todayLocal = getTodayInTimezone(bundle.profile.timezone);
        let start = parsed.startDate;
        let end = parsed.endDate;
        if (!start || !end) {
          const days = parsed.days ?? 3;
          end = todayLocal;
          start = shiftIsoDate(end, -(days - 1));
        }
        // Guard against > 14-day single call to protect Workers subrequest limits
        const spanDays =
          Math.round(
            (new Date(end + 'T00:00:00Z').getTime() - new Date(start + 'T00:00:00Z').getTime()) /
              86_400_000
          ) + 1;
        if (spanDays > 14) {
          throw new ValidationError('單次同步上限為 14 天，歷史補抓請以 7 天分段呼叫');
        }

        const fetched = await garminClient.fetchRangeDetailed(start, end);
        const res = await vault.upsertGarminMetrics(
          fetched.metrics,
          fetched.rawByDate,
          fetched.endpointErrors.length > 0 ? fetched.endpointErrors.slice(0, 3).join('; ') : undefined
        );
        return jsonResponse(
          {
            synced: true,
            start,
            end,
            updated: res.updated,
            endpointWarnings: fetched.endpointErrors.length,
          },
          env
        );
      }

      // Multi-Source Ingestion: Android Health Connect
      if (path === '/api/ingest/health-connect' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(HealthConnectIngestSchema, rawBody);
        const res = await vault.ingestHealthConnect(parsed.records);
        return jsonResponse({ saved: true, ...res }, env);
      }

      // Hooper + T-1/T Check-in (with Optimistic Concurrency 409 Conflict Guard)
      if (path === '/api/checkin' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(CheckinInputSchema, rawBody);
        const res = await vault.writeDailyCheckin({
          ...parsed,
          writtenBy: authCheck.inferredAgent ?? parsed.writtenBy ?? 'web_ui',
        });
        return jsonResponse(res, env);
      }

      // Workout sRPE Context
      if (path === '/api/workout-context' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(WorkoutContextInputSchema, rawBody);
        const audit = await vault.writeWorkoutContext({
          ...parsed,
          writtenBy: authCheck.inferredAgent ?? 'web_ui',
        });
        return jsonResponse({ saved: true, audit }, env);
      }

      // Health Event (decoupled dayFlags baseline exclusion)
      if (path === '/api/health-event' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(HealthEventInputSchema, rawBody);
        const res = await vault.writeHealthEvent({
          ...parsed,
          writtenBy: authCheck.inferredAgent ?? 'web_ui',
        });
        return jsonResponse({ saved: true, ...res }, env);
      }

      // Body & Nutrition Pulse
      if (path === '/api/body-pulse' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(BodyPulseInputSchema, rawBody);
        const audit = await vault.writeBodyPulse({
          ...parsed,
          writtenBy: authCheck.inferredAgent ?? 'web_ui',
        });
        return jsonResponse({ saved: true, audit }, env);
      }

      // Mark / Unmark Unworn Night (decoupled dayFlags)
      if (path === '/api/mark-unworn' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(MarkUnwornInputSchema, rawBody);
        const audit = await vault.markUnwornNight(parsed.date, 'web_ui', parsed.unworn);
        return jsonResponse({ saved: true, audit }, env);
      }

      // Manual Paste-Back AI Review
      if (path === '/api/review' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(AiReviewInputSchema, rawBody);
        const saved = await vault.saveAiReview({
          date: parsed.date,
          protocol: parsed.protocol,
          sourceAgent: authCheck.inferredAgent ?? parsed.sourceAgent ?? 'manual_paste',
          title: parsed.title,
          summary: parsed.summary,
          actionItems: parsed.actionItems,
          activeConstraints: parsed.activeConstraints,
          redFlags: [],
        });
        return jsonResponse({ saved: true, review: saved }, env);
      }

      // N-of-1 Experiment Adherence
      if (path === '/api/experiment/adherence' && request.method === 'POST') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(ExperimentInputSchema, {
          action: 'log_adherence',
          ...(typeof rawBody === 'object' && rawBody !== null ? rawBody : {}),
        });
        const exp = await vault.manageExperiment({
          ...parsed,
          writtenBy: 'web_ui',
        });
        return jsonResponse({ saved: true, experiment: exp }, env);
      }

      // Audit Undo (True reversal across all write types)
      const undoMatch = path.match(/^\/api\/audit\/([^/]+)\/undo$/);
      if (undoMatch && request.method === 'POST') {
        const entry = await vault.undoAuditEntry(undoMatch[1]!);
        return jsonResponse({ undone: true, entry }, env);
      }

      // Profile Update (Zod-validated & undefined-stripped)
      if (path === '/api/profile' && request.method === 'PUT') {
        const rawBody = await parseJsonBody(request);
        const parsed = parseOrThrow(ProfilePatchSchema, rawBody);
        const profile = await vault.updateProfile(parsed, 'web_ui');
        return jsonResponse({ saved: true, profile }, env);
      }

      return jsonResponse({ error: 'Not Found' }, env, 404);
    } catch (err) {
      return handleCaughtError(err, env);
    }
  },

  /** Scheduled Cloudflare Cron Trigger (hourly: 2d lookback, 3d at 08:00 & 22:00 UTC+8) */
  async scheduled(controller: ScheduledController, env: WorkerEnv): Promise<void> {
    if (!env.GARMIN_PERSONAL_API_KEY) return;
    const kv = new VaultKvStore(env);
    const vault = createVaultGateway(env, kv);
    const garmin = new GarminPersonalApiClient(env.GARMIN_PERSONAL_API_KEY, env.GARMIN_BASE_URL, kv);

    try {
      const bundle = await vault.computeDashboardBundle();
      const end = getTodayInTimezone(bundle.profile.timezone);
      const utcHour = new Date(controller.scheduledTime || Date.now()).getUTCHours();
      const lookbackDays = utcHour === 0 || utcHour === 14 ? 2 : 1;
      const start = shiftIsoDate(end, -lookbackDays);
      const fetched = await garmin.fetchRangeDetailed(start, end);
      await vault.upsertGarminMetrics(
        fetched.metrics,
        fetched.rawByDate,
        fetched.endpointErrors.length > 0 ? fetched.endpointErrors.slice(0, 3).join('; ') : undefined
      );
    } catch (err) {
      // Record cron failure visibly in syncStatus so user never discovers missing data 3 weeks later
      const msg = err instanceof Error ? err.message : String(err);
      try {
        await vault.upsertGarminMetrics([], undefined, `Cron 同步失敗：${msg}`);
      } catch {
        console.error('Scheduled Garmin sync failed:', msg);
      }
    }
  },
};
