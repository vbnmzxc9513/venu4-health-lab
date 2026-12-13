import {
  type AgentSource,
  type AiConsultReview,
  type AuditEntry,
  type BehaviorEvent,
  type BodyNutritionPulse,
  type DailyGarminMetrics,
  type DailyVaultRecord,
  type HealthEvent,
  type HooperCheckin,
  type Nof1Experiment,
  type PhysiologyProfile,
  type WorkoutContext,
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
import type { WorkerEnv } from './env.js';
import type { VaultKvStore } from './kv.js';

export interface VaultState {
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
  storageMode: 'google_drive' | 'memory_demo';
}

export class VersionConflictError extends Error {
  readonly statusCode = 409;
  readonly morningDate: string;
  readonly expectedVersion: number;
  readonly remoteVersion: number;
  readonly remoteHooper: HooperCheckin;
  readonly remoteBehaviors: BehaviorEvent[];

  constructor(params: {
    morningDate: string;
    expectedVersion: number;
    remoteHooper: HooperCheckin;
    remoteBehaviors: BehaviorEvent[];
  }) {
    super(
      `版本衝突：${params.morningDate} 的主觀紀錄已被 ${params.remoteHooper.writtenBy} 更新至 v${params.remoteHooper.version}（預期 v${params.expectedVersion}）`
    );
    this.name = 'VersionConflictError';
    this.morningDate = params.morningDate;
    this.expectedVersion = params.expectedVersion;
    this.remoteVersion = params.remoteHooper.version;
    this.remoteHooper = params.remoteHooper;
    this.remoteBehaviors = params.remoteBehaviors;
  }
}

/**
 * Pure helper to generate LLM-friendly monthly archive Markdown (saved to GarminHealthVault/llm_library/monthly_YYYY-MM.md).
 */
export function renderMonthlyMarkdown(records: DailyVaultRecord[], yearMonth: string): string {
  const monthRecs = records
    .filter((r) => r.date.startsWith(yearMonth))
    .sort((a, b) => a.date.localeCompare(b.date));

  const validHrv = monthRecs
    .map((r) => r.garmin.hrvNightMs)
    .filter((v): v is number => v !== null && v > 0);
  const validRhr = monthRecs
    .map((r) => r.garmin.restingHr)
    .filter((v): v is number => v !== null && v > 0);
  const validSleep = monthRecs
    .map((r) => r.garmin.sleep.totalMinutes)
    .filter((v): v is number => v !== null && v > 0);
  const neatValues = monthRecs.map((r) => r.garmin.steps.neatSteps);

  const avg = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

  const avgHrv = avg(validHrv);
  const avgRhr = avg(validRhr);
  const avgSleepMin = avg(validSleep);
  const avgNeat = avg(neatValues);

  let totalWorkouts = 0;
  let totalSrpeAu = 0;
  let excludedNights = 0;
  for (const r of monthRecs) {
    totalWorkouts += r.garmin.workouts.length;
    totalSrpeAu += r.workoutContexts.reduce((s, w) => s + w.srpe * w.durationMinutes, 0);
    if (r.garmin.dataQuality.baselineExcluded) excludedNights += 1;
  }

  const rows = monthRecs.map((r) => {
    const sleepH =
      r.garmin.sleep.totalMinutes !== null ? `${(r.garmin.sleep.totalMinutes / 60).toFixed(1)}h` : '—';
    const tags = r.behaviors.map((b) => `${b.tag}(${b.behaviorDate})`).join(', ');
    const noteParts = [tags, r.hooper?.note].filter(Boolean).join(' · ') || '—';
    const flag = r.garmin.dataQuality.baselineExcluded ? ' [排除]' : '';
    return `| ${r.date}${flag} | ${r.garmin.hrvNightMs ?? '—'} | ${r.garmin.restingHr ?? '—'} | ${sleepH} | ${r.garmin.stress.avg ?? '—'} | ${r.garmin.steps.neatSteps} | ${r.hooper?.total ?? '—'} | ${noteParts} |`;
  });

  return [
    `# Venu 4 Health Lab — 月度歷史歸檔 (${yearMonth})`,
    '',
    `- **涵蓋天數**：${monthRecs.length} 天（基線排除 ${excludedNights} 天）`,
    `- **月均 HRV (rMSSD)**：${avgHrv !== null ? `${avgHrv.toFixed(1)} ms` : '—'} | **月均靜息心率 (RHR)**：${avgRhr !== null ? `${avgRhr.toFixed(1)} bpm` : '—'}`,
    `- **月均總睡眠 (TST)**：${avgSleepMin !== null ? `${(avgSleepMin / 60).toFixed(2)} h` : '—'} | **月均真實 NEAT**：${avgNeat !== null ? `${Math.round(avgNeat)} 步/日` : '—'}`,
    `- **訓練統計**：${totalWorkouts} 次運動，累計主觀負荷 ${Math.round(totalSrpeAu)} AU`,
    '',
    '## 逐日紀錄明細',
    '| 日期 | HRV (ms) | RHR | 睡眠 | 壓力 | 真實 NEAT | Hooper | 行為與備註 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |',
    ...rows,
  ].join('\n');
}

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_TOKEN_KV_KEY = 'google:drive_access_token';

export class GoogleDriveVault {
  private env: WorkerEnv;
  private kv?: VaultKvStore;
  private cachedAccessToken: { token: string; expiresAt: number } | null = null;
  private memoryState: VaultState;

  constructor(env: WorkerEnv, kv?: VaultKvStore) {
    this.env = env;
    this.kv = kv;
    const demo = generateDemoDataset(65);
    this.memoryState = {
      ...demo,
      storageMode: this.isDriveConfigured() ? 'google_drive' : 'memory_demo',
    };
  }

  isDriveConfigured(): boolean {
    return Boolean(
      this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET && this.env.GOOGLE_REFRESH_TOKEN
    );
  }

  private async getDriveAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedAccessToken && now < this.cachedAccessToken.expiresAt - 60_000) {
      return this.cachedAccessToken.token;
    }

    if (this.kv) {
      const kvCached = await this.kv.getJson<{ token: string; expiresAt: number }>(DRIVE_TOKEN_KV_KEY);
      if (kvCached && kvCached.token && now < kvCached.expiresAt - 60_000) {
        this.cachedAccessToken = kvCached;
        return kvCached.token;
      }
    }

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.env.GOOGLE_CLIENT_ID!,
        client_secret: this.env.GOOGLE_CLIENT_SECRET!,
        refresh_token: this.env.GOOGLE_REFRESH_TOKEN!,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) throw new Error(`Google OAuth token refresh failed (${res.status})`);
    const data = (await res.json()) as { access_token: string; expires_in: number };
    const ttlSec = Math.max(300, Math.min(3000, (data.expires_in || 3600) - 300));
    this.cachedAccessToken = {
      token: data.access_token,
      expiresAt: now + ttlSec * 1000,
    };
    if (this.kv) {
      await this.kv.putJson(DRIVE_TOKEN_KV_KEY, this.cachedAccessToken, ttlSec);
    }
    return data.access_token;
  }

  private async ensureFolder(name: string, parentId?: string): Promise<string> {
    const token = await this.getDriveAccessToken();
    const qParts = [
      `name = '${name.replace(/'/g, "\\'")}'`,
      "mimeType = 'application/vnd.google-apps.folder'",
      'trashed = false',
    ];
    if (parentId) qParts.push(`'${parentId}' in parents`);
    const search = await fetch(
      `${DRIVE_API}/files?q=${encodeURIComponent(qParts.join(' and '))}&fields=files(id,name)`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const found = (await search.json()) as { files?: Array<{ id: string }> };
    if (found.files && found.files[0]) return found.files[0].id;

    const created = await fetch(`${DRIVE_API}/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: parentId ? [parentId] : undefined,
      }),
    });
    const folder = (await created.json()) as { id: string };
    return folder.id;
  }

  private async upsertTextFile(
    folderId: string,
    fileName: string,
    content: string,
    mimeType: string
  ): Promise<void> {
    const token = await this.getDriveAccessToken();
    const q = `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`;
    const search = await fetch(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const found = (await search.json()) as { files?: Array<{ id: string }> };
    const existingId = found.files?.[0]?.id;

    if (existingId) {
      await fetch(`${DRIVE_UPLOAD}/files/${existingId}?uploadType=media`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mimeType,
        },
        body: content,
      });
      return;
    }

    const boundary = 'venu4_multipart_boundary';
    const metadata = JSON.stringify({ name: fileName, parents: [folderId], mimeType });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${content}\r\n--${boundary}--`;

    await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
  }

  private async readJsonFile<T>(folderId: string, fileName: string): Promise<T | null> {
    const token = await this.getDriveAccessToken();
    const q = `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`;
    const search = await fetch(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const found = (await search.json()) as { files?: Array<{ id: string }> };
    const fileId = found.files?.[0]?.id;
    if (!fileId) return null;

    const fileRes = await fetch(`${DRIVE_API}/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!fileRes.ok) return null;
    return (await fileRes.json()) as T;
  }

  async loadState(): Promise<VaultState> {
    if (!this.isDriveConfigured()) return this.memoryState;
    try {
      const rootName = this.env.DRIVE_ROOT_FOLDER_NAME || 'GarminHealthVault';
      const rootId = await this.ensureFolder(rootName);
      const analyticsId = await this.ensureFolder('analytics', rootId);
      const snapshot = await this.readJsonFile<VaultState>(analyticsId, 'vault_state.json');
      if (snapshot && Array.isArray(snapshot.records) && snapshot.records.length > 0) {
        this.memoryState = { ...snapshot, storageMode: 'google_drive' };
      }
    } catch {
      // Keep fallback memory state on transient Drive error
    }
    return this.memoryState;
  }

  /**
   * Persists structured vault_state.json, per-day daily/YYYY/YYYY-MM-DD.json archives,
   * and LLM-friendly Markdown (latest_briefing.md, monthly_YYYY-MM.md) & CSV library to Google Drive.
   */
  async persistState(dirtyDates?: string[]): Promise<void> {
    if (!this.isDriveConfigured()) return;
    const rootName = this.env.DRIVE_ROOT_FOLDER_NAME || 'GarminHealthVault';
    const rootId = await this.ensureFolder(rootName);
    const [analyticsId, llmId, reviewsId, dailyRootId] = await Promise.all([
      this.ensureFolder('analytics', rootId),
      this.ensureFolder('llm_library', rootId),
      this.ensureFolder('reviews', rootId),
      this.ensureFolder('daily', rootId),
    ]);

    const latestBriefingMd = this.renderLatestBriefingMarkdown();
    const reviewsMd = this.renderReviewsMarkdown();
    const weeklyCsv = this.renderWeeklyCsv();

    // Determine target dates for per-day JSON + affected monthly Markdown files
    const latestDate = this.memoryState.records[this.memoryState.records.length - 1]?.date;
    const uniqueDirty = [...new Set(dirtyDates && dirtyDates.length > 0 ? dirtyDates : latestDate ? [latestDate] : [])].sort();
    // Cap per-day individual file writes per Worker invocation to stay well inside subrequest budgets
    const dailyDatesToWrite = uniqueDirty.slice(-7);
    const affectedMonths = [...new Set(uniqueDirty.map((d) => d.slice(0, 7)))];

    const writes: Promise<void>[] = [
      this.upsertTextFile(
        analyticsId,
        'vault_state.json',
        JSON.stringify(this.memoryState, null, 2),
        'application/json'
      ),
      this.upsertTextFile(llmId, 'latest_briefing.md', latestBriefingMd, 'text/markdown'),
      this.upsertTextFile(llmId, 'all_time_weekly.csv', weeklyCsv, 'text/csv'),
      this.upsertTextFile(
        reviewsId,
        'ai_consult_log.json',
        JSON.stringify(this.memoryState.reviews, null, 2),
        'application/json'
      ),
      this.upsertTextFile(reviewsId, 'ai_consult_log.md', reviewsMd, 'text/markdown'),
    ];

    for (const ym of affectedMonths) {
      const monthlyMd = renderMonthlyMarkdown(this.memoryState.records, ym);
      writes.push(this.upsertTextFile(llmId, `monthly_${ym}.md`, monthlyMd, 'text/markdown'));
    }

    // Write daily/YYYY/YYYY-MM-DD.json per affected date
    const yearFolders = new Map<string, string>();
    for (const d of dailyDatesToWrite) {
      const rec = this.memoryState.records.find((r) => r.date === d);
      if (!rec) continue;
      const year = d.slice(0, 4);
      let yearFolderId = yearFolders.get(year);
      if (!yearFolderId) {
        yearFolderId = await this.ensureFolder(year, dailyRootId);
        yearFolders.set(year, yearFolderId);
      }
      writes.push(
        this.upsertTextFile(yearFolderId, `${d}.json`, JSON.stringify(rec, null, 2), 'application/json')
      );
    }

    await Promise.all(writes);
  }

  private renderLatestBriefingMarkdown(): string {
    const s = this.memoryState;
    const hrvSeries = computeHrvSeries(s.records);
    const srpe = computeSrpeLoadTrack(s.records);
    const pmc = computeAerobicPmcTrack(s.records, s.profile);
    const sleep = computeSleepAnalytics(s.records, s.profile.sleepTargetMinutes);
    const body = computeBodyAnalytics(s.records, s.profile);
    const readiness = computeDailyReadiness({
      records: s.records,
      hrvSeries,
      srpeTrack: srpe,
      sleep,
      body,
      profile: s.profile,
      healthEvents: s.healthEvents,
    });
    const latestHrv = hrvSeries[hrvSeries.length - 1]!;
    const latestRec = s.records[s.records.length - 1]!;

    const recentRows = s.records.slice(-14).map((r) => {
      return `| ${r.date} | ${r.garmin.hrvNightMs ?? '—'} | ${r.garmin.restingHr ?? '—'} | ${r.garmin.sleep.totalMinutes ?? '—'}m | ${r.garmin.steps.neatSteps} | ${r.hooper?.total ?? '—'} |`;
    });

    return [
      `# Venu 4 Health Lab — 最新晨間簡報 (${latestRec.date})`,
      '',
      `- **今日燈號**：${readiness.light.toUpperCase()}（四象限：${readiness.quadrant}）`,
      `- **處方建議**：${readiness.prescription}`,
      `- **60d SWC (ln rMSSD)**：${latestHrv.swcLowMs?.toFixed(0) ?? '—'}–${latestHrv.swcHighMs?.toFixed(0) ?? '—'} ms | 7d 均 ${latestHrv.rolling7dMs?.toFixed(0) ?? '—'} ms | 7d CV% ${latestHrv.cv7dPct?.toFixed(1) ?? '—'}%`,
      `- **雙軌負荷**：軌道 A (sRPE-TL) 週 ${srpe[srpe.length - 1]!.weeklyTotalAu} AU / Uncoupled ACWR ${srpe[srpe.length - 1]!.uncoupledAcwr?.toFixed(2) ?? '校準中'}；軌道 B (有氧 hrTSS) CTL ${pmc[pmc.length - 1]!.ctl42d} / ATL ${pmc[pmc.length - 1]!.atl7d} / TSB ${pmc[pmc.length - 1]!.tsb}`,
      `- **體態與真實 NEAT**：EWMA ${body.ewma7dKg ?? '—'} kg (${body.weeklyChangePct ?? '—'}%/wk) | 真實 NEAT ${body.avgNeatSteps14d ?? '—'} 步/日`,
      '',
      '## 近 14 日摘要表',
      '| 日期 | HRV (ms) | RHR | 睡眠 (m) | 真實 NEAT | Hooper |',
      '| :--- | ---: | ---: | ---: | ---: | ---: |',
      ...recentRows,
    ].join('\n');
  }

  private renderReviewsMarkdown(): string {
    return [
      '# AI 跨模型共享顧問紀錄',
      '',
      ...this.memoryState.reviews.map(
        (r) =>
          `## ${r.date} · ${r.title} (${r.sourceAgent})\n\n${r.summary}\n\n- **行動項目**：${r.actionItems.join('；') || '無'}\n- **進行中約束**：${r.activeConstraints.join('；') || '無'}\n`
      ),
    ].join('\n');
  }

  private renderWeeklyCsv(): string {
    const header = 'date,hrv_ms,rhr_bpm,sleep_min,neat_steps,weight_kg,hooper_total';
    const rows = this.memoryState.records.map(
      (r) =>
        `${r.date},${r.garmin.hrvNightMs ?? ''},${r.garmin.restingHr ?? ''},${r.garmin.sleep.totalMinutes ?? ''},${r.garmin.steps.neatSteps},${r.garmin.weightKg ?? ''},${r.hooper?.total ?? ''}`
    );
    return [header, ...rows].join('\n');
  }

  private pushAudit(entry: Omit<AuditEntry, 'id' | 'timestamp'>): AuditEntry {
    const full: AuditEntry = {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.memoryState.auditLogs.unshift(full);
    this.memoryState.auditLogs = this.memoryState.auditLogs.slice(0, 50);
    return full;
  }

  /**
   * Upsert Garmin raw metrics ONLY from official Garmin sync (never exposed to Agent write tools).
   */
  async upsertGarminMetrics(metrics: DailyGarminMetrics[]): Promise<number> {
    await this.loadState();
    const byDate = new Map(this.memoryState.records.map((r) => [r.date, r]));
    for (const g of metrics) {
      const existing = byDate.get(g.date);
      if (existing) {
        existing.garmin = g;
      } else {
        byDate.set(g.date, {
          date: g.date,
          garmin: g,
          workoutContexts: [],
          behaviors: [],
        });
      }
    }
    this.memoryState.records = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    await this.persistState(metrics.map((m) => m.date));
    return metrics.length;
  }

  /** Controlled Write 1: Field-level merge Hooper check-in + explicit T-1/T behaviors with optimistic concurrency check */
  async writeDailyCheckin(params: {
    morningDate: string;
    hooper?: Partial<Pick<HooperCheckin, 'sleep' | 'stress' | 'fatigue' | 'doms' | 'note'>>;
    behaviors?: Array<{ behaviorDate: string; tag: string; dose?: string; note?: string }>;
    writtenBy: AgentSource;
    expectedVersion?: number;
    forceOverwrite?: boolean;
  }): Promise<{ record: DailyVaultRecord; audit: AuditEntry }> {
    await this.loadState();
    const rec = this.memoryState.records.find((r) => r.date === params.morningDate);
    if (!rec) throw new Error(`Record for morningDate ${params.morningDate} not found`);

    // Optimistic concurrency guard: prevent silent overwrites when an AI Agent modified the same day
    if (
      params.hooper &&
      params.expectedVersion !== undefined &&
      !params.forceOverwrite &&
      rec.hooper &&
      rec.hooper.version !== params.expectedVersion
    ) {
      throw new VersionConflictError({
        morningDate: params.morningDate,
        expectedVersion: params.expectedVersion,
        remoteHooper: structuredClone(rec.hooper),
        remoteBehaviors: structuredClone(rec.behaviors),
      });
    }

    const prevSnapshot = structuredClone({ hooper: rec.hooper, behaviors: rec.behaviors });
    const now = new Date().toISOString();

    if (params.hooper) {
      const base = rec.hooper ?? {
        morningDate: params.morningDate,
        sleep: 3,
        stress: 3,
        fatigue: 3,
        doms: 3,
        total: 12,
        writtenBy: params.writtenBy,
        updatedAt: now,
        version: 0,
      };
      const merged: HooperCheckin = {
        ...base,
        sleep: params.hooper.sleep ?? base.sleep,
        stress: params.hooper.stress ?? base.stress,
        fatigue: params.hooper.fatigue ?? base.fatigue,
        doms: params.hooper.doms ?? base.doms,
        note: params.hooper.note ?? base.note,
        total: 0,
        writtenBy: params.writtenBy,
        updatedAt: now,
        version: base.version + 1,
      };
      merged.total = merged.sleep + merged.stress + merged.fatigue + merged.doms;
      rec.hooper = merged;
    }

    if (params.behaviors && params.behaviors.length > 0) {
      for (const b of params.behaviors) {
        const exists = rec.behaviors.some(
          (x) => x.behaviorDate === b.behaviorDate && x.tag === b.tag
        );
        if (!exists) {
          const item: BehaviorEvent = {
            id: `beh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            behaviorDate: b.behaviorDate,
            tag: b.tag,
            dose: b.dose,
            note: b.note,
            writtenBy: params.writtenBy,
            updatedAt: now,
          };
          rec.behaviors.push(item);
        }
      }
    }

    const audit = this.pushAudit({
      writtenBy: params.writtenBy,
      tool: 'log_daily_checkin',
      targetPath: `daily/${params.morningDate.slice(0, 4)}/${params.morningDate}.json`,
      diffSummary: `更新 ${params.morningDate} Hooper=${rec.hooper?.total ?? '—'}/28 (v${rec.hooper?.version ?? 0})，標籤數=${rec.behaviors.length}`,
      previousSnapshot: { date: params.morningDate, ...prevSnapshot },
    });

    await this.persistState([params.morningDate]);
    return { record: rec, audit };
  }

  /** Controlled Write 2: Workout sRPE & Pain Context */
  async writeWorkoutContext(ctx: Omit<WorkoutContext, 'updatedAt'>): Promise<AuditEntry> {
    await this.loadState();
    const rec = this.memoryState.records.find((r) => r.date === ctx.date);
    if (!rec) throw new Error(`Record for date ${ctx.date} not found`);

    const prev = structuredClone(rec.workoutContexts);
    const full: WorkoutContext = { ...ctx, updatedAt: new Date().toISOString() };
    const idx = rec.workoutContexts.findIndex((w) => w.activityId === ctx.activityId);
    if (idx >= 0) rec.workoutContexts[idx] = full;
    else rec.workoutContexts.push(full);

    const audit = this.pushAudit({
      writtenBy: ctx.writtenBy,
      tool: 'log_workout_context',
      targetPath: `daily/${ctx.date.slice(0, 4)}/${ctx.date}.json`,
      diffSummary: `記錄活動 ${ctx.activityId} sRPE=${ctx.srpe}/10 (${ctx.srpe * ctx.durationMinutes} AU)`,
      previousSnapshot: { date: ctx.date, workoutContexts: prev },
    });
    await this.persistState([ctx.date]);
    return audit;
  }

  /** Controlled Write 3: Health Event (protects 60d SWC baseline) */
  async writeHealthEvent(
    event: Omit<HealthEvent, 'id' | 'updatedAt'>
  ): Promise<{ event: HealthEvent; audit: AuditEntry }> {
    await this.loadState();
    const full: HealthEvent = {
      ...event,
      id: `he-${Date.now()}`,
      updatedAt: new Date().toISOString(),
    };
    this.memoryState.healthEvents.push(full);
    const touchedDates: string[] = [];
    if (full.baselineExcluded) {
      for (const r of this.memoryState.records) {
        if (r.date >= full.startDate && r.date <= full.endDate) {
          r.garmin.dataQuality.baselineExcluded = true;
          r.garmin.dataQuality.exclusionReason = `${full.eventType}: ${full.note ?? '事件排除'}`;
          touchedDates.push(r.date);
        }
      }
    }
    const audit = this.pushAudit({
      writtenBy: event.writtenBy,
      tool: 'log_health_event',
      targetPath: 'analytics/health_events.json',
      diffSummary: `標記健康事件 ${full.eventType} (${full.startDate}~${full.endDate}, 基線排除=${full.baselineExcluded})`,
    });
    await this.persistState(touchedDates);
    return { event: full, audit };
  }

  /** Controlled Write 4: Body & Nutrition Pulse */
  async writeBodyPulse(pulse: Omit<BodyNutritionPulse, 'updatedAt'>): Promise<AuditEntry> {
    await this.loadState();
    const rec = this.memoryState.records.find((r) => r.date === pulse.date);
    if (!rec) throw new Error(`Record for date ${pulse.date} not found`);
    rec.bodyPulse = { ...rec.bodyPulse, ...pulse, updatedAt: new Date().toISOString() };
    const audit = this.pushAudit({
      writtenBy: pulse.writtenBy,
      tool: 'log_body_and_nutrition_pulse',
      targetPath: `daily/${pulse.date.slice(0, 4)}/${pulse.date}.json`,
      diffSummary: `更新體態與營養脈動（腰圍=${pulse.waistCm ?? '—'}cm, 蛋白達標=${pulse.proteinHit ?? '—'}）`,
    });
    await this.persistState([pulse.date]);
    return audit;
  }

  /** Controlled Write: Mark a night as unworn so it never pollutes 60d SWC baseline */
  async markUnwornNight(date: string, writtenBy: AgentSource): Promise<AuditEntry> {
    await this.loadState();
    const rec = this.memoryState.records.find((r) => r.date === date);
    if (!rec) throw new Error(`Record for date ${date} not found`);
    rec.garmin.dataQuality.validNight = false;
    rec.garmin.dataQuality.baselineExcluded = true;
    rec.garmin.dataQuality.exclusionReason = '使用者標記昨夜未配戴';
    const audit = this.pushAudit({
      writtenBy,
      tool: 'mark_unworn_night',
      targetPath: `daily/${date.slice(0, 4)}/${date}.json`,
      diffSummary: `標記 ${date} 為未戴錶夜（已排除 60d SWC 基線）`,
    });
    await this.persistState([date]);
    return audit;
  }

  /** Controlled Write 5: Save AI Consult Review (Cross-model shared memory) */
  async saveAiReview(review: Omit<AiConsultReview, 'id' | 'createdAt'>): Promise<AiConsultReview> {
    await this.loadState();
    const full: AiConsultReview = {
      ...review,
      id: `rev-${Date.now()}`,
      createdAt: new Date().toISOString(),
    };
    this.memoryState.reviews.unshift(full);
    this.pushAudit({
      writtenBy: review.sourceAgent,
      tool: 'save_ai_review',
      targetPath: 'reviews/ai_consult_log.json',
      diffSummary: `新增顧問結論：${full.title}（約束 ${full.activeConstraints.length} 條）`,
    });
    await this.persistState([review.date]);
    return full;
  }

  /** Controlled Write 6: Create or update N-of-1 Experiment & Adherence */
  async manageExperiment(params: {
    action: 'create' | 'log_adherence' | 'complete';
    experimentId?: string;
    title?: string;
    hypothesis?: string;
    startDate?: string;
    durationDays?: number;
    primaryMetric?: Nof1Experiment['primaryMetric'];
    adherenceDate?: string;
    adhered?: 'yes' | 'no' | 'partial';
    writtenBy: AgentSource;
  }): Promise<Nof1Experiment> {
    await this.loadState();
    const now = new Date().toISOString();

    if (params.action === 'create') {
      const exp: Nof1Experiment = {
        id: `exp-${Date.now()}`,
        title: params.title ?? '未命名實驗',
        hypothesis: params.hypothesis ?? '',
        startDate: params.startDate ?? now.slice(0, 10),
        durationDays: params.durationDays ?? 14,
        primaryMetric: params.primaryMetric ?? 'ln_rmssd',
        status: 'active',
        createdBy: params.writtenBy,
        adherenceLog: {},
        createdAt: now,
        updatedAt: now,
      };
      this.memoryState.experiments.unshift(exp);
      this.pushAudit({
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'analytics/experiments.json',
        diffSummary: `建立 14 天 N-of-1 實驗：${exp.title}（主指標 ${exp.primaryMetric}）`,
      });
      await this.persistState();
      return exp;
    }

    const exp =
      this.memoryState.experiments.find((e) => e.id === params.experimentId) ??
      this.memoryState.experiments.find((e) => e.status === 'active');
    if (!exp) throw new Error('Active experiment not found');

    if (params.action === 'log_adherence' && params.adherenceDate && params.adhered) {
      exp.adherenceLog[params.adherenceDate] = params.adhered;
      exp.updatedAt = now;
      this.pushAudit({
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'analytics/experiments.json',
        diffSummary: `記錄實驗「${exp.title}」${params.adherenceDate} 依從度：${params.adhered}`,
      });
    } else if (params.action === 'complete') {
      exp.status = 'completed';
      exp.updatedAt = now;
      this.pushAudit({
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'analytics/experiments.json',
        diffSummary: `結案 N-of-1 實驗：${exp.title}`,
      });
    }

    await this.persistState();
    return exp;
  }

  /** Controlled Write 7: Update Physiology Profile */
  async updateProfile(
    patch: Partial<PhysiologyProfile>,
    writtenBy: AgentSource
  ): Promise<PhysiologyProfile> {
    await this.loadState();
    this.memoryState.profile = { ...this.memoryState.profile, ...patch };
    this.pushAudit({
      writtenBy,
      tool: 'update_physiology_profile',
      targetPath: 'config/settings.json',
      diffSummary: `更新生理參數（${Object.keys(patch).join(', ')}）`,
    });
    await this.persistState();
    return this.memoryState.profile;
  }

  /** Undo an auditable write entry */
  async undoAuditEntry(auditId: string): Promise<AuditEntry> {
    await this.loadState();
    const entry = this.memoryState.auditLogs.find((a) => a.id === auditId);
    if (!entry) throw new Error(`Audit entry ${auditId} not found`);

    let touchedDate: string | undefined;
    if (!entry.undone && entry.previousSnapshot && typeof entry.previousSnapshot === 'object') {
      const snap = entry.previousSnapshot as {
        date?: string;
        hooper?: HooperCheckin;
        behaviors?: BehaviorEvent[];
        workoutContexts?: WorkoutContext[];
      };
      touchedDate = snap.date;
      const rec = snap.date ? this.memoryState.records.find((r) => r.date === snap.date) : undefined;
      if (rec) {
        if ('hooper' in snap) rec.hooper = snap.hooper;
        if ('behaviors' in snap && snap.behaviors) rec.behaviors = snap.behaviors;
        if ('workoutContexts' in snap && snap.workoutContexts) {
          rec.workoutContexts = snap.workoutContexts;
        }
      }
    }
    entry.undone = true;
    await this.persistState(touchedDate ? [touchedDate] : undefined);
    return entry;
  }

  /** Compute full analytics bundle for REST API & MCP tools */
  async computeDashboardBundle() {
    const state = await this.loadState();
    const hrvSeries = computeHrvSeries(state.records);
    const srpeTrack = computeSrpeLoadTrack(state.records);
    const pmcTrack = computeAerobicPmcTrack(state.records, state.profile);
    const zones = computeAerobicZoneDistribution(state.records, 28);
    const sleep = computeSleepAnalytics(state.records, state.profile.sleepTargetMinutes);
    const body = computeBodyAnalytics(state.records, state.profile);
    const attribution = computeLagAttribution(state.records);
    const readiness = computeDailyReadiness({
      records: state.records,
      hrvSeries,
      srpeTrack,
      sleep,
      body,
      profile: state.profile,
      healthEvents: state.healthEvents,
    });

    return {
      storageMode: state.storageMode,
      profile: state.profile,
      records: state.records,
      hrvSeries,
      srpeTrack,
      pmcTrack,
      zones,
      sleep,
      body,
      attribution,
      readiness,
      healthEvents: state.healthEvents,
      reviews: state.reviews,
      experiments: state.experiments,
      auditLogs: state.auditLogs,
    };
  }
}
