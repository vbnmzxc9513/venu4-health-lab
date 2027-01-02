import { generateDemoDataset, isEffectiveBaselineExcluded, isEffectiveValidNight } from '@venu4/shared';
import { describe, expect, it } from 'vitest';
import { GoogleDriveVault } from '../src/drive.js';
import { splitDateRanges } from '../src/garmin.js';
import { handleMcpJsonRpc } from '../src/mcp.js';
import { migrateVaultState } from '../src/storage/types.js';

function createSeededTestVault() {
  const seed = migrateVaultState(generateDemoDataset(65), 'memory_local');
  return new GoogleDriveVault({}, undefined, seed);
}

describe('@venu4/worker Remote MCP & Garmin chunking', () => {
  it('splits date ranges respecting Garmin 28-day window limits', () => {
    const chunks = splitDateRanges('2026-09-01', '2026-11-30', 28);
    expect(chunks.length).toBe(4);
    expect(chunks[0]!.start).toBe('2026-09-01');
    expect(chunks[chunks.length - 1]!.end).toBe('2026-11-30');
  });

  it('exposes read/write MCP tools with zero delete tools and immutable Garmin raw data', async () => {
    const vault = createSeededTestVault();
    const env = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, vault, null);
    const tools = (env.body?.result as { tools: Array<{ name: string }> }).tools;

    expect(tools.length).toBeGreaterThanOrEqual(12);
    expect(tools.some((t) => t.name.includes('delete'))).toBe(false);
    expect(tools.some((t) => t.name === 'get_today_briefing')).toBe(true);
    expect(tools.some((t) => t.name === 'log_daily_checkin')).toBe(true);
    expect(tools.some((t) => t.name === 'save_ai_review')).toBe(true);
  });

  it('allows Muse to write Hooper check-in and supports Audit Undo without altering Garmin biometrics', async () => {
    const vault = createSeededTestVault();
    const before = await vault.computeDashboardBundle();
    const latestDate = before.records[before.records.length - 1]!.date;
    const origHrv = before.records[before.records.length - 1]!.garmin.hrvNightMs;
    const origHooperTotal = before.records[before.records.length - 1]!.hooper?.total;

    const writeEnv = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'log_daily_checkin',
          arguments: {
            morningDate: latestDate,
            stress: 6,
            fatigue: 6,
            sourceAgent: 'muse',
            behaviors: [{ behaviorDate: '2026-12-11', tag: '加班 / 高壓會議' }],
          },
        },
      },
      vault,
      null
    );

    const parsed = JSON.parse(
      ((writeEnv.body?.result as { content: Array<{ text: string }> }).content[0]!).text
    ) as { saved: boolean; auditId: string; hooper: { stress: number; writtenBy: string } };
    expect(parsed.saved).toBe(true);
    expect(parsed.hooper.stress).toBe(6);
    expect(parsed.hooper.writtenBy).toBe('muse');

    // Garmin HRV untouched
    const mid = await vault.computeDashboardBundle();
    expect(mid.records[mid.records.length - 1]!.garmin.hrvNightMs).toBe(origHrv);

    // Undo restores previous Hooper total
    await vault.undoAuditEntry(parsed.auditId);
    const afterUndo = await vault.computeDashboardBundle();
    expect(afterUndo.records[afterUndo.records.length - 1]!.hooper?.total).toBe(origHooperTotal);
  });

  it('supports health events decoupled dayFlags exclusion, body pulse logging, and markUnwornNight', async () => {
    const vault = createSeededTestVault();
    const initial = await vault.computeDashboardBundle();
    const latestDate = initial.records[initial.records.length - 1]!.date;

    await vault.writeBodyPulse({
      date: latestDate,
      waistCm: 79.2,
      proteinHit: true,
      hydrationOk: true,
      creatineActive: true,
      writtenBy: 'web_ui',
    });

    await vault.writeHealthEvent({
      eventType: 'illness',
      startDate: latestDate,
      endDate: latestDate,
      baselineExcluded: true,
      note: '輕微感冒',
      writtenBy: 'web_ui',
    });

    const afterEvent = await vault.computeDashboardBundle();
    expect(afterEvent.body.latestWaistCm).toBe(79.2);
    const latestRec = afterEvent.records[afterEvent.records.length - 1]!;
    expect(latestRec.dayFlags?.baselineExcluded).toBe(true);
    expect(isEffectiveBaselineExcluded(latestRec)).toBe(true);
    expect(afterEvent.readiness.redFlags.some((f) => f.code === 'infection_fever')).toBe(true);

    const prevDate = initial.records[initial.records.length - 2]!.date;
    await vault.markUnwornNight(prevDate, 'web_ui');
    const afterUnworn = await vault.computeDashboardBundle();
    const unwornRec = afterUnworn.records.find((r) => r.date === prevDate)!;
    expect(unwornRec.dayFlags?.unworn).toBe(true);
    expect(isEffectiveValidNight(unwornRec)).toBe(false);
    expect(isEffectiveBaselineExcluded(unwornRec)).toBe(true);
  });

  it('v0.15.0: supports get_trends up to 365d with compact weeklySummary and granular get_sport_trends', async () => {
    const vault = createSeededTestVault();
    const listEnv = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 10, method: 'tools/list' }, vault, null);
    const tools = (listEnv.body?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.some((t) => t.name === 'get_sport_trends')).toBe(true);

    // 365d get_trends returns compact weeklySummary + last-30d dailySeries
    const trendsEnv = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'get_trends', arguments: { days: 365 } },
      },
      vault,
      null
    );
    const trendsData = JSON.parse(
      ((trendsEnv.body?.result as { content: Array<{ text: string }> }).content[0]!).text
    ) as {
      days: number;
      dailySeries: unknown[];
      weeklySummary?: unknown[];
      sportBreakdown: { categories: Array<{ key: string; sessions: number }> };
    };
    expect(trendsData.days).toBe(365);
    expect(trendsData.dailySeries.length).toBeLessThanOrEqual(30);
    expect(Array.isArray(trendsData.weeklySummary)).toBe(true);
    expect(trendsData.sportBreakdown.categories.length).toBeGreaterThan(0);

    // get_sport_trends filters by allTime and sportKey
    const sportEnv = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'get_sport_trends',
          arguments: { allTime: true, sportKey: 'running', includeSessions: true },
        },
      },
      vault,
      null
    );
    const sportData = JSON.parse(
      ((sportEnv.body?.result as { content: Array<{ text: string }> }).content[0]!).text
    ) as {
      window: { allTime: boolean; days: number };
      totalSessions: number;
      sports: Array<{ key: string; sessions: number; points?: unknown[] }>;
    };
    expect(sportData.window.allTime).toBe(true);
    expect(sportData.totalSessions).toBeGreaterThan(0);
    expect(sportData.sports[0]?.key).toBe('running');
    expect(Array.isArray(sportData.sports[0]?.points)).toBe(true);
  });
});
