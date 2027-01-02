import { VAULT_SCHEMA_VERSION, type AuditEntry, type DailyVaultRecord } from '@venu4/shared';
import { VaultService } from '../domain/commands.js';
import type { WorkerEnv } from '../env.js';
import { VaultKvStore } from '../kv.js';
import { GoogleDriveSyncClient } from './driveSync.js';
import type { VaultRepository } from './repository.js';
import {
  ValidationError,
  VaultUnavailableError,
  VersionConflictError,
  createEmptyVaultState,
  migrateVaultState,
  type DirtySyncScope,
  type VaultMetaFile,
  type VaultState,
} from './types.js';

/**
 * SQLite-backed repository running inside the single-writer VaultCoordinator Durable Object.
 * - Serializes ALL mutations for the single user (eliminates Cron vs App vs Agent RMW races).
 * - Auto-hydrates from Google Drive on cold start / fresh deployment (fail-closed: never seeds demo data).
 * - Syncs dirty partitions back to Google Drive; if Drive transiently fails (429/5xx/token expired),
 *   records dirty scopes in `drive_sync_queue` and schedules a DO alarm() retry so ZERO data is ever lost.
 */
class SqliteCoordinatorRepository implements VaultRepository {
  private hydrated = false;
  private drive: GoogleDriveSyncClient;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: WorkerEnv
  ) {
    this.drive = new GoogleDriveSyncClient(env, new VaultKvStore(env));
    this.initSchema();
  }

  private initSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS meta_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS monthly_store (
        month TEXT PRIMARY KEY,
        records_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_store (
        id TEXT PRIMARY KEY,
        month TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        entry_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS drive_sync_queue (
        key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at_ms INTEGER
      );
    `);
  }

  isHydrated(): boolean {
    return this.hydrated;
  }

  private getMetaRow(key: string): string | null {
    const rows = [...this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM meta_store WHERE key = ?', key)];
    return rows[0]?.value ?? null;
  }

  private setMetaRow(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO meta_store (key, value) VALUES (?, ?)',
      key,
      value
    );
  }

  private readStateFromSqlite(): VaultState {
    const metaRaw = this.getMetaRow('meta');
    const meta = metaRaw ? (JSON.parse(metaRaw) as VaultMetaFile) : null;

    const monthRows = [
      ...this.ctx.storage.sql.exec<{ records_json: string }>(
        'SELECT records_json FROM monthly_store ORDER BY month ASC'
      ),
    ];
    const records: DailyVaultRecord[] = [];
    for (const row of monthRows) {
      const parsed = JSON.parse(row.records_json) as DailyVaultRecord[];
      if (Array.isArray(parsed)) records.push(...parsed);
    }

    const auditRows = [
      ...this.ctx.storage.sql.exec<{ entry_json: string }>(
        'SELECT entry_json FROM audit_store ORDER BY timestamp DESC LIMIT 500'
      ),
    ];
    const auditLogs: AuditEntry[] = auditRows.map((r) => JSON.parse(r.entry_json) as AuditEntry);

    const pendingCount =
      [...this.ctx.storage.sql.exec<{ cnt: number }>('SELECT COUNT(*) as cnt FROM drive_sync_queue')][0]
        ?.cnt ?? 0;

    const state = migrateVaultState(
      meta
        ? {
            schemaVersion: meta.schemaVersion,
            profile: meta.profile,
            records,
            healthEvents: meta.healthEvents,
            reviews: meta.reviews,
            experiments: meta.experiments,
            auditLogs,
            syncStatus: { ...meta.syncStatus, pendingDriveSyncCount: pendingCount },
          }
        : undefined,
      this.drive.isConfigured() ? 'google_drive_do' : 'memory_local'
    );
    return state;
  }

  private writeStateToSqlite(state: VaultState, dirty: DirtySyncScope): void {
    const nowIso = new Date().toISOString();
    if (dirty.meta || !this.getMetaRow('meta')) {
      const meta: VaultMetaFile = {
        schemaVersion: VAULT_SCHEMA_VERSION,
        profile: state.profile,
        healthEvents: state.healthEvents,
        reviews: state.reviews,
        experiments: state.experiments,
        syncStatus: state.syncStatus,
        updatedAt: nowIso,
      };
      this.setMetaRow('meta', JSON.stringify(meta));
    }

    const months = dirty.months ?? [];
    for (const ym of new Set(months)) {
      const recs = state.records
        .filter((r) => r.date.startsWith(ym))
        .sort((a, b) => a.date.localeCompare(b.date));
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO monthly_store (month, records_json, updated_at) VALUES (?, ?, ?)',
        ym,
        JSON.stringify(recs),
        nowIso
      );
    }

    // Upsert recent audit entries
    for (const a of state.auditLogs.slice(0, 20)) {
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO audit_store (id, month, timestamp, entry_json) VALUES (?, ?, ?, ?)',
        a.id,
        a.timestamp.slice(0, 7),
        a.timestamp,
        JSON.stringify(a)
      );
    }
  }

  private seedFullStateIntoSqlite(state: VaultState): void {
    const nowIso = new Date().toISOString();
    const months = [...new Set(state.records.map((r) => r.date.slice(0, 7)))];
    this.writeStateToSqlite(state, { meta: true, months });
    for (const a of state.auditLogs) {
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO audit_store (id, month, timestamp, entry_json) VALUES (?, ?, ?, ?)',
        a.id,
        a.timestamp.slice(0, 7),
        a.timestamp,
        JSON.stringify(a)
      );
    }
    this.setMetaRow('hydrated', '1');
    this.setMetaRow('hydrated_at', nowIso);
  }

  async load(): Promise<VaultState> {
    const driveReady = await this.drive.isConfiguredAsync();
    if (this.hydrated || this.getMetaRow('hydrated') === '1') {
      this.hydrated = true;
      const state = this.readStateFromSqlite();
      if (driveReady) state.storageMode = 'google_drive_do';
      return state;
    }

    if (!driveReady) {
      const empty = createEmptyVaultState('memory_local');
      this.seedFullStateIntoSqlite(empty);
      this.hydrated = true;
      return empty;
    }

    // Cold-start hydration from Google Drive — fail-closed (throws VaultUnavailableError on Drive error!)
    const { state } = await this.drive.hydrateFromDrive('google_drive_do');
    this.seedFullStateIntoSqlite(state);
    this.hydrated = true;
    return state;
  }

  async save(state: VaultState, dirty: DirtySyncScope): Promise<void> {
    if (!this.hydrated && this.getMetaRow('hydrated') !== '1') {
      throw new VaultUnavailableError('尚未完成 Google Drive 初始同步，已拒絕寫入以防覆蓋資料');
    }

    // 1. Commit durably to single-writer SQLite first
    this.writeStateToSqlite(state, dirty);

    if (!(await this.drive.isConfiguredAsync())) return;

    // 2. Push dirty partitions to Google Drive; defer via DO alarm when > 3 months touched to respect Workers subrequest budget
    const shouldDefer =
      Boolean(dirty.deferDriveSync) || (dirty.months && new Set(dirty.months).size > 3);
    if (shouldDefer) {
      const nowIso = new Date().toISOString();
      const queueKey = `delta:${Date.now()}`;
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO drive_sync_queue (key, payload_json, attempts, last_error, updated_at) VALUES (?, ?, 0, NULL, ?)',
        queueKey,
        JSON.stringify({ ...dirty, deferDriveSync: false }),
        nowIso
      );
      const pendingCount =
        [...this.ctx.storage.sql.exec<{ cnt: number }>('SELECT COUNT(*) as cnt FROM drive_sync_queue')][0]
          ?.cnt ?? 1;
      state.syncStatus.pendingDriveSyncCount = pendingCount;
      this.writeStateToSqlite(state, { meta: true });
      await this.ctx.storage.setAlarm(Date.now() + 2_000);
      return;
    }

    try {
      await this.drive.pushPartitionedDelta(state, dirty);
      state.storageMode = 'google_drive_do';
      state.syncStatus.lastDriveSyncAt = new Date().toISOString();
      state.syncStatus.lastDriveError = undefined;
      state.syncStatus.pendingDriveSyncCount = 0;
      this.writeStateToSqlite(state, { meta: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nowIso = new Date().toISOString();
      const queueKey = `delta:${Date.now()}`;
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO drive_sync_queue (key, payload_json, attempts, last_error, updated_at) VALUES (?, ?, 1, ?, ?)',
        queueKey,
        JSON.stringify(dirty),
        msg,
        nowIso
      );
      const pendingCount =
        [...this.ctx.storage.sql.exec<{ cnt: number }>('SELECT COUNT(*) as cnt FROM drive_sync_queue')][0]
          ?.cnt ?? 1;
      state.syncStatus.lastDriveError = msg;
      state.syncStatus.pendingDriveSyncCount = pendingCount;
      this.writeStateToSqlite(state, { meta: true });
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }

  async flushPendingDriveQueue(): Promise<{ flushed: number; remaining: number; error?: string }> {
    if (!(await this.drive.isConfiguredAsync())) return { flushed: 0, remaining: 0 };
    const rows = [
      ...this.ctx.storage.sql.exec<{ key: string; payload_json: string; attempts: number }>(
        'SELECT key, payload_json, attempts FROM drive_sync_queue ORDER BY updated_at ASC'
      ),
    ];
    const state = this.readStateFromSqlite();
    if (rows.length === 0) {
      // First-time Drive link backup: if SQLite already has records that have never synced to Drive, push up to 3 months per batch
      if (!state.syncStatus.lastDriveSyncAt && state.records.length > 0) {
        const allMonths = [...new Set(state.records.map((r) => r.date.slice(0, 7)))].sort().reverse();
        const batchMonths = allMonths.slice(0, 3);
        const restMonths = allMonths.slice(3);
        try {
          await this.drive.pushPartitionedDelta(state, {
            meta: true,
            months: batchMonths,
            auditMonths: batchMonths,
            llmExports: true,
          });
          state.storageMode = 'google_drive_do';
          state.syncStatus.lastDriveSyncAt = new Date().toISOString();
          state.syncStatus.lastDriveError = undefined;
          if (restMonths.length > 0) {
            this.ctx.storage.sql.exec(
              'INSERT OR REPLACE INTO drive_sync_queue (key, payload_json, attempts, last_error, updated_at) VALUES (?, ?, 0, NULL, ?)',
              `delta:${Date.now()}`,
              JSON.stringify({ meta: false, months: restMonths, auditMonths: restMonths, llmExports: false }),
              new Date().toISOString()
            );
            state.syncStatus.pendingDriveSyncCount = restMonths.length;
            this.writeStateToSqlite(state, { meta: true });
            await this.ctx.storage.setAlarm(Date.now() + 5_000);
            return { flushed: batchMonths.length, remaining: restMonths.length };
          }
          state.syncStatus.pendingDriveSyncCount = 0;
          this.writeStateToSqlite(state, { meta: true });
          return { flushed: batchMonths.length, remaining: 0 };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          state.syncStatus.lastDriveError = msg;
          this.writeStateToSqlite(state, { meta: true });
          return { flushed: 0, remaining: 1, error: msg };
        }
      }
      return { flushed: 0, remaining: 0 };
    }

    // Merge queued scopes and flush at most 3 months per batch so 12-month backfills stay within subrequest limits
    const allMonthsSet = new Set<string>();
    const allAuditMonthsSet = new Set<string>();
    let maxAttempts = 1;
    for (const r of rows) {
      maxAttempts = Math.max(maxAttempts, r.attempts);
      const scope = JSON.parse(r.payload_json) as DirtySyncScope;
      for (const m of scope.months ?? []) allMonthsSet.add(m);
      for (const am of scope.auditMonths ?? []) allAuditMonthsSet.add(am);
    }
    const sortedMonths = [...allMonthsSet].sort().reverse();
    const batchMonths = sortedMonths.slice(0, 3);
    const remainingMonths = sortedMonths.slice(3);
    const batchSet = new Set(batchMonths);
    const batchAuditMonths = [...allAuditMonthsSet].filter((m) => batchSet.has(m) || batchMonths.length === 0);
    const remainingAuditMonths = [...allAuditMonthsSet].filter((m) => !batchSet.has(m) && batchMonths.length > 0);

    const mergedBatch: DirtySyncScope = {
      meta: true,
      months: batchMonths,
      auditMonths: batchAuditMonths,
      llmExports: remainingMonths.length === 0,
    };

    try {
      await this.drive.pushPartitionedDelta(state, mergedBatch);
      this.ctx.storage.sql.exec('DELETE FROM drive_sync_queue');
      state.syncStatus.lastDriveSyncAt = new Date().toISOString();
      state.syncStatus.lastDriveError = undefined;

      if (remainingMonths.length > 0 || remainingAuditMonths.length > 0) {
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO drive_sync_queue (key, payload_json, attempts, last_error, updated_at) VALUES (?, ?, 0, NULL, ?)',
          `delta:${Date.now()}`,
          JSON.stringify({
            meta: false,
            months: remainingMonths,
            auditMonths: remainingAuditMonths,
            llmExports: true,
          }),
          new Date().toISOString()
        );
        state.syncStatus.pendingDriveSyncCount = remainingMonths.length;
        this.writeStateToSqlite(state, { meta: true });
        await this.ctx.storage.setAlarm(Date.now() + 5_000);
        return { flushed: batchMonths.length || rows.length, remaining: remainingMonths.length };
      }

      state.syncStatus.pendingDriveSyncCount = 0;
      this.writeStateToSqlite(state, { meta: true });
      return { flushed: batchMonths.length || rows.length, remaining: 0 };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextAttempts = maxAttempts + 1;
      this.ctx.storage.sql.exec(
        'UPDATE drive_sync_queue SET attempts = attempts + 1, last_error = ?, updated_at = ?',
        msg,
        new Date().toISOString()
      );
      state.syncStatus.lastDriveError = msg;
      state.syncStatus.pendingDriveSyncCount = rows.length;
      this.writeStateToSqlite(state, { meta: true });
      // Exponential backoff: 1m, 5m, 15m, max 60m
      const delayMs = Math.min(60 * 60_000, 60_000 * Math.pow(3, Math.min(4, nextAttempts - 1)));
      await this.ctx.storage.setAlarm(Date.now() + delayMs);
      return { flushed: 0, remaining: rows.length, error: msg };
    }
  }
}

export class VaultCoordinator implements DurableObject {
  private repo: SqliteCoordinatorRepository;
  private service: VaultService;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: WorkerEnv
  ) {
    this.repo = new SqliteCoordinatorRepository(ctx, env);
    this.service = new VaultService(this.repo);
  }

  async alarm(): Promise<void> {
    await this.repo.flushPendingDriveQueue();
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const { action, payload } = (await request.json()) as { action: string; payload?: unknown };
      let result: unknown;

      switch (action) {
        case 'dashboard':
          result = await this.service.computeDashboardBundle();
          break;
        case 'state':
          result = await this.service.getState();
          break;
        case 'upsert_garmin': {
          const p = payload as {
            metrics: Parameters<VaultService['upsertGarminMetrics']>[0];
            rawByDate?: Record<string, unknown>;
            syncError?: string;
          };
          result = await this.service.upsertGarminMetrics(p.metrics, p.rawByDate, p.syncError);
          break;
        }
        case 'upsert_garmin_activities': {
          const p = payload as {
            workoutsByDate: Parameters<VaultService['upsertGarminActivities']>[0];
            coverageStartDate?: string;
          };
          result = await this.service.upsertGarminActivities(p.workoutsByDate, p.coverageStartDate);
          break;
        }
        case 'ingest_health_connect':
          result = await this.service.ingestHealthConnect(
            payload as Parameters<VaultService['ingestHealthConnect']>[0]
          );
          break;
        case 'checkin':
          result = await this.service.writeDailyCheckin(
            payload as Parameters<VaultService['writeDailyCheckin']>[0]
          );
          break;
        case 'workout_context':
          result = await this.service.writeWorkoutContext(
            payload as Parameters<VaultService['writeWorkoutContext']>[0]
          );
          break;
        case 'health_event':
          result = await this.service.writeHealthEvent(
            payload as Parameters<VaultService['writeHealthEvent']>[0]
          );
          break;
        case 'body_pulse':
          result = await this.service.writeBodyPulse(
            payload as Parameters<VaultService['writeBodyPulse']>[0]
          );
          break;
        case 'mark_unworn': {
          const p = payload as { date: string; writtenBy: Parameters<VaultService['markUnwornNight']>[1]; unworn?: boolean };
          result = await this.service.markUnwornNight(p.date, p.writtenBy, p.unworn);
          break;
        }
        case 'save_review':
          result = await this.service.saveAiReview(
            payload as Parameters<VaultService['saveAiReview']>[0]
          );
          break;
        case 'manage_experiment':
          result = await this.service.manageExperiment(
            payload as Parameters<VaultService['manageExperiment']>[0]
          );
          break;
        case 'update_profile': {
          const p = payload as {
            patch: Parameters<VaultService['updateProfile']>[0];
            writtenBy: Parameters<VaultService['updateProfile']>[1];
          };
          result = await this.service.updateProfile(p.patch, p.writtenBy);
          break;
        }
        case 'undo_audit':
          result = await this.service.undoAuditEntry(String((payload as { auditId: string }).auditId));
          break;
        case 'flush_drive':
          result = await this.repo.flushPendingDriveQueue();
          break;
        case 'kv_get': {
          const p = payload as { key: string };
          const rows = [
            ...this.ctx.storage.sql.exec<{ value: string; expires_at_ms: number | null }>(
              'SELECT value, expires_at_ms FROM oauth_kv WHERE key = ?',
              p.key
            ),
          ];
          const row = rows[0];
          if (!row) {
            result = null;
          } else if (row.expires_at_ms !== null && Date.now() > row.expires_at_ms) {
            this.ctx.storage.sql.exec('DELETE FROM oauth_kv WHERE key = ?', p.key);
            result = null;
          } else {
            result = row.value;
          }
          break;
        }
        case 'kv_put': {
          const p = payload as { key: string; value: string; ttlSeconds?: number };
          const expiresAtMs = p.ttlSeconds ? Date.now() + p.ttlSeconds * 1000 : null;
          this.ctx.storage.sql.exec(
            'INSERT OR REPLACE INTO oauth_kv (key, value, expires_at_ms) VALUES (?, ?, ?)',
            p.key,
            p.value,
            expiresAtMs
          );
          // Opportunistically prune expired ephemeral OAuth keys
          this.ctx.storage.sql.exec(
            'DELETE FROM oauth_kv WHERE expires_at_ms IS NOT NULL AND expires_at_ms < ?',
            Date.now()
          );
          result = { ok: true };
          break;
        }
        case 'kv_delete': {
          const p = payload as { key: string };
          this.ctx.storage.sql.exec('DELETE FROM oauth_kv WHERE key = ?', p.key);
          result = { ok: true };
          break;
        }
        default:
          return Response.json({ error: `Unknown coordinator action: ${action}` }, { status: 400 });
      }

      return Response.json({ ok: true, result });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        return Response.json(
          {
            ok: false,
            conflict: true,
            error: err.message,
            morningDate: err.morningDate,
            expectedVersion: err.expectedVersion,
            remoteVersion: err.remoteVersion,
            remoteHooper: err.remoteHooper,
            remoteBehaviors: err.remoteBehaviors,
          },
          { status: 409 }
        );
      }
      if (err instanceof VaultUnavailableError) {
        return Response.json({ ok: false, error: err.message }, { status: 503 });
      }
      if (err instanceof ValidationError) {
        return Response.json({ ok: false, error: err.message, issues: err.issues }, { status: 400 });
      }
      return Response.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        { status: 500 }
      );
    }
  }
}
