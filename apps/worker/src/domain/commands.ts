import {
  type AgentSource,
  type AiConsultReview,
  type AuditEntry,
  type BehaviorEvent,
  type BodyNutritionPulse,
  type DailyGarminMetrics,
  type DailyVaultRecord,
  type DayFlags,
  type HealthConnectDailyPayload,
  type HealthEvent,
  type HooperCheckin,
  type Nof1Experiment,
  type PhysiologyProfile,
  type WorkoutContext,
  type WorkoutSummary,
  createEmptyDailyRecord,
  getTodayInTimezone,
  mergeGarminMetrics,
  mergeHealthConnectPayload,
  mergeWorkoutsOnlyIntoRecord,
} from '@venu4/shared';
import { computeFullAnalyticsBundle } from '../storage/exporters.js';
import type { VaultRepository } from '../storage/repository.js';
import { VersionConflictError, type DirtySyncScope, type VaultState } from '../storage/types.js';
import { stripUndefined } from './schemas.js';

interface TypedUndoSnapshot {
  kind:
    | 'checkin'
    | 'workout_context'
    | 'health_event'
    | 'body_pulse'
    | 'day_flag'
    | 'review'
    | 'experiment'
    | 'profile';
  date?: string;
  hooper?: HooperCheckin;
  behaviors?: BehaviorEvent[];
  workoutContexts?: WorkoutContext[];
  bodyPulse?: BodyNutritionPulse;
  dayFlags?: DayFlags;
  eventId?: string;
  affectedFlags?: Array<{ date: string; previous?: DayFlags }>;
  reviewId?: string;
  experimentId?: string;
  previousExperiment?: Nof1Experiment;
  previousProfile?: PhysiologyProfile;
}

/**
 * Clean domain command service decoupled from Google Drive / SQLite storage mechanics.
 * Guarantees:
 * - Zero `undefined` overwrites on partial patches.
 * - Never fabricates a default Hooper record when only behavior tags are logged.
 * - User/Agent flags live in decoupled `dayFlags`, untouched by Garmin re-syncs.
 * - True Undo across ALL write types with unlimited monthly audit logs.
 */
export class VaultService {
  constructor(private readonly repo: VaultRepository) {}

  private ensureRecord(state: VaultState, date: string): DailyVaultRecord {
    let rec = state.records.find((r) => r.date === date);
    if (!rec) {
      rec = createEmptyDailyRecord(date);
      state.records.push(rec);
      state.records.sort((a, b) => a.date.localeCompare(b.date));
    }
    return rec;
  }

