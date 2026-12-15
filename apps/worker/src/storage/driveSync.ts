import { VAULT_SCHEMA_VERSION, type AuditEntry, type DailyVaultRecord } from '@venu4/shared';
import type { WorkerEnv } from '../env.js';
import type { VaultKvStore } from '../kv.js';
import {
  renderAllTimeDailyCsv,
  renderLatestBriefingMarkdown,
  renderMonthlyMarkdown,
  renderReviewsMarkdown,
} from './exporters.js';
import {
  DriveApiError,
  VaultUnavailableError,
  createEmptyVaultState,
  migrateVaultState,
  type DirtySyncScope,
  type MonthlyVaultFile,
  type VaultMetaFile,
  type VaultState,
} from './types.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_TOKEN_KV_KEY = 'google:drive_access_token';
export const DRIVE_REFRESH_TOKEN_KV_KEY = 'google:drive_refresh_token';

interface DriveFileEntry {
  id: string;
  name: string;
  modifiedTime?: string;
}

/**
 * Strict, fail-closed Google Drive partitioned vault sync client.
 *
 * Layout inside `GarminHealthVault/`:
 * - state/meta.json            (profile, healthEvents, reviews, experiments, syncStatus, schemaVersion)
 * - monthly/YYYY-MM.json       (small partitioned monthly records — never hits 5MB simple upload limit)
 * - raw/garmin_YYYY-MM.json    (raw Garmin payloads for future schema re-parsing)
 * - raw/hc_YYYY-MM.json        (raw Android Health Connect payloads)
 * - audit/YYYY-MM.jsonl        (unlimited append-only audit log)
 * - llm_library/latest_briefing.md, monthly_YYYY-MM.md, all_time_daily.csv
 * - reviews/ai_consult_log.json, ai_consult_log.md
 *
 * Guarantees:
 * - Every Drive API response checks `res.ok`; failures throw DriveApiError (never silent success).
 * - `ensureFolder` NEVER creates a duplicate folder if search fails.
 * - Searches always sort by `modifiedTime desc`.
 * - NEVER falls back to fake demo data!
 */
export class GoogleDriveSyncClient {
  private env: WorkerEnv;
  private kv?: VaultKvStore;
  private cachedAccessToken: { token: string; expiresAt: number } | null = null;
  private folderIdCache = new Map<string, string>();
  public duplicateWarnings: string[] = [];

  constructor(env: WorkerEnv, kv?: VaultKvStore) {
    this.env = env;
    this.kv = kv;
  }

  isConfigured(): boolean {
    return Boolean(
      this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET && this.env.GOOGLE_REFRESH_TOKEN
    );
  }

  async resolveRefreshToken(): Promise<string | null> {
    if (this.env.GOOGLE_REFRESH_TOKEN) return this.env.GOOGLE_REFRESH_TOKEN;
    if (this.kv) {
      const stored = await this.kv.getJson<{ token?: string }>(DRIVE_REFRESH_TOKEN_KV_KEY);
      if (stored?.token) return stored.token;
    }
    return null;
  }

  async isConfiguredAsync(): Promise<boolean> {
    if (!this.env.GOOGLE_CLIENT_ID || !this.env.GOOGLE_CLIENT_SECRET) return false;
    const rt = await this.resolveRefreshToken();
    return Boolean(rt);
  }

