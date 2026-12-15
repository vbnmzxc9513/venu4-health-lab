import { generateDemoDataset } from '@venu4/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleDriveVault, VersionConflictError, renderMonthlyMarkdown } from '../src/drive.js';
import type { WorkerEnv } from '../src/env.js';
import { GarminPersonalApiClient, computeSleepTiming } from '../src/garmin.js';
import worker from '../src/index.js';
import { VaultKvStore, clearMemoryKvForTests } from '../src/kv.js';
import { sha256Base64Url } from '../src/oauth.js';
import { migrateVaultState } from '../src/storage/types.js';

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

    const prm = await worker.fetch(new Request(`${origin}/.well-known/oauth-protected-resource`), env);
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as { resource: string };
    expect(prmJson.resource).toBe(`${origin}/mcp`);

    const asm = await worker.fetch(new Request(`${origin}/.well-known/oauth-authorization-server`), env);
    expect(asm.status).toBe(200);
    const asmJson = (await asm.json()) as {
      registration_endpoint: string;
      revocation_endpoint: string;
      grant_types_supported: string[];
      code_challenge_methods_supported: string[];
    };
    expect(asmJson.registration_endpoint).toBe(`${origin}/oauth/register`);
    expect(asmJson.revocation_endpoint).toBe(`${origin}/oauth/revoke`);
    expect(asmJson.grant_types_supported).toContain('refresh_token');
    expect(asmJson.code_challenge_methods_supported).toContain('S256');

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
    expect(authPage.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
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

    // Reject wrong PKCE verifier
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

    // Issue fresh code -> exchange for access + refresh token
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
    const tokJson = (await tokRes.json()) as { access_token: string; refresh_token: string; token_type: string };
    expect(tokJson.token_type).toBe('Bearer');
    expect(tokJson.access_token).toMatch(/^v4mcp_/);
    expect(tokJson.refresh_token).toMatch(/^v4ref_/);

    // Authenticated /mcp tools/list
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
    expect(mcpJson.result.tools.length).toBeGreaterThanOrEqual(12);
  });

  it('computes midnight-wrap-around sleep timing accurately for both ISO strings and epoch ms', () => {
    const isoWrap = computeSleepTiming('2026-12-11T23:30:00', '2026-12-12T07:00:00');
    expect(isoWrap.bedtimeMinFromMidnight).toBe(-30);
    expect(isoWrap.waketimeMinFromMidnight).toBe(420);
    expect(isoWrap.midSleepMinFromMidnight).toBe(195);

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
    expect(hrvCalls).toBeGreaterThanOrEqual(2);
    expect(report1.parsedPreview?.hrvNightMs).toBe(68);
    expect(tokenCalls).toBe(1);

    const client2 = new GarminPersonalApiClient('GCDC_test_key', 'https://personal.connectapi.garmin.com', kv, {
      retryBaseDelayMs: 0,
    });
    const report2 = await client2.diagnose('2026-12-11');
    expect(report2.tokenSource).toBe('kv_cache');
    expect(tokenCalls).toBe(1);
  });

  it('detects optimistic concurrency version conflict (409) and allows forced resolution', async () => {
    const seed = migrateVaultState(generateDemoDataset(65), 'memory_local');
    const vault = new GoogleDriveVault({}, undefined, seed);
    const initial = await vault.computeDashboardBundle();
    const latest = initial.records[initial.records.length - 1]!;
    const initialVersion = latest.hooper?.version ?? 0;

    await vault.writeDailyCheckin({
      morningDate: latest.date,
      hooper: { stress: 6, note: 'Muse 記錄：午間高壓會議' },
      writtenBy: 'muse',
    });

    await expect(
      vault.writeDailyCheckin({
        morningDate: latest.date,
        hooper: { stress: 4 },
        writtenBy: 'web_ui',
        expectedVersion: initialVersion,
      })
    ).rejects.toBeInstanceOf(VersionConflictError);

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
    const seed = migrateVaultState(generateDemoDataset(65), 'memory_local');
    const vault = new GoogleDriveVault({}, undefined, seed);
    const bundle = await vault.computeDashboardBundle();
    const targetMonth = bundle.records[bundle.records.length - 1]!.date.slice(0, 7);
    const md = renderMonthlyMarkdown(bundle.records, targetMonth);

    expect(md).toContain(`# Venu 4 Health Lab — 月度歷史歸檔 (${targetMonth})`);
    expect(md).toContain('月均 HRV (rMSSD)');
    expect(md).toContain('## 逐日紀錄明細');
    expect(md).toContain(bundle.records[bundle.records.length - 1]!.date);
  });

  it('v0.10.0: completes 1-tap App Google Sign-In (PKCE S256 -> venu4coach://auth) and auto-enables Drive backup in KV', async () => {
    const origin = 'https://venu4-health.example.workers.dev';
    const env = {
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      ALLOWED_USER_EMAIL: 'owner@example.com',
      API_ACCESS_TOKEN: 'owner-static-secret',
    };

    const verifier = 'app-pkce-verifier-9876543210-abcdef';
    const challenge = await sha256Base64Url(verifier);

    // 1. Disallowed return URL is rejected
    const badStart = await worker.fetch(
      new Request(
        `${origin}/auth/google/start?redirect_uri=${encodeURIComponent('https://evil.example/steal')}&code_challenge=${challenge}&code_challenge_method=S256&state=s0`
      ),
      env
    );
    expect(badStart.status).toBe(400);

    // 2. Valid native Android deep-link start redirects to Google OAuth with drive.file offline scope
    const startRes = await worker.fetch(
      new Request(
        `${origin}/auth/google/start?redirect_uri=${encodeURIComponent('venu4coach://auth')}&code_challenge=${challenge}&code_challenge_method=S256&state=state_app_1`
      ),
      env
    );
    expect(startRes.status).toBe(302);
    const googleUrl = new URL(startRes.headers.get('Location')!);
    expect(googleUrl.origin).toBe('https://accounts.google.com');
    expect(googleUrl.searchParams.get('redirect_uri')).toBe(`${origin}/oauth/google-callback`);
    expect(googleUrl.searchParams.get('scope')).toContain('drive.file');
    expect(googleUrl.searchParams.get('access_type')).toBe('offline');
    const pendingState = googleUrl.searchParams.get('state')!;
    expect(pendingState).toBeTruthy();

    // 3. Google callback exchanges code, verifies owner email, saves Drive refresh_token in KV, and returns venu4coach://auth HTML
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(
          JSON.stringify({ access_token: 'g_acc_123', refresh_token: 'g_drive_refresh_xyz' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('googleapis.com/oauth2/v3/userinfo')) {
        return new Response(
          JSON.stringify({ email: 'owner@example.com', email_verified: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const cbRes = await worker.fetch(
      new Request(`${origin}/oauth/google-callback?code=google_code_abc&state=${pendingState}`),
      env
    );
    expect(cbRes.status).toBe(200);
    const htmlBody = await cbRes.text();
    const match = htmlBody.match(/venu4coach:\/\/auth\?[^"&]+(?:&amp;[^"&]+)*/);
    expect(match).not.toBeNull();
    const callbackUrl = new URL(match![0].replace(/&amp;/g, '&'));
    expect(callbackUrl.searchParams.get('state')).toBe('state_app_1');
    expect(callbackUrl.searchParams.get('drive_linked')).toBe('1');
    const appCode = callbackUrl.searchParams.get('code')!;
    expect(appCode).toBeTruthy();

    // 4. App exchanges PKCE code for rotating Bearer + Refresh tokens
    const tokRes = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: 'venu4_mobile_app',
          redirect_uri: 'venu4coach://auth',
          code: appCode,
          code_verifier: verifier,
        }),
      }),
      env
    );
    expect(tokRes.status).toBe(200);
    const tokJson = (await tokRes.json()) as {
      access_token: string;
      refresh_token: string;
      user_email: string;
    };
    expect(tokJson.access_token).toMatch(/^v4mcp_/);
    expect(tokJson.refresh_token).toMatch(/^v4ref_/);
    expect(tokJson.user_email).toBe('owner@example.com');

    // 5. Health endpoint automatically reports driveConfigured: true from KV without GOOGLE_REFRESH_TOKEN env
    const healthRes = await worker.fetch(new Request(`${origin}/api/health`), env);
    const healthJson = (await healthRes.json()) as {
      driveConfigured: boolean;
      googleLoginConfigured: boolean;
    };
    expect(healthJson.googleLoginConfigured).toBe(true);
    expect(healthJson.driveConfigured).toBe(true);
  });

  it('v0.11.1: completes Gemini Connected Apps MCP OAuth with CSP-safe consent redirect (no form-action 302 block) and MCP tool annotations', async () => {
    const origin = 'https://venu4-health.example.workers.dev';
    const env: WorkerEnv = {
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      ALLOWED_USER_EMAIL: 'owner@example.com',
      API_ACCESS_TOKEN: 'owner-static-secret',
    };
    const geminiRedirect =
      'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test123';

    // 1. DCR with Google Gemini redirect URIs
    const regRes = await worker.fetch(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Google',
          redirect_uris: [
            geminiRedirect,
            'https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-test123',
          ],
        }),
      }),
      env
    );
    expect(regRes.status).toBe(201);
    const { client_id } = (await regRes.json()) as { client_id: string };

    // 2. Authorize -> redirects to Google OAuth
    const verifier = 'gemini-mcp-pkce-verifier-0123456789-abcdefghij';
    const challenge = await sha256Base64Url(verifier);
    const authUrl = new URL(`${origin}/oauth/authorize`);
    authUrl.searchParams.set('client_id', client_id);
    authUrl.searchParams.set('redirect_uri', geminiRedirect);
    authUrl.searchParams.set('state', 'gemini-state-xyz');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    const authRes = await worker.fetch(new Request(authUrl.toString()), env);
    expect(authRes.status).toBe(302);
    const googleUrl = new URL(authRes.headers.get('Location')!);
    const pendingState = googleUrl.searchParams.get('state')!;

    // 3. Google callback -> renders consent screen
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g_acc_gemini' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('googleapis.com/oauth2/v3/userinfo')) {
        return new Response(JSON.stringify({ email: 'owner@example.com', email_verified: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const cbRes = await worker.fetch(
      new Request(`${origin}/oauth/google-callback?code=g_code_1&state=${pendingState}`),
      env
    );
    expect(cbRes.status).toBe(200);
    const consentHtml = await cbRes.text();
    const consentId = consentHtml.match(/name="consent_id" value="([^"]+)"/)![1]!;

    // 4. Consent confirm POST returns 200 OK HTML meta-refresh (never blocked by Chromium form-action 'self')
    const confirmForm = new FormData();
    confirmForm.set('consent_id', consentId);
    confirmForm.set('decision', 'allow');
    const confirmRes = await worker.fetch(
      new Request(`${origin}/oauth/consent-confirm`, { method: 'POST', body: confirmForm }),
      env
    );
    expect(confirmRes.status).toBe(200);
    const confirmHtml = await confirmRes.text();
    const metaMatch = confirmHtml.match(/content="0;url=([^"]+)"/);
    expect(metaMatch).not.toBeNull();
    const returnUrl = new URL(metaMatch![1]!.replace(/&amp;/g, '&'));
    expect(returnUrl.origin).toBe('https://oauth-redirect.googleusercontent.com');
    expect(returnUrl.searchParams.get('state')).toBe('gemini-state-xyz');
    const authCode = returnUrl.searchParams.get('code')!;
    expect(authCode).toBeTruthy();

    // 5. Token exchange -> MCP initialize + tools/list with annotations
    const tokRes = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          client_id,
          redirect_uri: geminiRedirect,
          code_verifier: verifier,
        }),
      }),
      env
    );
    expect(tokRes.status).toBe(200);
    const { access_token } = (await tokRes.json()) as { access_token: string };

    const listRes = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      }),
      env
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string; annotations?: { readOnlyHint: boolean; destructiveHint: boolean } }> };
    };
    const briefingTool = listJson.result.tools.find((t) => t.name === 'get_today_briefing');
    expect(briefingTool?.annotations?.readOnlyHint).toBe(true);
    expect(briefingTool?.annotations?.destructiveHint).toBe(false);
  });
});