  private pushAudit(
    state: VaultState,
    entry: Omit<AuditEntry, 'id' | 'timestamp'>
  ): AuditEntry {
    const full: AuditEntry = {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    state.auditLogs.unshift(full);
    return full;
  }

  async getState(): Promise<VaultState> {
    return this.repo.load();
  }

  async computeDashboardBundle() {
    const state = await this.repo.load();
    return computeFullAnalyticsBundle(state);
  }

  /**
   * Upsert Garmin raw metrics ONLY from official Garmin sync (never exposed to Agent write tools).
   * Uses non-null field merge and strictly preserves decoupled `dayFlags`.
   */
  async upsertGarminMetrics(
    metrics: DailyGarminMetrics[],
    rawByDate?: Record<string, unknown>,
    syncError?: string
  ): Promise<{ updated: number; months: string[] }> {
    const state = await this.repo.load();
    const byDate = new Map(state.records.map((r) => [r.date, r]));
    const touchedMonths = new Set<string>();

    for (const g of metrics) {
      touchedMonths.add(g.date.slice(0, 7));
      const existing = byDate.get(g.date);
      if (existing) {
        existing.garmin = mergeGarminMetrics(existing.garmin, g);
        const srcs = new Set(existing.sources ?? []);
        srcs.add('garmin');
        existing.sources = [...srcs];
      } else {
        const rec: DailyVaultRecord = {
          date: g.date,
          garmin: g,
          sources: ['garmin'],
          workoutContexts: [],
          behaviors: [],
        };
        byDate.set(g.date, rec);
      }
    }

    state.records = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    state.syncStatus.lastGarminSyncAt = new Date().toISOString();

    // Schema-drift guard: warn if >= 3 consecutive recent days have steps > 1000 (watch worn) yet null HRV & sleep
    const recent3 = state.records.slice(-3);
    const suspectedDrift =
      recent3.length === 3 &&
      recent3.every(
        (r) =>
          !r.dayFlags?.unworn &&
          r.garmin.steps.total > 1000 &&
          r.garmin.hrvNightMs === null &&
          r.garmin.sleep.totalMinutes === null
      );
    state.syncStatus.lastGarminError =
      syncError ??
      (suspectedDrift
        ? '偵測到連續 3 天有步數但夜間 HRV/睡眠皆為空，建議在設定頁點擊「診斷 Garmin API」檢查欄位是否變更'
        : undefined);

    // Group raw payloads by month for Drive raw/ archiving
    const rawByMonth = new Map<string, Record<string, unknown>>();
    if (rawByDate) {
      for (const [date, payload] of Object.entries(rawByDate)) {
        const ym = date.slice(0, 7);
        const bucket = rawByMonth.get(ym) ?? {};
        bucket[date] = payload;
        rawByMonth.set(ym, bucket);
      }
    }

    const dirty: DirtySyncScope = {
      meta: true,
      months: [...touchedMonths],
      rawGarminMonths: [...rawByMonth.entries()].map(([month, payloads]) => ({ month, payloads })),
      llmExports: true,
    };

    await this.repo.save(state, dirty);
    return { updated: metrics.length, months: [...touchedMonths] };
  }

  /**
   * Activity-only Garmin sync (supports up to 365 days in a single lightweight request).
   * - Strictly preserves existing HRV, sleep, stress, BB, dayFlags, hooper, behaviors, bodyPulse, and workoutContexts.
   * - Marks newly created historical activity-only days as `validNight: false, baselineExcluded: true`.
   * - Updates `syncStatus.lastActivitySyncAt` & `activityCoverageStartDate` and defers Drive sync when >3 months touched.
   */
  async upsertGarminActivities(
    workoutsByDate: Record<string, WorkoutSummary[]>,
    coverageStartDate?: string
  ): Promise<{ daysTouched: number; months: string[]; driveSyncDeferred: boolean }> {
    const state = await this.repo.load();
    const byDate = new Map(state.records.map((r) => [r.date, r]));
    const touchedMonths = new Set<string>();
    const nowIso = new Date().toISOString();
    let daysTouched = 0;

    for (const [date, workouts] of Object.entries(workoutsByDate)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(workouts) || workouts.length === 0) {
        continue;
      }
      touchedMonths.add(date.slice(0, 7));
      const merged = mergeWorkoutsOnlyIntoRecord(byDate.get(date), date, workouts, nowIso);
      byDate.set(date, merged);
      daysTouched += 1;
    }

    state.records = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    state.syncStatus.lastActivitySyncAt = nowIso;
    if (coverageStartDate && /^\d{4}-\d{2}-\d{2}$/.test(coverageStartDate)) {
      const prev = state.syncStatus.activityCoverageStartDate;
      state.syncStatus.activityCoverageStartDate =
        !prev || coverageStartDate < prev ? coverageStartDate : prev;
    }

    const monthsArr = [...touchedMonths];
    const deferDriveSync = monthsArr.length > 3;
    const dirty: DirtySyncScope = {
      meta: true,
      months: monthsArr,
      llmExports: monthsArr.length > 0,
      deferDriveSync,
    };

    await this.repo.save(state, dirty);
    return { daysTouched, months: monthsArr, driveSyncDeferred: deferDriveSync };
  }

