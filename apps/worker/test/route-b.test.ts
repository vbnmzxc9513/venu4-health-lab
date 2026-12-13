import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleDriveVault, VersionConflictError, renderMonthlyMarkdown } from '../src/drive.js';
import type { WorkerEnv } from '../src/env.js';
import { GarminPersonalApiClient, computeSleepTiming } from '../src/garmin.js';
import worker from '../src/index.js';
import { VaultKvStore, clearMemoryKvForTests } from '../src/kv.js';
import { sha256Base64Url } from '../src/oauth.js';

describe('Route B: OAuth 2.0 DCR + PKCE S256, Garmin Upgrades, Drive Archives & 409 Conflict', () => {
  afterEach(() => {
    clearMemoryKvForTests();
    vi.restoreAllMocks();
  });

  it('completes full OAuth 2.0 DCR + PKCE S256 flow and enforces 401 WWW-Authenticate on /mcp', async () => {
    const env: WorkerEnv = {
      API_ACCESS_TOKEN: 'owner-secret-token',
      ALLOWED_USER_EMAIL: 'owner@example.com',
    };
    const origin = 'https://venu4-health-lab.workers.dev';

    // 1. Unauthorized /mcp must return 401 with RFC 9728 WWW-Authenticate header
    const unauth = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource');

    // 2. Discovery endpoints
    const prm = await worker.fetch(new Request(`${origin}/.well-known/oauth-protected-resource`), env);
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as { resource: string; authorization_servers: string[] };
    expect(prmJson.resource).toBe(`${origin}/mcp`);

    const asm = await worker.fetch(new Request(`${origin}/.well-known/oauth-authorization-server`), env);
    expect(asm.status).toBe(200);
    const asmJson = (await asm.json()) as { registration_endpoint: string; code_challenge_methods_supported: string[] };
    expect(asmJson.registration_endpoint).toBe(`${origin}/oauth/register`);
    expect(asmJson.code_challenge_methods_supported).toContain('S256');

    // 3. Dynamic Client Registration (RFC 7591)
    const regRes = await worker.fetch(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'ChatGPT MCP Client',
          redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        }),
      }),
      env
    );
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as { client_id: string };
    expect(regJson.client_id).toMatch(/^venu4_cli_/);

    // 4. PKCE S256 Authorization + Fallback Owner Approval Form
    const verifier = 'venu4_pkce_verifier_1234567890_abcdefghijklmnopqrstuvwxyz';
    const challenge = await sha256Base64Url(verifier);
    const authUrl = new URL(`${origin}/oauth/authorize`);
    authUrl.searchParams.set('client_id', regJson.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('state', 'xyz-state');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    const authPage = await worker.fetch(new Request(authUrl.toString()), env);
    expect(authPage.status).toBe(200);
    const html = await authPage.text();
    const pendingMatch = html.match(/name="pending_id" value="([^"]+)"/);
    expect(pendingMatch?.[1]).toBeTruthy();

    const approveForm = new FormData();
    approveForm.set('pending_id', pendingMatch![1]!);
    approveForm.set('owner_token', 'owner-secret-token');
    const approveRes = await worker.fetch(
      new Request(`${origin}/oauth/approve`, { method: 'POST', body: approveForm }),
      env
    );
    expect(approveRes.status).toBe(302);
    const redirectLocation = new URL(approveRes.headers.get('Location')!);
    expect(redirectLocation.searchParams.get('state')).toBe('xyz-state');
    const authCode = redirectLocation.searchParams.get('code')!;
    expect(authCode).toBeTruthy();

    // 5. Reject wrong PKCE verifier (use a second code so valid test still runs cleanly)
    const badTokenRes = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          client_id: regJson.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: 'wrong-verifier',
        }),
      }),
      env
    );
    expect(badTokenRes.status).toBe(400);

    // Re-issue a fresh code to verify successful token exchange & authenticated /mcp call
    const authPage2 = await worker.fetch(new Request(authUrl.toString()), env);
    const pending2 = (await authPage2.text()).match(/name="pending_id" value="([^"]+)"/)![1]!;
    const form2 = new FormData();
    form2.set('pending_id', pending2);
    form2.set('owner_token', 'owner-secret-token');
    const approve2 = await worker.fetch(
      new Request(`${origin}/oauth/approve`, { method: 'POST', body: form2 }),
      env
    );
    const code2 = new URL(approve2.headers.get('Location')!).searchParams.get('code')!;

    const tokRes = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code2,
          client_id: regJson.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: verifier,
        }),
      }),
      env
    );
    expect(tokRes.status).toBe(200);
    const tokJson = (await tokRes.json()) as { access_token: string; token_type: string };
    expect(tokJson.token_type).toBe('Bearer');
    expect(tokJson.access_token).toMatch(/^v4mcp_/);

    // 6. Use OAuth Bearer token to call /mcp tools/list
    const mcpRes = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
      }),
      env
    );
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as { result: { tools: unknown[] } };
    expect(mcpJson.result.tools.length).toBe(12);
  });

  it('computes midnight-wrap-around sleep timing accurately for both ISO strings and epoch ms', () => {
    // 23:30 (-30) -> 07:00 (+420) => mid-sleep = +195 (03:15)
    const isoWrap = computeSleepTiming('2026-12-11T23:30:00', '2026-12-12T07:00:00');
    expect(isoWrap.bedtimeMinFromMidnight).toBe(-30);
    expect(isoWrap.waketimeMinFromMidnight).toBe(420);
    expect(isoWrap.midSleepMinFromMidnight).toBe(195);

    // 00:30 (+30) -> 08:00 (+480) => mid-sleep = +255 (04:15)
    const postMidnight = computeSleepTiming(
      Date.UTC(2026, 11, 12, 0, 30, 0),
      Date.UTC(2026, 11, 12, 8, 0, 0)
    );
    expect(postMidnight.bedtimeMinFromMidnight).toBe(30);
    expect(postMidnight.waketimeMinFromMidnight).toBe(480);
    expect(postMidnight.midSleepMinFromMidnight).toBe(255);
  });

  it('caches Garmin bearer token in KV, retries 429 responses, and runs endpoint diagnostics', async () => {
    let tokenCalls = 0;
    let hrvCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/personal-api-key/token')) {
        tokenCalls += 1;
        return new Response(JSON.stringify({ access_token: 'garmin_bearer_abc' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/hrv-service/')) {
        hrvCalls += 1;
        if (hrvCalls === 1) {
          return new Response('Rate limited', { status: 429, headers: { 'Retry-After': '0' } });
        }
        return new Response(JSON.stringify({ hrvSummaries: [{ calendarDate: '2026-12-11', lastNightAvg: 68 }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, sampleField: 123 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const kv = new VaultKvStore({});
    const client1 = new GarminPersonalApiClient('GCDC_test_key', 'https://personal.connectapi.garmin.com', kv, {
      retryBaseDelayMs: 0,
    });

    const report1 = await client1.diagnose('2026-12-11');
    expect(report1.ok).toBe(true);
    expect(report1.tokenExchanged).toBe(true);
    expect(report1.tokenSource).toBe('fresh_exchange');
    expect(hrvCalls).toBe(2); // Retried after 429
    expect(tokenCalls).toBe(1);

    // Second client instance sharing KV must reuse cached token without hitting Garmin token endpoint again
    const client2 = new GarminPersonalApiClient('GCDC_test_key', 'https://personal.connectapi.garmin.com', kv, {
      retryBaseDelayMs: 0,
    });
    const report2 = await client2.diagnose('2026-12-11');
    expect(report2.tokenSource).toBe('kv_cache');
    expect(tokenCalls).toBe(1);
  });

  it('detects optimistic concurrency version conflict (409) and allows forced resolution', async () => {
    const vault = new GoogleDriveVault({});
    const initial = await vault.computeDashboardBundle();
    const latest = initial.records[initial.records.length - 1]!;
    const initialVersion = latest.hooper?.version ?? 0;

    // Muse updates Hooper first, advancing version
    await vault.writeDailyCheckin({
      morningDate: latest.date,
      hooper: { stress: 6, note: 'Muse 記錄：午間高壓會議' },
      writtenBy: 'muse',
    });

    // Web UI submits with stale expectedVersion -> must throw VersionConflictError
    await expect(
      vault.writeDailyCheckin({
        morningDate: latest.date,
        hooper: { stress: 4 },
        writtenBy: 'web_ui',
        expectedVersion: initialVersion,
      })
    ).rejects.toBeInstanceOf(VersionConflictError);

    // Force overwrite resolves conflict cleanly
    const resolved = await vault.writeDailyCheckin({
      morningDate: latest.date,
      hooper: { stress: 4, note: 'Muse 記錄：午間高壓會議' },
      writtenBy: 'web_ui',
      expectedVersion: initialVersion,
      forceOverwrite: true,
    });
    expect(resolved.record.hooper?.stress).toBe(4);
    expect(resolved.record.hooper?.version).toBe(initialVersion + 2);
  });

  it('renders monthly LLM Markdown archive with summary stats and daily rows', async () => {
    const vault = new GoogleDriveVault({});
    const bundle = await vault.computeDashboardBundle();
    const targetMonth = bundle.records[bundle.records.length - 1]!.date.slice(0, 7);
    const md = renderMonthlyMarkdown(bundle.records, targetMonth);

    expect(md).toContain(`# Venu 4 Health Lab — 月度歷史歸檔 (${targetMonth})`);
    expect(md).toContain('月均 HRV (rMSSD)');
    expect(md).toContain('## 逐日紀錄明細');
    expect(md).toContain(bundle.records[bundle.records.length - 1]!.date);
  });
});
