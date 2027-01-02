import {
  createEmptyDailyMetrics,
  generateDemoDataset,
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

  it('v0.6.0: parses Garmin badminton/running/strength telemetry and logs racket & strength metadata via MCP', async () => {
    const { GarminPersonalApiClient } = await import('../src/garmin.js');
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/personal-api-key/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/activitylist-service/')) {
        return new Response(
          JSON.stringify([
            {
              activityId: 901,
              activityName: '晚間羽球雙打',
              startTimeLocal: '2026-12-13 19:30:00',
              activityType: { typeKey: 'badminton' },
              duration: 5400,
              averageHR: 152,
              maxHR: 179,
              anaerobicTrainingEffect: 3.3,
              hrTimeInZone_1: 300,
              hrTimeInZone_2: 1200,
              hrTimeInZone_3: 1800,
              hrTimeInZone_4: 1500,
              hrTimeInZone_5: 600,
            },
            {
              activityId: 902,
              activityName: '輕鬆慢跑',
              startTimeLocal: '2026-12-14 07:00:00',
              activityType: { typeKey: 'running' },
              duration: 2400,
              distance: 7500,
              averageHR: 144,
              aerobicTrainingEffect: 3.1,
            },
            {
              activityId: 903,
              activityName: '下肢肌力重訓',
              startTimeLocal: '2026-12-14 18:00:00',
              activityType: { typeKey: 'strength_training' },
              duration: 3300,
              averageHR: 118,
              totalSets: 18,
              totalReps: 144,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = new GarminPersonalApiClient('test-key', 'https://garmin.mock', undefined, {
        retryBaseDelayMs: 0,
      });
      const fetched = await client.fetchRangeDetailed('2026-12-13', '2026-12-14');
      const d13 = fetched.metrics.find((m) => m.date === '2026-12-13')!;
      const d14 = fetched.metrics.find((m) => m.date === '2026-12-14')!;

      const badminton = d13.workouts.find((w) => w.id === '901')!;
      expect(badminton.type).toBe('badminton');
      expect(badminton.isAerobicEndurance).toBe(false);
      expect(badminton.anaerobicTe).toBe(3.3);

      const run = d14.workouts.find((w) => w.id === '902')!;
      expect(run.type).toBe('running');
      expect(run.isAerobicEndurance).toBe(true);
      expect(run.distanceMeters).toBe(7500);
      expect(run.avgPaceSecPerKm).toBe(320); // 2400s / 7.5km = 320 s/km (5:20/km)
      expect(run.aerobicTe).toBe(3.1);

      const str = d14.workouts.find((w) => w.id === '903')!;
      expect(str.type).toBe('strength');
      expect(str.isAerobicEndurance).toBe(false);
      expect(str.totalSets).toBe(18);
      expect(str.totalReps).toBe(144);

      const svc = new VaultService(new InMemoryVaultRepository());
      await svc.upsertGarminMetrics(fetched.metrics);

      // Log badminton sRPE (modality=racket) & strength sRPE with muscleGroups/RIR/totalSets via MCP
      await handleMcpJsonRpc(
        {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: {
            name: 'log_workout_context',
            arguments: {
              activityId: '901',
              date: '2026-12-13',
              durationMinutes: 90,
              srpe: 8,
              modality: 'racket',
            },
          },
        },
        svc,
        null
      );

      await handleMcpJsonRpc(
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: {
            name: 'log_workout_context',
            arguments: {
              activityId: '903',
              date: '2026-12-14',
              durationMinutes: 55,
              srpe: 7,
              modality: 'strength',
              muscleGroups: ['下肢', '核心'],
              rir: 2,
              totalSets: 20,
            },
          },
        },
        svc,
        null
      );

      const briefing = await handleMcpJsonRpc(
        {
          jsonrpc: '2.0',
          id: 12,
          method: 'tools/call',
          params: { name: 'get_today_briefing', arguments: {} },
        },
        svc,
        null
      );
      const text = (briefing.body as { result: { content: Array<{ text: string }> } }).result
        .content[0]!.text;
      const parsed = JSON.parse(text) as {
        sportBreakdown: {
          running: { sessions: number; totalDistanceKm: number; efficiencyFactor: number };
          badminton: { sessions: number; highIntensityZ45Minutes: number; srpeTotalAu: number };
          strength: { sessions: number; avgRir: number; recentMuscleGroups72h: string[] };
          pendingSrpeWorkouts: Array<{ activityId: string }>;
          lowerBodyOverlapWarning: string | null;
        };
      };

      expect(parsed.sportBreakdown.running.sessions).toBe(1);
      expect(parsed.sportBreakdown.running.totalDistanceKm).toBe(7.5);
      expect(parsed.sportBreakdown.running.efficiencyFactor).toBeGreaterThan(1.0);
      expect(parsed.sportBreakdown.badminton.sessions).toBe(1);
      expect(parsed.sportBreakdown.badminton.highIntensityZ45Minutes).toBe(35);
      expect(parsed.sportBreakdown.badminton.srpeTotalAu).toBe(720);
      expect(parsed.sportBreakdown.strength.sessions).toBe(1);
      expect(parsed.sportBreakdown.strength.avgRir).toBe(2);
      expect(parsed.sportBreakdown.strength.recentMuscleGroups72h).toEqual(
        expect.arrayContaining(['下肢', '核心'])
      );
      // Run 902 has no sRPE yet -> flagged in pendingSrpeWorkouts
      expect(parsed.sportBreakdown.pendingSrpeWorkouts.map((w) => w.activityId)).toEqual(['902']);
      // Lower-body strength + badminton/running within 72h -> warning triggers
      expect(parsed.sportBreakdown.lowerBodyOverlapWarning).toContain('下肢重訓');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('v0.12.1: parses Garmin Personal API /weight-service/weight/range/ body fat, muscle mass, BMI & previousDateWeight', async () => {
    const { GarminPersonalApiClient } = await import('../src/garmin.js');
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/personal-api-key/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/weight-service/weight/range/')) {
        return new Response(
          JSON.stringify({
            dailyWeightSummaries: [
              {
                summaryDate: '2026-12-15',
                latestWeight: {
                  calendarDate: '2026-12-15',
                  weight: 71200,
                  bodyFat: 18.4,
                  bmi: 22.9,
                  muscleMass: 33400,
                  bodyWater: 59.6,
                  boneMass: 3100,
                  visceralFat: 6,
                  metabolicAge: 28,
                },
              },
            ],
            previousDateWeight: {
              calendarDate: '2026-12-01',
              weight: 71800,
              bodyFat: 18.9,
              bmi: 23.1,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = new GarminPersonalApiClient('test-key', 'https://garmin.mock', undefined, {
        retryBaseDelayMs: 0,
      });
      const fetched = await client.fetchRangeDetailed('2026-12-14', '2026-12-15');
      const d15 = fetched.metrics.find((m) => m.date === '2026-12-15')!;
      const hist = fetched.metrics.find((m) => m.date === '2026-12-01')!;

      expect(d15.weightKg).toBe(71.2);
      expect(d15.bodyFatPct).toBe(18.4);
      expect(d15.bodyComposition?.bmi).toBe(22.9);
      expect(d15.bodyComposition?.muscleMassKg).toBe(33.4);
      expect(d15.bodyComposition?.bodyWaterPct).toBe(59.6);
      expect(hist.weightKg).toBe(71.8);
      expect(hist.bodyFatPct).toBe(18.9);

      const svc = new VaultService(new InMemoryVaultRepository());
      await svc.upsertGarminMetrics(fetched.metrics);
      const bundle = await svc.computeDashboardBundle();
      expect(bundle.body.latestWeightKg).toBe(71.2);
      expect(bundle.body.latestBodyFatPct).toBe(18.4);
      expect(bundle.body.latestBodyFatDate).toBe('2026-12-15');
      expect(bundle.body.latestMuscleMassKg).toBe(33.4);
      expect(bundle.body.latestBodyWaterPct).toBe(59.6);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('v0.13.1: extracts live bodyBattery.current + timestamp and updates across intraday syncs', async () => {
    const { extractBodyBatterySeriesStats, GarminPersonalApiClient } = await import('../src/garmin.js');
    const stats = extractBodyBatterySeriesStats({
      bodyBatteryValuesArray: [
        [1797552000000, 94],
        [1797573600000, 68],
        [1797595200000, 46],
        [1797595380000, null],
      ],
    });
    expect(stats.latestVal).toBe(46);
    expect(stats.latestTsMs).toBe(1797595200000);
    expect(stats.maxVal).toBe(94);
    expect(stats.minVal).toBe(46);

    const origFetch = globalThis.fetch;
    let phase = 1;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/personal-api-key/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/usersummary-service/usersummary/daily')) {
        return new Response(
          JSON.stringify({
            bodyBatteryAtWakeTime: 94,
            bodyBatteryHighestValue: 95,
            bodyBatteryLowestValue: 25,
            bodyBatteryChargedValue: 73,
            bodyBatteryDrainedValue: phase === 1 ? 30 : 52,
            bodyBatteryMostRecentValue: phase === 1 ? 68 : 44,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/wellness-service/wellness/bodyBattery/reports/daily')) {
        return new Response(
          JSON.stringify([
            {
              date: '2026-12-18',
              charged: 73,
              drained: phase === 1 ? 30 : 52,
              bodyBatteryValuesArray:
                phase === 1
                  ? [
                      [1797552000000, 94],
                      [1797573600000, 68],
                    ]
                  : [
                      [1797552000000, 94],
                      [1797573600000, 68],
                      [1797595200000, 44],
                    ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = new GarminPersonalApiClient('test-key', 'https://garmin.mock', undefined, {
        retryBaseDelayMs: 0,
      });
      const svc = new VaultService(new InMemoryVaultRepository());

      const morning = await client.fetchRangeDetailed('2026-12-18', '2026-12-18');
      await svc.upsertGarminMetrics(morning.metrics);
      const b1 = await svc.computeDashboardBundle();
      expect(b1.records[0]!.garmin.bodyBattery.wake).toBe(94);
      expect(b1.records[0]!.garmin.bodyBattery.current).toBe(68);
      expect(b1.records[0]!.garmin.bodyBattery.currentAt).toBe(new Date(1797573600000).toISOString());

      phase = 2;
      const evening = await client.fetchRangeDetailed('2026-12-18', '2026-12-18');
      await svc.upsertGarminMetrics(evening.metrics);
      const b2 = await svc.computeDashboardBundle();
      expect(b2.records[0]!.garmin.bodyBattery.wake).toBe(94);
      expect(b2.records[0]!.garmin.bodyBattery.current).toBe(44);
      expect(b2.records[0]!.garmin.bodyBattery.drained).toBe(52);
      expect(b2.records[0]!.garmin.bodyBattery.currentAt).toBe(new Date(1797595200000).toISOString());
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('v0.15.0: parseGarminActivity converts Venu 4 units safely and extracts exercise sets', async () => {
    const { parseGarminActivity } = await import('../src/garmin.js');
    const run = parseGarminActivity({
      activityId: 99001,
      activityName: '河濱晨跑',
      startTimeLocal: '2026-12-10 06:30:00',
      activityType: { typeKey: 'running' },
      duration: 2400,
      movingDuration: 2340,
      distance: 8000,
      averageHR: 148,
      maxHR: 168,
      calories: 510,
      averageSpeed: 3.3333, // m/s -> ~12.0 km/h
      maxSpeed: 4.5, // m/s -> 16.2 km/h
      elevationGain: 42,
      elevationLoss: 40,
      averageRunningCadenceInStepsPerMinute: 89, // single-foot -> doubled to 178 spm
      avgStrideLength: 1.12, // meters -> 112 cm
      avgPower: 265,
      avgGroundContactTime: 242,
      avgVerticalOscillation: 82, // mm -> 8.2 cm
      activityTrainingLoad: 96,
      differenceBodyBattery: -18,
      waterEstimated: 420,
      locationName: 'Taipei',
      hrTimeInZone_1: 180,
      hrTimeInZone_2: 1440,
      hrTimeInZone_3: 600,
      hrTimeInZone_4: 180,
      hrTimeInZone_5: 0,
    });
    expect(run).not.toBeNull();
    expect(run!.rawActivityType).toBe('running');
    expect(run!.avgSpeedKmh).toBeCloseTo(12.0, 1);
    expect(run!.maxSpeedKmh).toBeCloseTo(16.2, 1);
    expect(run!.avgCadence).toBe(178);
    expect(run!.avgStrideLengthCm).toBe(112);
    expect(run!.avgPowerW).toBe(265);
    expect(run!.avgGroundContactTimeMs).toBe(242);
    expect(run!.avgVerticalOscillationCm).toBeCloseTo(8.2, 1);
    expect(run!.activityTrainingLoad).toBe(96);
    expect(run!.bodyBatteryDelta).toBe(-18);
    expect(run!.waterEstimatedMl).toBe(420);
    expect(run!.locationName).toBe('Taipei');

    const strength = parseGarminActivity({
      activityId: 99002,
      activityName: '下肢力量',
      startTimeLocal: '2026-12-11 19:00:00',
      activityType: { typeKey: 'strength_training' },
      duration: 3000,
      averageHR: 118,
      maxHR: 145,
      calories: 320,
      summarizedExerciseSets: [
        { category: 'SQUAT', subCategory: 'BARBELL_BACK_SQUAT', sets: 4, reps: 24, maxWeight: 100000, volume: 2160000 },
      ],
    });
    expect(strength).not.toBeNull();
    expect(strength!.rawActivityType).toBe('strength_training');
    expect(strength!.exerciseSetsSummary).toHaveLength(1);
    expect(strength!.exerciseSetsSummary![0]!.maxWeightKg).toBe(100);
    expect(strength!.exerciseSetsSummary![0]!.volumeKg).toBe(2160);
    expect(strength!.totalSets).toBe(4);
    expect(strength!.totalReps).toBe(24);
  });

  it('v0.15.0: extractDaytimeRestRecharge handles Layer 1 Garmin naps and Layer 2 BB+Stress+HR inference', async () => {
    const { extractDaytimeRestRecharge } = await import('../src/garmin.js');

    // Layer 1: Garmin native dailyNapDTOS
    const layer1 = extractDaytimeRestRecharge({
      date: '2026-12-14',
      sleepResp: null,
      dto: {
        napTimeSeconds: 1800,
        dailyNapDTOS: [
          {
            napTimeSec: 1800,
            napStartTimestampLocal: '2026-12-14T13:15:00',
            napEndTimestampLocal: '2026-12-14T13:45:00',
            napFeedbackBodyBatteryChange: 8,
          },
        ],
      },
      bbDay: null,
      stressResp: null,
      hrResp: null,
      rhr: 50,
      waketimeMinFromMidnight: 420,
      workouts: [],
    });
    expect(layer1.napMinutes).toBe(30);
    expect(layer1.daytimeRestRecharge?.confidence).toBe('confirmed_nap');
    expect(layer1.daytimeRestRecharge?.bbGain).toBe(8);
    expect(layer1.daytimeRestRecharge?.lateNapWarning).toBe(false);

    // Layer 2: Garmin missed nap (napTimeSeconds: 0), but BB rises +8 during 15:40-16:10 local with stress 14 & low HR -> lateNapWarning=true
    const tzOffsetMs = 8 * 3600_000;
    const sleepEndLocalMs = Date.UTC(2026, 11, 15, 7, 0, 0);
    const sleepEndGmtMs = sleepEndLocalMs - tzOffsetMs;
    const makeGmt = (localHour: number, localMin: number) =>
      Date.UTC(2026, 11, 15, localHour, localMin, 0) - tzOffsetMs;

    const bbPoints: Array<[number, number]> = [];
    const stressPoints: Array<[number, number]> = [];
    const hrPoints: Array<[number, number]> = [];
    for (let m = 0; m <= 30; m += 3) {
      const ts = makeGmt(15, 40 + m);
      bbPoints.push([ts, 42 + Math.round((m / 30) * 8)]);
      stressPoints.push([ts, 14]);
      hrPoints.push([ts, 54]);
    }
    const layer2 = extractDaytimeRestRecharge({
      date: '2026-12-15',
      sleepResp: null,
      dto: {
        napTimeSeconds: 0,
        sleepEndTimestampGMT: sleepEndGmtMs,
        sleepEndTimestampLocal: sleepEndLocalMs,
      },
      bbDay: { bodyBatteryValuesArray: bbPoints },
      stressResp: { stressValuesArray: stressPoints },
      hrResp: { heartRateValues: hrPoints },
      rhr: 50,
      waketimeMinFromMidnight: 420,
      workouts: [],
    });
    expect(layer2.napMinutes).toBe(0);
    expect(layer2.daytimeRestRecharge).not.toBeNull();
    expect(layer2.daytimeRestRecharge!.totalMinutes).toBeGreaterThanOrEqual(24);
    expect(layer2.daytimeRestRecharge!.bbGain).toBeGreaterThanOrEqual(6);
    expect(layer2.daytimeRestRecharge!.segments[0]!.source).toBe('bb_stress_inferred');
    expect(layer2.daytimeRestRecharge!.lateNapWarning).toBe(true);
  });

  it('v0.15.0: VaultService.upsertGarminActivities preserves HRV/sleep and defers Drive sync over >3 months', async () => {
    const repo = new InMemoryVaultRepository();
    const svc = new VaultService(repo);
    const seed = generateDemoDataset(10);
    await svc.upsertGarminMetrics(seed.records.map((r) => r.garmin));
    const latest = seed.records[seed.records.length - 1]!;
    const origHrv = latest.garmin.hrvNightMs;

    const result = await svc.upsertGarminActivities(
      {
        [latest.date]: [
          {
            id: 'act-today-1',
            date: latest.date,
            name: 'Niseko 單板滑雪',
            type: 'other',
            rawActivityType: 'resort_snowboarding',
            isAerobicEndurance: false,
            durationMinutes: 180,
            distanceMeters: 18000,
            avgHr: 108,
            maxHr: 152,
            activeCalories: 950,
            locationName: 'Niseko',
          },
        ],
        '2026-02-10': [
          {
            id: 'act-hist-1',
            date: '2026-02-10',
            name: '跑步機慢跑',
            type: 'running',
            rawActivityType: 'treadmill_running',
            isAerobicEndurance: true,
            durationMinutes: 40,
            distanceMeters: 6500,
            avgHr: 142,
          },
        ],
        '2026-05-15': [
          {
            id: 'act-hist-2',
            date: '2026-05-15',
            name: '羽球雙打',
            type: 'badminton',
            rawActivityType: 'badminton',
            isAerobicEndurance: false,
            durationMinutes: 90,
            avgHr: 138,
          },
        ],
        '2026-08-20': [
          {
            id: 'act-hist-3',
            date: '2026-08-20',
            name: '網球',
            type: 'other',
            rawActivityType: 'tennis',
            isAerobicEndurance: false,
            durationMinutes: 75,
            avgHr: 134,
          },
        ],
      },
      '2026-01-01'
    );

    expect(result.driveSyncDeferred).toBe(true);
    expect(result.months.length).toBeGreaterThanOrEqual(4);
    const bundle = await svc.computeDashboardBundle();
    expect(bundle.syncStatus.activityCoverageStartDate).toBe('2026-01-01');
    expect(bundle.syncStatus.lastActivitySyncAt).toBeTruthy();

    // Existing day HRV untouched
    const latestRec = bundle.records.find((r) => r.date === latest.date)!;
    expect(latestRec.garmin.hrvNightMs).toBe(origHrv);
    expect(latestRec.garmin.workouts.some((w) => w.id === 'act-today-1')).toBe(true);

    // Historical activity-only day marked validNight=false & baselineExcluded=true
    const histRec = bundle.records.find((r) => r.date === '2026-02-10')!;
    expect(histRec.garmin.dataQuality.validNight).toBe(false);
    expect(histRec.garmin.dataQuality.baselineExcluded).toBe(true);
  });
});