  /**
   * Multi-source ingestion for Android Health Connect (weight, body fat, steps, workouts, sleep/HRV fallback).
   */
  async ingestHealthConnect(
    payloads: HealthConnectDailyPayload[]
  ): Promise<{ updated: number; months: string[]; audit: AuditEntry }> {
    const state = await this.repo.load();
    const byDate = new Map(state.records.map((r) => [r.date, r]));
    const touchedMonths = new Set<string>();
    const rawByMonth = new Map<string, Record<string, unknown>>();
    const nowIso = new Date().toISOString();

    for (const hc of payloads) {
      const ym = hc.date.slice(0, 7);
      touchedMonths.add(ym);
      const merged = mergeHealthConnectPayload(byDate.get(hc.date), hc, nowIso);
      byDate.set(hc.date, merged);
      const rawBucket = rawByMonth.get(ym) ?? {};
      rawBucket[hc.date] = hc;
      rawByMonth.set(ym, rawBucket);
    }

    state.records = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    state.syncStatus.lastHealthConnectSyncAt = nowIso;

    const audit = this.pushAudit(state, {
      writtenBy: 'health_connect',
      tool: 'ingest_health_connect',
      targetPath: `monthly/${[...touchedMonths].join(',')}.json`,
      diffSummary: `匯入 Android Health Connect ${payloads.length} 天紀錄（已與 Garmin 智慧合併）`,
    });

    await this.repo.save(state, {
      meta: true,
      months: [...touchedMonths],
      rawHcMonths: [...rawByMonth.entries()].map(([month, data]) => ({ month, payloads: data })),
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return { updated: payloads.length, months: [...touchedMonths], audit };
  }

  /** Controlled Write 1: Hooper check-in + T-1/T behaviors with optimistic concurrency & zero fake Hooper */
  async writeDailyCheckin(params: {
    morningDate: string;
    hooper?: Partial<Pick<HooperCheckin, 'sleep' | 'stress' | 'fatigue' | 'doms' | 'note'>>;
    behaviors?: Array<{ behaviorDate: string; tag: string; dose?: string; note?: string }>;
    replaceBehaviors?: boolean;
    writtenBy: AgentSource;
    expectedVersion?: number;
    forceOverwrite?: boolean;
  }): Promise<{ record: DailyVaultRecord; audit: AuditEntry }> {
    const state = await this.repo.load();
    const rec = this.ensureRecord(state, params.morningDate);

    const cleanHooper = params.hooper ? stripUndefined(params.hooper) : {};
    const hasHooperPatch = Object.keys(cleanHooper).length > 0;

    // Optimistic concurrency guard
    if (
      hasHooperPatch &&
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

    const prevSnapshot: TypedUndoSnapshot = {
      kind: 'checkin',
      date: params.morningDate,
      hooper: structuredClone(rec.hooper),
      behaviors: structuredClone(rec.behaviors),
    };
    const now = new Date().toISOString();

    // Only create or update Hooper when actual Hooper fields were supplied!
    if (hasHooperPatch) {
      const base = rec.hooper ?? {
        morningDate: params.morningDate,
        sleep: cleanHooper.sleep ?? 3,
        stress: cleanHooper.stress ?? 3,
        fatigue: cleanHooper.fatigue ?? 3,
        doms: cleanHooper.doms ?? 3,
        total: 0,
        writtenBy: params.writtenBy,
        updatedAt: now,
        version: 0,
      };
      const merged: HooperCheckin = {
        ...base,
        ...cleanHooper,
        total: 0,
        writtenBy: params.writtenBy,
        updatedAt: now,
        version: base.version + 1,
      };
      merged.total = merged.sleep + merged.stress + merged.fatigue + merged.doms;
      rec.hooper = merged;
    }

    if (params.behaviors !== undefined) {
      if (params.replaceBehaviors) {
        // Full replacement semantics for Web UI (supports removing unchecked tags!)
        const deduped: BehaviorEvent[] = [];
        const seen = new Set<string>();
        for (const b of params.behaviors) {
          const key = `${b.behaviorDate}::${b.tag}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const existing = rec.behaviors.find(
            (x) => x.behaviorDate === b.behaviorDate && x.tag === b.tag
          );
          deduped.push(
            existing ?? {
              id: `beh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              behaviorDate: b.behaviorDate,
              tag: b.tag,
              dose: b.dose,
              note: b.note,
              writtenBy: params.writtenBy,
              updatedAt: now,
            }
          );
        }
        rec.behaviors = deduped;
      } else if (params.behaviors.length > 0) {
        // Safe append semantics for MCP agents
        for (const b of params.behaviors) {
          const exists = rec.behaviors.some(
            (x) => x.behaviorDate === b.behaviorDate && x.tag === b.tag
          );
          if (!exists) {
            rec.behaviors.push({
              id: `beh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              behaviorDate: b.behaviorDate,
              tag: b.tag,
              dose: b.dose,
              note: b.note,
              writtenBy: params.writtenBy,
              updatedAt: now,
            });
          }
        }
      }
    }

    const audit = this.pushAudit(state, {
      writtenBy: params.writtenBy,
      tool: 'log_daily_checkin',
      targetPath: `monthly/${params.morningDate.slice(0, 7)}.json`,
      diffSummary: `更新 ${params.morningDate} Hooper=${rec.hooper ? `${rec.hooper.total}/28 (v${rec.hooper.version})` : '未更動'}，標籤數=${rec.behaviors.length}`,
      previousSnapshot: prevSnapshot,
    });

    await this.repo.save(state, {
      months: [params.morningDate.slice(0, 7)],
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return { record: rec, audit };
  }

  /** Controlled Write 2: Workout sRPE & Pain Context */
  async writeWorkoutContext(ctx: Omit<WorkoutContext, 'updatedAt'>): Promise<AuditEntry> {
    const state = await this.repo.load();
    const rec = this.ensureRecord(state, ctx.date);

    const prevSnapshot: TypedUndoSnapshot = {
      kind: 'workout_context',
      date: ctx.date,
      workoutContexts: structuredClone(rec.workoutContexts),
    };
    const full: WorkoutContext = { ...ctx, updatedAt: new Date().toISOString() };
    const idx = rec.workoutContexts.findIndex((w) => w.activityId === ctx.activityId);
    if (idx >= 0) rec.workoutContexts[idx] = full;
    else rec.workoutContexts.push(full);

    const extraParts: string[] = [];
    if (ctx.totalSets) extraParts.push(`${ctx.totalSets}組`);
    if (typeof ctx.rir === 'number') extraParts.push(`RIR ${ctx.rir}`);
    if (ctx.muscleGroups?.length) extraParts.push(ctx.muscleGroups.join('/'));
    const extraStr = extraParts.length > 0 ? ` [${extraParts.join(' · ')}]` : '';

    const audit = this.pushAudit(state, {
      writtenBy: ctx.writtenBy,
      tool: 'log_workout_context',
      targetPath: `monthly/${ctx.date.slice(0, 7)}.json`,
      diffSummary: `記錄活動 ${ctx.activityId} (${ctx.modality}) sRPE=${ctx.srpe}/10 (${ctx.srpe * ctx.durationMinutes} AU)${extraStr}`,
      previousSnapshot: prevSnapshot,
    });

    await this.repo.save(state, {
      months: [ctx.date.slice(0, 7)],
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return audit;
  }

  /** Controlled Write 3: Health Event (writes decoupled dayFlags; NEVER mutates garmin raw payload) */
  async writeHealthEvent(
    event: Omit<HealthEvent, 'id' | 'updatedAt'>
  ): Promise<{ event: HealthEvent; audit: AuditEntry }> {
    const state = await this.repo.load();
    const now = new Date().toISOString();
    const full: HealthEvent = {
      ...event,
      id: `he-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      updatedAt: now,
    };
    state.healthEvents.unshift(full);

    const touchedMonths = new Set<string>();
    const affectedFlags: Array<{ date: string; previous?: DayFlags }> = [];
    if (full.baselineExcluded) {
      let cursor = new Date(full.startDate + 'T00:00:00Z');
      const end = new Date(full.endDate + 'T00:00:00Z');
      let safety = 0;
      while (cursor <= end && safety < 90) {
        const d = cursor.toISOString().slice(0, 10);
        const rec = this.ensureRecord(state, d);
        affectedFlags.push({ date: d, previous: structuredClone(rec.dayFlags) });
        rec.dayFlags = {
          ...(rec.dayFlags ?? { writtenBy: event.writtenBy, updatedAt: now }),
          baselineExcluded: true,
          exclusionReason: `${full.eventType}: ${full.note ?? '事件排除'}`,
          writtenBy: event.writtenBy,
          updatedAt: now,
        };
        touchedMonths.add(d.slice(0, 7));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
        safety += 1;
      }
    }

    const prevSnapshot: TypedUndoSnapshot = {
      kind: 'health_event',
      eventId: full.id,
      affectedFlags,
    };

    const audit = this.pushAudit(state, {
      writtenBy: event.writtenBy,
      tool: 'log_health_event',
      targetPath: 'state/meta.json',
      diffSummary: `標記健康事件 ${full.eventType} (${full.startDate}~${full.endDate}, 基線排除=${full.baselineExcluded})`,
      previousSnapshot: prevSnapshot,
    });

    await this.repo.save(state, {
      meta: true,
      months: [...touchedMonths],
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return { event: full, audit };
  }

  /** Controlled Write 4: Body & Nutrition Pulse (strips undefined so untouched fields are preserved) */
  async writeBodyPulse(pulse: Omit<BodyNutritionPulse, 'updatedAt'>): Promise<AuditEntry> {
    const state = await this.repo.load();
    const rec = this.ensureRecord(state, pulse.date);
    const prevSnapshot: TypedUndoSnapshot = {
      kind: 'body_pulse',
      date: pulse.date,
      bodyPulse: structuredClone(rec.bodyPulse),
    };

    const cleanPatch = stripUndefined(pulse);
    rec.bodyPulse = {
      ...(rec.bodyPulse ?? { date: pulse.date, writtenBy: pulse.writtenBy, updatedAt: '' }),
      ...cleanPatch,
      date: pulse.date,
      writtenBy: pulse.writtenBy,
      updatedAt: new Date().toISOString(),
    };

    const audit = this.pushAudit(state, {
      writtenBy: pulse.writtenBy,
      tool: 'log_body_and_nutrition_pulse',
      targetPath: `monthly/${pulse.date.slice(0, 7)}.json`,
      diffSummary: `更新體態與營養脈動（腰圍=${rec.bodyPulse.waistCm ?? '—'}cm, 體脂=${rec.bodyPulse.bodyFatPct ?? '—'}%, 蛋白達標=${rec.bodyPulse.proteinHit ?? '—'}）`,
      previousSnapshot: prevSnapshot,
    });

    await this.repo.save(state, {
      months: [pulse.date.slice(0, 7)],
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return audit;
  }

  /** Controlled Write: Mark or unmark unworn night in decoupled dayFlags (never wiped by Garmin sync!) */
  async markUnwornNight(
    date: string,
    writtenBy: AgentSource,
    unworn = true
  ): Promise<AuditEntry> {
    const state = await this.repo.load();
    const rec = this.ensureRecord(state, date);
    const prevSnapshot: TypedUndoSnapshot = {
      kind: 'day_flag',
      date,
      dayFlags: structuredClone(rec.dayFlags),
    };

    const now = new Date().toISOString();
    rec.dayFlags = {
      ...(rec.dayFlags ?? { writtenBy, updatedAt: now }),
      unworn,
      baselineExcluded: unworn ? true : rec.dayFlags?.baselineExcluded,
      exclusionReason: unworn ? '使用者標記昨夜未配戴' : undefined,
      writtenBy,
      updatedAt: now,
    };

    const audit = this.pushAudit(state, {
      writtenBy,
      tool: 'mark_unworn_night',
      targetPath: `monthly/${date.slice(0, 7)}.json`,
      diffSummary: unworn
        ? `標記 ${date} 為未戴錶夜（獨立旗標已排除 60d SWC 基線）`
        : `取消 ${date} 未戴錶夜標記`,
      previousSnapshot: prevSnapshot,
    });

    await this.repo.save(state, {
      months: [date.slice(0, 7)],
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return audit;
  }

  /** Controlled Write 5: Save AI Consult Review */
  async saveAiReview(review: Omit<AiConsultReview, 'id' | 'createdAt'>): Promise<AiConsultReview> {
    const state = await this.repo.load();
    const full: AiConsultReview = {
      ...review,
      id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: new Date().toISOString(),
    };
    state.reviews.unshift(full);
    const prevSnapshot: TypedUndoSnapshot = { kind: 'review', reviewId: full.id };
    const audit = this.pushAudit(state, {
      writtenBy: review.sourceAgent,
      tool: 'save_ai_review',
      targetPath: 'state/meta.json',
      diffSummary: `新增顧問結論：${full.title}（約束 ${full.activeConstraints.length} 條）`,
      previousSnapshot: prevSnapshot,
    });
    await this.repo.save(state, {
      meta: true,
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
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
    const state = await this.repo.load();
    const now = new Date().toISOString();

    if (params.action === 'create') {
      const exp: Nof1Experiment = {
        id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: params.title ?? '未命名實驗',
        hypothesis: params.hypothesis ?? '',
        startDate: params.startDate ?? getTodayInTimezone(state.profile.timezone),
        durationDays: params.durationDays ?? 14,
        primaryMetric: params.primaryMetric ?? 'ln_rmssd',
        status: 'active',
        createdBy: params.writtenBy,
        adherenceLog: {},
        createdAt: now,
        updatedAt: now,
      };
      state.experiments.unshift(exp);
      const audit = this.pushAudit(state, {
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'state/meta.json',
        diffSummary: `建立 ${exp.durationDays} 天 N-of-1 實驗：${exp.title}（主指標 ${exp.primaryMetric}）`,
        previousSnapshot: { kind: 'experiment', experimentId: exp.id } satisfies TypedUndoSnapshot,
      });
      await this.repo.save(state, {
        meta: true,
        auditMonths: [audit.timestamp.slice(0, 7)],
        llmExports: true,
      });
      return exp;
    }

    const exp =
      state.experiments.find((e) => e.id === params.experimentId) ??
      state.experiments.find((e) => e.status === 'active');
    if (!exp) throw new Error('Active experiment not found');

    const prevExp = structuredClone(exp);
    if (params.action === 'log_adherence' && params.adherenceDate && params.adhered) {
      exp.adherenceLog[params.adherenceDate] = params.adhered;
      exp.updatedAt = now;
      const audit = this.pushAudit(state, {
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'state/meta.json',
        diffSummary: `記錄實驗「${exp.title}」${params.adherenceDate} 依從度：${params.adhered}`,
        previousSnapshot: {
          kind: 'experiment',
          experimentId: exp.id,
          previousExperiment: prevExp,
        } satisfies TypedUndoSnapshot,
      });
      await this.repo.save(state, {
        meta: true,
        auditMonths: [audit.timestamp.slice(0, 7)],
        llmExports: true,
      });
    } else if (params.action === 'complete') {
      exp.status = 'completed';
      exp.updatedAt = now;
      const audit = this.pushAudit(state, {
        writtenBy: params.writtenBy,
        tool: 'manage_experiment',
        targetPath: 'state/meta.json',
        diffSummary: `結案 N-of-1 實驗：${exp.title}`,
        previousSnapshot: {
          kind: 'experiment',
          experimentId: exp.id,
          previousExperiment: prevExp,
        } satisfies TypedUndoSnapshot,
      });
      await this.repo.save(state, {
        meta: true,
        auditMonths: [audit.timestamp.slice(0, 7)],
        llmExports: true,
      });
    }

    return exp;
  }

  /** Controlled Write 7: Update Physiology Profile (strips undefined so untouched fields are NEVER wiped) */
  async updateProfile(
    patch: Partial<PhysiologyProfile>,
    writtenBy: AgentSource
  ): Promise<PhysiologyProfile> {
    const state = await this.repo.load();
    const prevProfile = structuredClone(state.profile);
    const cleanPatch = stripUndefined(patch);
    if (cleanPatch.garminKeyExpiresAt === '') {
      delete cleanPatch.garminKeyExpiresAt;
      delete state.profile.garminKeyExpiresAt;
    }
    state.profile = { ...state.profile, ...cleanPatch };
    const audit = this.pushAudit(state, {
      writtenBy,
      tool: 'update_physiology_profile',
      targetPath: 'state/meta.json',
      diffSummary: `更新生理參數（${Object.keys(cleanPatch).join(', ') || '無變更'}）`,
      previousSnapshot: { kind: 'profile', previousProfile: prevProfile } satisfies TypedUndoSnapshot,
    });
    await this.repo.save(state, {
      meta: true,
      auditMonths: [audit.timestamp.slice(0, 7)],
      llmExports: true,
    });
    return state.profile;
  }

  /** True Undo across ALL write types (append-only reversal semantics + increments Hooper version) */
  async undoAuditEntry(auditId: string): Promise<AuditEntry> {
    const state = await this.repo.load();
    const entry = state.auditLogs.find((a) => a.id === auditId);
    if (!entry) throw new Error(`Audit entry ${auditId} not found`);
    if (entry.undone) return entry;

    const dirty: DirtySyncScope = {
      auditMonths: [entry.timestamp.slice(0, 7)],
      llmExports: true,
    };
    const touchedMonths = new Set<string>();

    if (entry.previousSnapshot && typeof entry.previousSnapshot === 'object') {
      const snap = entry.previousSnapshot as Partial<TypedUndoSnapshot>;
      if (snap.kind === 'checkin' && snap.date) {
        const rec = state.records.find((r) => r.date === snap.date);
        if (rec) {
          const nextVer = (rec.hooper?.version ?? 0) + 1;
          rec.hooper = snap.hooper ? { ...snap.hooper, version: nextVer } : undefined;
          rec.behaviors = snap.behaviors ?? [];
          touchedMonths.add(snap.date.slice(0, 7));
        }
      } else if (snap.kind === 'workout_context' && snap.date) {
        const rec = state.records.find((r) => r.date === snap.date);
        if (rec) {
          rec.workoutContexts = snap.workoutContexts ?? [];
          touchedMonths.add(snap.date.slice(0, 7));
        }
      } else if (snap.kind === 'body_pulse' && snap.date) {
        const rec = state.records.find((r) => r.date === snap.date);
        if (rec) {
          rec.bodyPulse = snap.bodyPulse;
          touchedMonths.add(snap.date.slice(0, 7));
        }
      } else if (snap.kind === 'day_flag' && snap.date) {
        const rec = state.records.find((r) => r.date === snap.date);
        if (rec) {
          rec.dayFlags = snap.dayFlags;
          touchedMonths.add(snap.date.slice(0, 7));
        }
      } else if (snap.kind === 'health_event' && snap.eventId) {
        state.healthEvents = state.healthEvents.filter((e) => e.id !== snap.eventId);
        for (const af of snap.affectedFlags ?? []) {
          const rec = state.records.find((r) => r.date === af.date);
          if (rec) {
            rec.dayFlags = af.previous;
            touchedMonths.add(af.date.slice(0, 7));
          }
        }
        dirty.meta = true;
      } else if (snap.kind === 'review' && snap.reviewId) {
        state.reviews = state.reviews.filter((r) => r.id !== snap.reviewId);
        dirty.meta = true;
      } else if (snap.kind === 'experiment' && snap.experimentId) {
        if (snap.previousExperiment) {
          const idx = state.experiments.findIndex((e) => e.id === snap.experimentId);
          if (idx >= 0) state.experiments[idx] = snap.previousExperiment;
        } else {
          state.experiments = state.experiments.filter((e) => e.id !== snap.experimentId);
        }
        dirty.meta = true;
      } else if (snap.kind === 'profile' && snap.previousProfile) {
        state.profile = snap.previousProfile;
        dirty.meta = true;
      }
    }

    entry.undone = true;
    if (touchedMonths.size > 0) dirty.months = [...touchedMonths];
    await this.repo.save(state, dirty);
    return entry;
  }
}