  private async getDriveAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.cachedAccessToken && now < this.cachedAccessToken.expiresAt - 60_000) {
      return this.cachedAccessToken.token;
    }

    if (!forceRefresh && this.kv) {
      const kvCached = await this.kv.getJson<{ token: string; expiresAt: number }>(DRIVE_TOKEN_KV_KEY);
      if (kvCached && kvCached.token && now < kvCached.expiresAt - 60_000) {
        this.cachedAccessToken = kvCached;
        return kvCached.token;
      }
    }

    const refreshToken = await this.resolveRefreshToken();
    if (!refreshToken) {
      throw new DriveApiError('oauth_token_refresh', 401, 'Missing Google Drive refresh token');
    }

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.env.GOOGLE_CLIENT_ID!,
        client_secret: this.env.GOOGLE_CLIENT_SECRET!,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new DriveApiError('oauth_token_refresh', res.status, detail.slice(0, 160));
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new DriveApiError('oauth_token_refresh', 502, 'Empty access_token');
    }
    const ttlSec = Math.max(300, Math.min(3000, (data.expires_in || 3600) - 300));
    this.cachedAccessToken = { token: data.access_token, expiresAt: now + ttlSec * 1000 };
    if (this.kv) {
      await this.kv.putJson(DRIVE_TOKEN_KV_KEY, this.cachedAccessToken, ttlSec);
    }
    return data.access_token;
  }

  private async driveFetch(url: string, init: RequestInit, operation: string, retryAuth = true): Promise<Response> {
    const token = await this.getDriveAccessToken(false);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const res = await fetch(url, { ...init, headers });

    if (res.status === 401 && retryAuth) {
      await this.getDriveAccessToken(true);
      return this.driveFetch(url, init, operation, false);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new DriveApiError(operation, res.status, detail.slice(0, 160));
    }
    return res;
  }

  private async findFolder(name: string, parentId?: string): Promise<string | null> {
    const cacheKey = `${parentId ?? 'root'}/${name}`;
    const cached = this.folderIdCache.get(cacheKey);
    if (cached) return cached;

    const qParts = [
      `name = '${name.replace(/'/g, "\\'")}'`,
      "mimeType = 'application/vnd.google-apps.folder'",
      'trashed = false',
    ];
    if (parentId) qParts.push(`'${parentId}' in parents`);

    const res = await this.driveFetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(qParts.join(' and '))}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)`,
      { method: 'GET' },
      `search_folder:${name}`
    );
    const found = (await res.json()) as { files?: DriveFileEntry[] };
    const files = found.files ?? [];
    if (files.length > 1) {
      this.duplicateWarnings.push(`偵測到多個同名資料夾「${name}」（共 ${files.length} 個），已採用最新修改者`);
    }
    if (files[0]?.id) {
      this.folderIdCache.set(cacheKey, files[0].id);
      return files[0].id;
    }
    return null;
  }

  private async ensureFolder(name: string, parentId?: string): Promise<string> {
    // Search strictly first — if search fails, driveFetch throws and we NEVER create a duplicate folder!
    const existingId = await this.findFolder(name, parentId);
    if (existingId) return existingId;

    const res = await this.driveFetch(
      `${DRIVE_API}/files?fields=id`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          mimeType: 'application/vnd.google-apps.folder',
          parents: parentId ? [parentId] : undefined,
        }),
      },
      `create_folder:${name}`
    );
    const folder = (await res.json()) as { id?: string };
    if (!folder.id) {
      throw new DriveApiError(`create_folder:${name}`, 502, 'Missing folder id in response');
    }
    this.folderIdCache.set(`${parentId ?? 'root'}/${name}`, folder.id);
    return folder.id;
  }

  private async listFilesInFolder(folderId: string): Promise<DriveFileEntry[]> {
    const q = `'${folderId}' in parents and trashed = false`;
    const res = await this.driveFetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&pageSize=200&fields=files(id,name,modifiedTime)`,
      { method: 'GET' },
      `list_folder:${folderId}`
    );
    const data = (await res.json()) as { files?: DriveFileEntry[] };
    return data.files ?? [];
  }

  private async readJsonFile<T>(folderId: string, fileName: string): Promise<{ found: boolean; data: T | null }> {
    const q = `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`;
    const searchRes = await this.driveFetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)`,
      { method: 'GET' },
      `search_file:${fileName}`
    );
    const found = (await searchRes.json()) as { files?: DriveFileEntry[] };
    const files = found.files ?? [];
    if (files.length > 1) {
      this.duplicateWarnings.push(`偵測到多個同名檔案「${fileName}」（共 ${files.length} 個），已採用最新修改者`);
    }
    const fileId = files[0]?.id;
    if (!fileId) return { found: false, data: null };

    const fileRes = await this.driveFetch(
      `${DRIVE_API}/files/${fileId}?alt=media`,
      { method: 'GET' },
      `download_file:${fileName}`
    );
    const parsed = (await fileRes.json()) as T;
    return { found: true, data: parsed };
  }

  private async readTextFileById(fileId: string, name: string): Promise<string> {
    const res = await this.driveFetch(
      `${DRIVE_API}/files/${fileId}?alt=media`,
      { method: 'GET' },
      `download_text:${name}`
    );
    return await res.text();
  }

  private async upsertTextFile(
    folderId: string,
    fileName: string,
    content: string,
    mimeType: string
  ): Promise<void> {
    const q = `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`;
    const searchRes = await this.driveFetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&fields=files(id,name)`,
      { method: 'GET' },
      `search_upsert:${fileName}`
    );
    const found = (await searchRes.json()) as { files?: DriveFileEntry[] };
    const existingId = found.files?.[0]?.id;

    if (existingId) {
      await this.driveFetch(
        `${DRIVE_UPLOAD}/files/${existingId}?uploadType=media`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': mimeType },
          body: content,
        },
        `patch_file:${fileName}`
      );
      return;
    }

    const boundary = `venu4_boundary_${Date.now()}`;
    const metadata = JSON.stringify({ name: fileName, parents: [folderId], mimeType });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${content}\r\n--${boundary}--`;

    await this.driveFetch(
      `${DRIVE_UPLOAD}/files?uploadType=multipart`,
      {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
      `create_file:${fileName}`
    );
  }

  /**
   * Hydrates the complete VaultState from Google Drive partitioned files (with automatic v1 migration).
   * Strictly fail-closed: throws VaultUnavailableError on ANY Drive error; returns empty vault ONLY when truly uninitialized.
   */
  async hydrateFromDrive(
    storageMode: VaultState['storageMode'] = 'google_drive_do'
  ): Promise<{ existed: boolean; state: VaultState }> {
    try {
      const rootName = this.env.DRIVE_ROOT_FOLDER_NAME || 'GarminHealthVault';
      const rootId = await this.findFolder(rootName);
      if (!rootId) {
        return { existed: false, state: createEmptyVaultState(storageMode) };
      }

      const stateFolderId = await this.findFolder('state', rootId);
      if (stateFolderId) {
        const metaRes = await this.readJsonFile<VaultMetaFile>(stateFolderId, 'meta.json');
        if (metaRes.found && metaRes.data) {
          // Load all partitioned monthly files
          const monthlyFolderId = await this.findFolder('monthly', rootId);
          const allRecords: DailyVaultRecord[] = [];
          if (monthlyFolderId) {
            const monthFiles = await this.listFilesInFolder(monthlyFolderId);
            const seenMonths = new Set<string>();
            for (const f of monthFiles) {
              if (!/^\d{4}-\d{2}\.json$/.test(f.name) || seenMonths.has(f.name)) continue;
              seenMonths.add(f.name);
              const text = await this.readTextFileById(f.id, f.name);
              const parsed = JSON.parse(text) as MonthlyVaultFile;
              if (Array.isArray(parsed.records)) {
                allRecords.push(...parsed.records);
              }
            }
          }

          // Load recent audit jsonl files (up to latest 6 months for fast cold start)
          const auditFolderId = await this.findFolder('audit', rootId);
          const auditLogs: AuditEntry[] = [];
          if (auditFolderId) {
            const auditFiles = (await this.listFilesInFolder(auditFolderId))
              .filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f.name))
              .sort((a, b) => b.name.localeCompare(a.name))
              .slice(0, 6);
            for (const af of auditFiles) {
              const rawText = await this.readTextFileById(af.id, af.name);
              for (const line of rawText.split('\n')) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                  auditLogs.push(JSON.parse(trimmed) as AuditEntry);
                } catch {
                  // skip corrupted line
                }
              }
            }
          }
          auditLogs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

          const migrated = migrateVaultState(
            {
              schemaVersion: metaRes.data.schemaVersion,
              profile: metaRes.data.profile,
              records: allRecords,
              healthEvents: metaRes.data.healthEvents,
              reviews: metaRes.data.reviews,
              experiments: metaRes.data.experiments,
              auditLogs,
              syncStatus: metaRes.data.syncStatus,
            },
            storageMode
          );
          return { existed: true, state: migrated };
        }
      }

      // One-time seamless migration from legacy v1 analytics/vault_state.json if present
      const legacyAnalyticsId = await this.findFolder('analytics', rootId);
      if (legacyAnalyticsId) {
        const legacyRes = await this.readJsonFile<Partial<VaultState>>(legacyAnalyticsId, 'vault_state.json');
        if (legacyRes.found && legacyRes.data) {
          return { existed: true, state: migrateVaultState(legacyRes.data, storageMode) };
        }
      }

      return { existed: false, state: createEmptyVaultState(storageMode) };
    } catch (err) {
      if (err instanceof VaultUnavailableError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new VaultUnavailableError(`無法從 Google Drive 載入健康資料庫（已拒絕退回示範資料以防覆寫）：${msg}`);
    }
  }

  /**
   * Pushes only the dirty partitions + LLM exports to Google Drive, verifying res.ok on every call.
   */
  async pushPartitionedDelta(state: VaultState, dirty: DirtySyncScope): Promise<void> {
    if (!(await this.isConfiguredAsync())) return;

    const rootName = this.env.DRIVE_ROOT_FOLDER_NAME || 'GarminHealthVault';
    const rootId = await this.ensureFolder(rootName);

    const writes: Promise<void>[] = [];
    const nowIso = new Date().toISOString();

    if (dirty.meta) {
      const stateId = await this.ensureFolder('state', rootId);
      const metaPayload: VaultMetaFile = {
        schemaVersion: VAULT_SCHEMA_VERSION,
        profile: state.profile,
        healthEvents: state.healthEvents,
        reviews: state.reviews,
        experiments: state.experiments,
        syncStatus: { ...state.syncStatus, lastDriveSyncAt: nowIso, lastDriveError: undefined },
        updatedAt: nowIso,
      };
      writes.push(
        this.upsertTextFile(stateId, 'meta.json', JSON.stringify(metaPayload, null, 2), 'application/json')
      );
    }

    const months = [...new Set(dirty.months ?? [])].filter((m) => /^\d{4}-\d{2}$/.test(m));
    if (months.length > 0) {
      const monthlyId = await this.ensureFolder('monthly', rootId);
      for (const ym of months) {
        const monthRecords = state.records
          .filter((r) => r.date.startsWith(ym))
          .sort((a, b) => a.date.localeCompare(b.date));
        const filePayload: MonthlyVaultFile = {
          schemaVersion: VAULT_SCHEMA_VERSION,
          yearMonth: ym,
          records: monthRecords,
          updatedAt: nowIso,
        };
        writes.push(
          this.upsertTextFile(monthlyId, `${ym}.json`, JSON.stringify(filePayload), 'application/json')
        );
      }
    }

    if ((dirty.rawGarminMonths?.length ?? 0) > 0 || (dirty.rawHcMonths?.length ?? 0) > 0) {
      const rawId = await this.ensureFolder('raw', rootId);
      for (const item of dirty.rawGarminMonths ?? []) {
        writes.push(
          this.upsertTextFile(rawId, `garmin_${item.month}.json`, JSON.stringify(item.payloads), 'application/json')
        );
      }
      for (const item of dirty.rawHcMonths ?? []) {
        writes.push(
          this.upsertTextFile(rawId, `hc_${item.month}.json`, JSON.stringify(item.payloads), 'application/json')
        );
      }
    }

    const auditMonths = [...new Set(dirty.auditMonths ?? [])].filter((m) => /^\d{4}-\d{2}$/.test(m));
    if (auditMonths.length > 0) {
      const auditId = await this.ensureFolder('audit', rootId);
      for (const ym of auditMonths) {
        const entries = state.auditLogs
          .filter((a) => a.timestamp.startsWith(ym))
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        const jsonl = entries.map((e) => JSON.stringify(e)).join('\n');
        writes.push(this.upsertTextFile(auditId, `${ym}.jsonl`, jsonl, 'application/x-ndjson'));
      }
    }

    if (dirty.llmExports) {
      const [llmId, reviewsId] = await Promise.all([
        this.ensureFolder('llm_library', rootId),
        this.ensureFolder('reviews', rootId),
      ]);
      writes.push(
        this.upsertTextFile(llmId, 'latest_briefing.md', renderLatestBriefingMarkdown(state), 'text/markdown'),
        this.upsertTextFile(llmId, 'all_time_daily.csv', renderAllTimeDailyCsv(state.records), 'text/csv'),
        this.upsertTextFile(
          reviewsId,
          'ai_consult_log.json',
          JSON.stringify(state.reviews, null, 2),
          'application/json'
        ),
        this.upsertTextFile(reviewsId, 'ai_consult_log.md', renderReviewsMarkdown(state.reviews), 'text/markdown')
      );
      const exportMonths =
        months.length > 0
          ? months
          : state.records.length > 0
            ? [state.records[state.records.length - 1]!.date.slice(0, 7)]
            : [];
      for (const ym of exportMonths) {
        writes.push(
          this.upsertTextFile(
            llmId,
            `monthly_${ym}.md`,
            renderMonthlyMarkdown(state.records, ym),
            'text/markdown'
          )
        );
      }
    }

    await Promise.all(writes);
  }
}
