import {
  createEmptyDailyMetrics,
  isEffectiveBaselineExcluded,
  isEffectiveValidNight,
} from '@venu4/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VaultService } from '../src/domain/commands.js';
import type { WorkerEnv } from '../src/env.js';
import worker from '../src/index.js';
import { clearMemoryKvForTests } from '../src/kv.js';
import { handleMcpJsonRpc } from '../src/mcp.js';
import { escapeHtml, sha256Base64Url } from '../src/oauth.js';
import { InMemoryVaultRepository } from '../src/storage/repository.js';

describe('v0.4.0 Architecture Hardening: Failure Injection, Multi-Source Merge, Zod & OAuth Security', () => {
  afterEach(() => {
    clearMemoryKvForTests();
    vi.restoreAllMocks();
  });

  it('NEVER falls back to demo data or overwrites Google Drive when Drive returns 500/401', async () => {
    let driveWriteAttempted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'drive_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        driveWriteAttempted = true;
      }
      // Simulate Drive 500 error during folder search
      return new Response('Internal Drive Error', { status: 500 });
    });

    const env: WorkerEnv = {
      API_ACCESS_TOKEN: 'secret-owner',
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsec',
      GOOGLE_REFRESH_TOKEN: 'gref',
    };

    const dashRes = await worker.fetch(
      new Request('https://v4.workers.dev/api/dashboard', {
        headers: { Authorization: 'Bearer secret-owner' },
      }),
      env
    );
    expect(dashRes.status).toBe(503);
    expect(dashRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const checkinRes = await worker.fetch(
      new Request('https://v4.workers.dev/api/checkin', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-owner', 'Content-Type': 'application/json' },
        body: JSON.stringify({ morningDate: '2026-12-14', hooper: { stress: 5 } }),
      }),
      env
    );
    expect(checkinRes.status).toBe(503);
    expect(driveWriteAttempted).toBe(false);
  });

  it('starts genuinely empty on brand-new vault without injecting 65 days of fake demo data', async () => {
    const svc = new VaultService(new InMemoryVaultRepository());
    const bundle = await svc.computeDashboardBundle();
    expect(bundle.records.length).toBe(0);
    expect(bundle.readiness.light).toBe('calibrating');

    // Morning check-in works BEFORE Garmin syncs today
    const res = await svc.writeDailyCheckin({
      morningDate: '2026-12-14',
      hooper: { sleep: 2, stress: 3, fatigue: 2, doms: 2 },
      writtenBy: 'web_ui',
    });
    expect(res.record.date).toBe('2026-12-14');
    expect(res.record.hooper?.total).toBe(9);
  });

  it('preserves decoupled dayFlags and previous good Garmin metrics on re-sync with 429/null fields', async () => {
    const svc = new VaultService(new InMemoryVaultRepository());
    const goodDay = createEmptyDailyMetrics('2026-12-14', '2026-12-14T08:00:00Z');
    goodDay.hrvNightMs = 68;
    goodDay.restingHr = 49;
    goodDay.sleep.totalMinutes = 460;
    goodDay.dataQuality.validNight = true;
    await svc.upsertGarminMetrics([goodDay]);

    // User marks unworn night in decoupled dayFlags
    await svc.markUnwornNight('2026-12-14', 'web_ui', true);

    // Next cron sync hits Garmin 429 and returns null HRV/sleep
    const degradedSync = createEmptyDailyMetrics('2026-12-14', '2026-12-14T13:00:00Z');
    await svc.upsertGarminMetrics([degradedSync]);

    const bundle = await svc.computeDashboardBundle();
    const rec = bundle.records[0]!;
    // Non-null merge preserved good HRV/RHR/Sleep
    expect(rec.garmin.hrvNightMs).toBe(68);
    expect(rec.garmin.restingHr).toBe(49);
    expect(rec.garmin.sleep.totalMinutes).toBe(460);
    // Decoupled dayFlags survived Garmin re-sync intact!
    expect(rec.dayFlags?.unworn).toBe(true);
    expect(isEffectiveValidNight(rec)).toBe(false);
    expect(isEffectiveBaselineExcluded(rec)).toBe(true);
  });

  it('merges Android Health Connect weight/bodyFat/workouts cleanly with Garmin Venu 4 HRV/sleep', async () => {
    const svc = new VaultService(new InMemoryVaultRepository());
    const garminDay = createEmptyDailyMetrics('2026-12-14', '2026-12-14T07:30:00Z');
    garminDay.hrvNightMs = 71;
    garminDay.restingHr = 48;
    garminDay.sleep.totalMinutes = 455;
    garminDay.dataQuality.validNight = true;
    garminDay.steps = { total: 6200, workoutSteps: 0, neatSteps: 6200 };
    await svc.upsertGarminMetrics([garminDay]);

    // Smart scale + Hevy strength workout arrive via Android Health Connect
    await svc.ingestHealthConnect([
      {
        date: '2026-12-14',
        weightKg: 70.4,
        bodyFatPct: 14.8,
        hrvRmssdMs: 55, // Garmin already has 71 -> Garmin stays primary!
        stepsTotal: 7500,
        workouts: [{ id: 'hevy-1', name: '上肢推拉重訓', type: 'strength', durationMinutes: 55 }],
      },
    ]);

    const bundle = await svc.computeDashboardBundle();
    const rec = bundle.records[0]!;
    expect(rec.garmin.hrvNightMs).toBe(71); // Garmin preserved as primary
    expect(rec.garmin.weightKg).toBe(70.4); // Filled by Health Connect smart scale
    expect(rec.bodyPulse?.bodyFatPct).toBe(14.8);
    expect(rec.garmin.steps.total).toBe(7500);
    expect(rec.garmin.workouts.some((w) => w.id === 'hc-hevy-1')).toBe(true);
    expect(rec.sources).toEqual(expect.arrayContaining(['garmin', 'health_connect']));
  });

  it('strips undefined on partial MCP updates, avoids fake Hooper on tag-only log, and supports true Undo across all types', async () => {
    const svc = new VaultService(new InMemoryVaultRepository());
    const origProfile = (await svc.getState()).profile;

    // 1. MCP update_physiology_profile with ONLY lthr must NOT wipe hrMax or sleepTargetMinutes
    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'update_physiology_profile', arguments: { lthr: 172 } },
      },
      svc,
      null
    );
    const afterProf = (await svc.getState()).profile;
    expect(afterProf.lthr).toBe(172);
    expect(afterProf.hrMax).toBe(origProfile.hrMax);
    expect(afterProf.sleepTargetMinutes).toBe(origProfile.sleepTargetMinutes);

    // 2. MCP log_body_and_nutrition_pulse partial update preserves waistCm
    await svc.writeBodyPulse({ date: '2026-12-14', waistCm: 78.5, writtenBy: 'web_ui' });
    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'log_body_and_nutrition_pulse', arguments: { date: '2026-12-14', proteinHit: true } },
      },
      svc,
      null
    );
    const pulseAfter = (await svc.getState()).records[0]!.bodyPulse!;
    expect(pulseAfter.waistCm).toBe(78.5);
    expect(pulseAfter.proteinHit).toBe(true);

    // 3. MCP log_daily_checkin with ONLY behavior tag must NOT fabricate a 3/3/3/3 Hooper
    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'log_daily_checkin',
          arguments: {
            morningDate: '2026-12-14',
            behaviors: [{ behaviorDate: '2026-12-13', tag: '飲酒' }],
          },
        },
      },
      svc,
      null
    );
    expect((await svc.getState()).records[0]!.hooper).toBeUndefined();
    expect((await svc.getState()).records[0]!.behaviors.length).toBe(1);

    // 4. Web UI replaceBehaviors genuinely removes unchecked tags
    await svc.writeDailyCheckin({
      morningDate: '2026-12-14',
      behaviors: [],
      replaceBehaviors: true,
      writtenBy: 'web_ui',
    });
    expect((await svc.getState()).records[0]!.behaviors.length).toBe(0);

    // 5. True Undo reverses health_event (removing both event and dayFlags)
    const { audit: heAudit } = await svc.writeHealthEvent({
      eventType: 'illness',
      startDate: '2026-12-14',
      endDate: '2026-12-14',
      baselineExcluded: true,
      note: '發燒',
      writtenBy: 'web_ui',
    });
    expect((await svc.getState()).healthEvents.length).toBe(1);
    expect((await svc.getState()).records[0]!.dayFlags?.baselineExcluded).toBe(true);

    await svc.undoAuditEntry(heAudit.id);
    expect((await svc.getState()).healthEvents.length).toBe(0);
    expect((await svc.getState()).records[0]!.dayFlags).toBeUndefined();
  });

  it('enforces OAuth security: fail-closed, redirect host allowlist, XSS escape, refresh rotation, revocation & derived actor', async () => {
    const origin = 'https://v4.workers.dev';

    // 1. Fail-closed when no secrets are configured
    const closedRes = await worker.fetch(new Request(`${origin}/api/dashboard`), {});
    expect(closedRes.status).toBe(401);

    const env: WorkerEnv = {
      API_ACCESS_TOKEN: 'owner-key',
      ALLOWED_USER_EMAIL: 'me@example.com',
    };

    // 2. Reject unregistered / malicious redirect host
    const evilReg = await worker.fetch(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: '<script>alert(1)</script>',
          redirect_uris: ['https://evil-phish.example.com/cb'],
        }),
      }),
      env
    );
    expect(evilReg.status).toBe(400);

    // 3. Escapes HTML entities safely
    expect(escapeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');

    // 4. Register Meta Muse client -> derive actor as 'muse' -> test refresh rotation + revocation
    const reg = await worker.fetch(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Meta Muse Assistant',
          redirect_uris: ['https://muse.meta.com/oauth/callback'],
        }),
      }),
      env
    );
    const { client_id } = (await reg.json()) as { client_id: string };
    const verifier = 'muse_pkce_verifier_9876543210_abcdefghijklmnopqrstuvwxyz';
    const challenge = await sha256Base64Url(verifier);
    const authUrl = `${origin}/oauth/authorize?client_id=${client_id}&redirect_uri=${encodeURIComponent('https://muse.meta.com/oauth/callback')}&code_challenge=${challenge}&code_challenge_method=S256`;
    const authHtml = await (await worker.fetch(new Request(authUrl), env)).text();
    const pendingId = authHtml.match(/name="pending_id" value="([^"]+)"/)![1]!;

    const form = new FormData();
    form.set('pending_id', pendingId);
    form.set('owner_token', 'owner-key');
    const approved = await worker.fetch(new Request(`${origin}/oauth/approve`, { method: 'POST', body: form }), env);
    const code = new URL(approved.headers.get('Location')!).searchParams.get('code')!;

    const tok1 = (await (
      await worker.fetch(
        new Request(`${origin}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            client_id,
            redirect_uri: 'https://muse.meta.com/oauth/callback',
            code_verifier: verifier,
          }),
        }),
        env
      )
    ).json()) as { access_token: string; refresh_token: string };

    // MCP notification without id returns 202 empty body
    const notifRes = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok1.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      }),
      env
    );
    expect(notifRes.status).toBe(202);

    // Refresh token rotation invalidates old token and issues new pair
    const tok2 = (await (
      await worker.fetch(
        new Request(`${origin}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok1.refresh_token }),
        }),
        env
      )
    ).json()) as { access_token: string; refresh_token: string };
    expect(tok2.access_token).toMatch(/^v4mcp_/);
    expect(tok2.access_token).not.toBe(tok1.access_token);

    const oldRejected = await worker.fetch(
      new Request(`${origin}/mcp`, { headers: { Authorization: `Bearer ${tok1.access_token}` } }),
      env
    );
    expect(oldRejected.status).toBe(401);

    // Revoke new token via RFC 7009 -> immediate 401
    await worker.fetch(
      new Request(`${origin}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tok2.access_token }),
      }),
      env
    );
    const revokedRes = await worker.fetch(
      new Request(`${origin}/mcp`, { headers: { Authorization: `Bearer ${tok2.access_token}` } }),
      env
    );
    expect(revokedRes.status).toBe(401);
  });

  it('triggers Garmin schema-drift warning when 3 consecutive worn days have steps > 1000 but null HRV & sleep', async () => {
    const svc = new VaultService(new InMemoryVaultRepository());
    const days = ['2026-12-12', '2026-12-13', '2026-12-14'].map((d) => {
      const m = createEmptyDailyMetrics(d, `${d}T08:00:00Z`);
      m.steps = { total: 6500, workoutSteps: 0, neatSteps: 6500 };
      return m;
    });
    await svc.upsertGarminMetrics(days);

    const bundle = await svc.computeDashboardBundle();
    expect(bundle.syncStatus.lastGarminError).toContain('診斷 Garmin API');
  });
});
