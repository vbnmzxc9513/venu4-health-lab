import type { AgentSource, ExpertProtocolId, PhysiologyProfile } from '@venu4/shared';
import { GoogleDriveVault, VersionConflictError } from './drive.js';
import type { WorkerEnv } from './env.js';
import { GarminPersonalApiClient } from './garmin.js';
import { VaultKvStore } from './kv.js';
import { handleMcpJsonRpc } from './mcp.js';
import {
  buildWwwAuthenticateHeader,
  handleOAuthRequest,
  verifyBearerAuthorization,
} from './oauth.js';

function corsHeaders(env: WorkerEnv): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.CORS_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const kv = new VaultKvStore(env);

    // Public OAuth 2.0 Discovery, Dynamic Client Registration (DCR) & PKCE Authorization Server
    const oauthRes = await handleOAuthRequest(request, env, kv);
    if (oauthRes) {
      return oauthRes;
    }

    if (path === '/api/health') {
      return jsonResponse(
        {
          ok: true,
          service: 'venu4-health-lab-worker',
          garminConfigured: Boolean(env.GARMIN_PERSONAL_API_KEY),
          driveConfigured: Boolean(
            env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN
          ),
          kvConfigured: kv.isPersistent,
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

    const vault = new GoogleDriveVault(env, kv);
    const garminClient = env.GARMIN_PERSONAL_API_KEY
      ? new GarminPersonalApiClient(env.GARMIN_PERSONAL_API_KEY, env.GARMIN_BASE_URL, kv)
      : null;

    // Remote MCP Server (Streamable HTTP JSON-RPC 2.0)
    if (path === '/mcp') {
      if (request.method === 'GET') {
        return jsonResponse(
          {
            name: 'venu4-health-lab-mcp',
            transport: 'streamable-http',
            status: 'ready',
            authenticatedAs: authCheck.subject,
          },
          env
        );
      }
      if (request.method === 'POST') {
        const body = (await request.json()) as {
          jsonrpc: '2.0';
          id?: string | number | null;
          method: string;
          params?: Record<string, unknown>;
        };
        const result = await handleMcpJsonRpc(body, vault, garminClient);
        return jsonResponse(result, env);
      }
    }

    // Garmin Personal API Endpoint Diagnostics
    if (path === '/api/garmin-diagnose' && request.method === 'GET') {
      if (!garminClient) {
        return jsonResponse(
          {
            ok: false,
            checkedDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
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

    // Dashboard Bundle
    if (path === '/api/dashboard' && request.method === 'GET') {
      const bundle = await vault.computeDashboardBundle();
      return jsonResponse(bundle, env);
    }

    // Manual Sync / Backfill
    if (path === '/api/sync' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { days?: number };
      const days = Math.max(1, Math.min(90, Number(body.days ?? 3)));
      if (!garminClient) {
        return jsonResponse(
          { synced: false, mode: 'demo', message: 'GARMIN_PERSONAL_API_KEY 尚未設定，維持示範資料集' },
          env
        );
      }
      const end = new Date().toISOString().slice(0, 10);
      const startDt = new Date();
      startDt.setUTCDate(startDt.getUTCDate() - (days - 1));
      const start = startDt.toISOString().slice(0, 10);
      const metrics = await garminClient.fetchRange(start, end);
      const updated = await vault.upsertGarminMetrics(metrics);
      return jsonResponse({ synced: true, start, end, updated }, env);
    }

    // Hooper + T-1/T Check-in (with Optimistic Concurrency 409 Conflict Guard)
    if (path === '/api/checkin' && request.method === 'POST') {
      const body = (await request.json()) as {
        morningDate: string;
        hooper?: { sleep?: number; stress?: number; fatigue?: number; doms?: number; note?: string };
        behaviors?: Array<{ behaviorDate: string; tag: string; dose?: string; note?: string }>;
        writtenBy?: AgentSource;
        expectedVersion?: number;
        forceOverwrite?: boolean;
      };
      try {
        const res = await vault.writeDailyCheckin({
          morningDate: body.morningDate,
          hooper: body.hooper,
          behaviors: body.behaviors,
          writtenBy: body.writtenBy ?? 'web_ui',
          expectedVersion: body.expectedVersion,
          forceOverwrite: body.forceOverwrite,
        });
        return jsonResponse(res, env);
      } catch (err) {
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
        throw err;
      }
    }

    // Workout sRPE Context
    if (path === '/api/workout-context' && request.method === 'POST') {
      const body = (await request.json()) as {
        activityId: string;
        date: string;
        durationMinutes: number;
        srpe: number;
        modality: 'strength' | 'aerobic' | 'mixed';
        painFlag?: { location: string; severity: number };
      };
      const audit = await vault.writeWorkoutContext({ ...body, writtenBy: 'web_ui' });
      return jsonResponse({ saved: true, audit }, env);
    }

    // Health Event (Illness / Injury / Travel baseline exclusion)
    if (path === '/api/health-event' && request.method === 'POST') {
      const body = (await request.json()) as {
        eventType: 'illness' | 'injury' | 'travel_jetlag' | 'medication' | 'vaccine';
        startDate: string;
        endDate: string;
        baselineExcluded?: boolean;
        note?: string;
      };
      const res = await vault.writeHealthEvent({
        eventType: body.eventType,
        startDate: body.startDate,
        endDate: body.endDate,
        baselineExcluded: body.baselineExcluded !== false,
        note: body.note,
        writtenBy: 'web_ui',
      });
      return jsonResponse({ saved: true, ...res }, env);
    }

    // Body & Nutrition Pulse
    if (path === '/api/body-pulse' && request.method === 'POST') {
      const body = (await request.json()) as {
        date: string;
        waistCm?: number;
        bodyFatPct?: number;
        proteinHit?: boolean;
        hydrationOk?: boolean;
        creatineActive?: boolean;
      };
      const audit = await vault.writeBodyPulse({ ...body, writtenBy: 'web_ui' });
      return jsonResponse({ saved: true, audit }, env);
    }

    // Mark Unworn Night
    if (path === '/api/mark-unworn' && request.method === 'POST') {
      const body = (await request.json()) as { date: string };
      const audit = await vault.markUnwornNight(body.date, 'web_ui');
      return jsonResponse({ saved: true, audit }, env);
    }

    // Manual Paste-Back AI Review
    if (path === '/api/review' && request.method === 'POST') {
      const body = (await request.json()) as {
        date: string;
        protocol: ExpertProtocolId;
        sourceAgent: AgentSource;
        title: string;
        summary: string;
        actionItems?: string[];
        activeConstraints?: string[];
      };
      const saved = await vault.saveAiReview({
        date: body.date,
        protocol: body.protocol,
        sourceAgent: body.sourceAgent,
        title: body.title,
        summary: body.summary,
        actionItems: body.actionItems ?? [],
        activeConstraints: body.activeConstraints ?? [],
        redFlags: [],
      });
      return jsonResponse({ saved: true, review: saved }, env);
    }

    // N-of-1 Experiment Adherence
    if (path === '/api/experiment/adherence' && request.method === 'POST') {
      const body = (await request.json()) as {
        experimentId?: string;
        adherenceDate: string;
        adhered: 'yes' | 'no' | 'partial';
      };
      const exp = await vault.manageExperiment({
        action: 'log_adherence',
        experimentId: body.experimentId,
        adherenceDate: body.adherenceDate,
        adhered: body.adhered,
        writtenBy: 'web_ui',
      });
      return jsonResponse({ saved: true, experiment: exp }, env);
    }

    // Audit Undo
    const undoMatch = path.match(/^\/api\/audit\/([^/]+)\/undo$/);
    if (undoMatch && request.method === 'POST') {
      const entry = await vault.undoAuditEntry(undoMatch[1]!);
      return jsonResponse({ undone: true, entry }, env);
    }

    // Profile Update
    if (path === '/api/profile' && request.method === 'PUT') {
      const patch = (await request.json()) as Partial<PhysiologyProfile>;
      const profile = await vault.updateProfile(patch, 'web_ui');
      return jsonResponse({ saved: true, profile }, env);
    }

    return jsonResponse({ error: 'Not Found' }, env, 404);
  },

  /** Scheduled Cloudflare Cron Trigger (08:00, 13:00, 22:00 UTC+8) */
  async scheduled(_controller: ScheduledController, env: WorkerEnv): Promise<void> {
    if (!env.GARMIN_PERSONAL_API_KEY) return;
    const kv = new VaultKvStore(env);
    const vault = new GoogleDriveVault(env, kv);
    const garmin = new GarminPersonalApiClient(env.GARMIN_PERSONAL_API_KEY, env.GARMIN_BASE_URL, kv);
    const end = new Date().toISOString().slice(0, 10);
    const startDt = new Date();
    startDt.setUTCDate(startDt.getUTCDate() - 2);
    const start = startDt.toISOString().slice(0, 10);
    const metrics = await garmin.fetchRange(start, end);
    await vault.upsertGarminMetrics(metrics);
  },
};
