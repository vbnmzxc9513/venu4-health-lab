import {
  type AgentSource,
  classifyWorkoutSport,
  computeSportBreakdown,
  computeSportWindowAnalytics,
  estimateAutoWorkoutSrpe,
  getTodayInTimezone,
  shiftIsoDate,
  type SportTimeWindow,
} from '@venu4/shared';
import { z } from 'zod';
import type { VaultService } from './domain/commands.js';
import {
  AiReviewInputSchema,
  BodyPulseInputSchema,
  CheckinInputSchema,
  ExperimentInputSchema,
  HealthEventInputSchema,
  ProfilePatchSchema,
  WorkoutContextInputSchema,
  parseOrThrow,
} from './domain/schemas.js';
import type { GarminPersonalApiClient } from './garmin.js';
import type { AuthContext } from './oauth.js';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpResponseEnvelope {
  status: number;
  body: Record<string, unknown> | null;
}

/** Minimal Vault gateway interface satisfied by both VaultService and DurableObject proxy */
export type McpVaultGateway = Pick<
  VaultService,
  | 'computeDashboardBundle'
  | 'upsertGarminMetrics'
  | 'writeDailyCheckin'
  | 'writeWorkoutContext'
  | 'writeHealthEvent'
  | 'writeBodyPulse'
  | 'saveAiReview'
  | 'manageExperiment'
  | 'updateProfile'
>;

interface ToolSpec {
  name: string;
  requiredScope: 'health:read' | 'health:write';
  description: string;
  inputSchema: Record<string, unknown>;
  run: (
    args: Record<string, unknown>,
    ctx: {
      vault: McpVaultGateway;
      garminClient: GarminPersonalApiClient | null;
      actor: AgentSource;
    }
  ) => Promise<unknown>;
}

const EmptyArgsSchema = z.object({}).passthrough();

export const MCP_TOOL_REGISTRY: ToolSpec[] = [
  // READ TOOLS
  {
    name: 'get_today_briefing',
    requiredScope: 'health:read',
    description:
      'Read today readiness light, corrected HRV x RHR 4-quadrant, 60d ln(rMSSD) SWC band, clinical red flags, dual-track load, daytime nap/recharge, active cross-model constraints, sync status, and today Hooper check-in.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (_args, { vault }) => {
      const b = await vault.computeDashboardBundle();
      const latestRec = b.records[b.records.length - 1] ?? null;
      const latestHrv = b.hrvSeries[b.hrvSeries.length - 1] ?? null;
      const latestSrpe = b.srpeTrack[b.srpeTrack.length - 1] ?? null;
      const latestPmc = b.pmcTrack[b.pmcTrack.length - 1] ?? null;
      const g = latestRec?.garmin ?? null;
      const activeConstraints = b.reviews
        .slice(0, 3)
        .flatMap((r) => r.activeConstraints)
        .slice(0, 5);
      return {
        date: latestRec?.date ?? b.readiness.date,
        storageMode: b.storageMode,
        syncStatus: b.syncStatus,
        readiness: b.readiness,
        hrv: latestHrv,
        dailyTelemetry: g
          ? {
              steps: g.steps,
              calories: g.calories ?? null,
              intensityMinutes: g.intensityMinutes ?? null,
              heartRateRange: g.heartRateRange ?? null,
              restingHr: g.restingHr,
              hrvNightMs: g.hrvNightMs,
              bodyBattery: g.bodyBattery,
              stress: g.stress,
              sleep: g.sleep,
              respirationNightBrpm: g.respirationNightBrpm ?? null,
              spo2NightAvg: g.spo2NightAvg ?? null,
              weightKg: g.weightKg ?? null,
              bodyFatPct: g.bodyFatPct ?? latestRec?.bodyPulse?.bodyFatPct ?? null,
              bodyComposition: g.bodyComposition ?? null,
              workouts: g.workouts,
            }
          : null,
        sleep: b.sleep,
        loadTrackA_sRPE: latestSrpe,
        loadTrackB_aerobicPMC: latestPmc,
        aerobicZones: b.zones,
        sportBreakdown: b.sportBreakdown,
        body: b.body,
        dayFlags: latestRec?.dayFlags ?? null,
        sources: latestRec?.sources ?? [],
        hooper: latestRec?.hooper ?? null,
        behaviors: latestRec?.behaviors ?? [],
        activeConstraints,
        activeExperiments: b.experiments.filter((e) => e.status === 'active'),
      };
    },
  },
  {
    name: 'get_trends',
    requiredScope: 'health:read',
    description:
      'Read multi-day time series (7..365 days) including ln(rMSSD)/RHR/CV%, Track A sRPE-TL Uncoupled ACWR, Track B aerobic hrTSS PMC, compact dailySeries (sleep, BB, nightStress, Hooper, behaviors, workouts; capped at recent 30d with weeklySummary when days > 60), all-sports breakdown, sleep debt, and body EWMA/NEAT.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 30, range 7..365)' },
      },
    },
    run: async (args, { vault }) => {
      const parsed = parseOrThrow(
        z.object({ days: z.number().int().min(7).max(365).optional().default(30) }),
        args
      );
      const b = await vault.computeDashboardBundle();
      const latestDate = b.records[b.records.length - 1]?.date ?? '';
      const cutoff = latestDate ? shiftIsoDate(latestDate, -(parsed.days - 1)) : '';
      const windowRecs = latestDate ? b.records.filter((r) => r.date >= cutoff) : [];
      const srpeByDate = new Map(b.srpeTrack.map((s) => [s.date, s]));

      // Token-safe compact dailySeries: full window for <=60d, last 30d + weeklySummary for >60d
      const dailyCutoff =
        parsed.days > 60 && latestDate ? shiftIsoDate(latestDate, -29) : cutoff;
      const dailySeries = windowRecs
        .filter((r) => r.date >= dailyCutoff)
        .map((r) => {
          const g = r.garmin;
          const entry: Record<string, unknown> = { date: r.date };
          if (g.hrvNightMs !== null) entry.hrvMs = g.hrvNightMs;
          if (g.restingHr !== null) entry.rhr = g.restingHr;
          if (g.sleep.totalMinutes !== null) entry.tstMin = g.sleep.totalMinutes;
          if (g.sleep.midSleepMinFromMidnight !== null) entry.midSleepMin = g.sleep.midSleepMinFromMidnight;
          if (g.sleep.napMinutes && g.sleep.napMinutes > 0) entry.napMin = g.sleep.napMinutes;
          if (g.sleep.daytimeRestRecharge && g.sleep.daytimeRestRecharge.totalMinutes > 0) {
            entry.daytimeRecharge = {
              min: g.sleep.daytimeRestRecharge.totalMinutes,
              bbGain: g.sleep.daytimeRestRecharge.bbGain,
              confidence: g.sleep.daytimeRestRecharge.confidence,
              ...(g.sleep.daytimeRestRecharge.lateNapWarning ? { late: true } : {}),
            };
          }
          if (g.stress.nightAvg !== null) entry.nightStress = g.stress.nightAvg;
          if (g.bodyBattery.wake !== null) entry.bbWake = g.bodyBattery.wake;
          if (g.bodyBattery.charged !== null) entry.bbCharged = g.bodyBattery.charged;
          if (g.bodyBattery.drained !== null) entry.bbDrained = g.bodyBattery.drained;
          if (r.hooper) {
            entry.hooperTotal = r.hooper.total;
            entry.hooperBreakdown = {
              sleep: r.hooper.sleep,
              stress: r.hooper.stress,
              fatigue: r.hooper.fatigue,
              doms: r.hooper.doms,
            };
          }
          if (r.behaviors.length > 0) {
            entry.behaviorTags = r.behaviors.map((bh) => bh.tag);
          }
          const validW = g.workouts.filter((w) => w.durationMinutes >= 3);
          if (validW.length > 0) {
            const ctxByAct = new Map(r.workoutContexts.map((c) => [c.activityId, c]));
            entry.workouts = validW.map((w) => {
              const ctx = ctxByAct.get(w.id);
              const au = ctx
                ? Math.round(ctx.srpe * ctx.durationMinutes)
                : Math.round(estimateAutoWorkoutSrpe(w) * w.durationMinutes);
              return {
                rawType: w.rawActivityType ?? classifyWorkoutSport(w).key,
                min: w.durationMinutes,
                au,
              };
            });
          }
          return entry;
        });

      let weeklySummary: Array<Record<string, unknown>> | undefined;
      if (parsed.days > 60) {
        const wkMap = new Map<
          string,
          { hrvs: number[]; rhrs: number[]; tsts: number[]; totalAu: number; sports: Map<string, number> }
        >();
        for (const r of windowRecs) {
          const dt = new Date(r.date + 'T00:00:00Z');
          const dow = dt.getUTCDay() || 7;
          dt.setUTCDate(dt.getUTCDate() - (dow - 1));
          const wkKey = dt.toISOString().slice(0, 10);
          const acc = wkMap.get(wkKey) ?? {
            hrvs: [],
            rhrs: [],
            tsts: [],
            totalAu: 0,
            sports: new Map<string, number>(),
          };
          if (r.garmin.hrvNightMs) acc.hrvs.push(r.garmin.hrvNightMs);
          if (r.garmin.restingHr) acc.rhrs.push(r.garmin.restingHr);
          if (r.garmin.sleep.totalMinutes) acc.tsts.push(r.garmin.sleep.totalMinutes);
          acc.totalAu += srpeByDate.get(r.date)?.dailyAu ?? 0;
          for (const w of r.garmin.workouts) {
            if (w.durationMinutes < 3) continue;
            const label = classifyWorkoutSport(w).label;
            acc.sports.set(label, (acc.sports.get(label) ?? 0) + 1);
          }
          wkMap.set(wkKey, acc);
        }
        const avg = (a: number[]) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
        weeklySummary = [...wkMap.entries()].map(([weekStart, acc]) => ({
          weekStart,
          avgHrvMs: avg(acc.hrvs),
          avgRhr: avg(acc.rhrs),
          avgSleepMin: avg(acc.tsts),
          totalAu: Math.round(acc.totalAu),
          topSports: [...acc.sports.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([k, v]) => `${k}×${v}`),
        }));
      }

      const rawBreakdown = computeSportBreakdown(b.records, b.profile, parsed.days);
      const compactBreakdown = {
        ...rawBreakdown,
        categories: (rawBreakdown.categories ?? []).map(({ points: _omit, ...summary }) => summary),
      };

      const hrvWindow = latestDate ? b.hrvSeries.filter((x) => x.date >= cutoff) : [];
      const srpeWindow = latestDate ? b.srpeTrack.filter((x) => x.date >= cutoff) : [];
      const pmcWindow = latestDate ? b.pmcTrack.filter((x) => x.date >= cutoff) : [];

      return {
        days: parsed.days,
        hrvSeries: parsed.days > 60 ? hrvWindow.slice(-60) : hrvWindow,
        srpeTrack: parsed.days > 60 ? srpeWindow.slice(-60) : srpeWindow,
        pmcTrack: parsed.days > 60 ? pmcWindow.slice(-60) : pmcWindow,
        dailySeries,
        ...(weeklySummary ? { weeklySummary } : {}),
        aerobicZones: b.zones,
        sportBreakdown: compactBreakdown,
        sleep: b.sleep,
        body: b.body,
      };
    },
  },
  {
    name: 'get_sport_trends',
    requiredScope: 'health:read',
    description:
      'Read granular per-sport trends and session metrics (7..365 days or all-time) grouped by raw Garmin activity type (e.g. running, treadmill_running, resort_snowboarding, strength_training, badminton, mobility) with period-over-period comparisons.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Lookback calendar days (default 90, range 7..365)' },
        allTime: { type: 'boolean', description: 'If true, include entire recorded vault history' },
        sportKey: {
          type: 'string',
          description: 'Optional raw Garmin activity key or Chinese/English keyword filter (e.g. resort_snowboarding, running, 羽球)',
        },
        includeSessions: {
          type: 'boolean',
          description: 'Include per-session timeline points (default true when sportKey is set, else false)',
        },
        maxSessions: { type: 'number', description: 'Max session points per sport (default 30, range 1..100)' },
      },
    },
    run: async (args, { vault }) => {
      const parsed = parseOrThrow(
        z.object({
          days: z.number().int().min(7).max(365).optional().default(90),
          allTime: z.boolean().optional().default(false),
          sportKey: z.string().max(80).optional(),
          includeSessions: z.boolean().optional(),
          maxSessions: z.number().int().min(1).max(100).optional().default(30),
        }),
        args
      );
      const b = await vault.computeDashboardBundle();
      const win: SportTimeWindow = parsed.allTime
        ? 'all'
        : parsed.days <= 7
          ? 7
          : parsed.days <= 30
            ? 30
            : parsed.days <= 180
              ? 180
              : 365;
      const latestDate = b.records[b.records.length - 1]?.date;
      const customCutoff =
        !parsed.allTime && latestDate ? shiftIsoDate(latestDate, -(parsed.days - 1)) : null;
      const filteredRecords = customCutoff
        ? b.records.filter((r) => r.date >= customCutoff)
        : b.records;

      const analytics = computeSportWindowAnalytics(
        parsed.allTime ? b.records : filteredRecords,
        b.profile,
        parsed.allTime ? 'all' : win,
        { anchorDate: latestDate, searchQuery: parsed.sportKey }
      );
      const includeSessions = parsed.includeSessions ?? Boolean(parsed.sportKey);

      return {
        window: {
          startDate: analytics.startDate,
          endDate: analytics.endDate,
          days: parsed.allTime ? analytics.vaultSpanDays : parsed.days,
          allTime: parsed.allTime,
        },
        totalSports: analytics.categories.length,
        totalSessions: analytics.totalSessions,
        totalMinutes: analytics.totalMinutes,
        totalDistanceKm: analytics.totalDistanceKm,
        totalCalories: analytics.totalCalories,
        totalAu: analytics.totalAu,
        periodComparison: analytics.periodComparison,
        sports: analytics.categories.map((cat) => {
          const { points, ...summary } = cat;
          return includeSessions
            ? { ...summary, points: points.slice(-parsed.maxSessions) }
            : summary;
        }),
      };
    },
  },
  {
    name: 'get_lag_correlations',
    requiredScope: 'health:read',
    description:
      'Read T+1 behavioral lag association matrix with sample size N thresholds, IQR, and co-occurrence confounding warnings.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (args, { vault }) => {
      parseOrThrow(EmptyArgsSchema, args);
      const b = await vault.computeDashboardBundle();
      return { lagImpacts: b.attribution };
    },
  },
  {
    name: 'list_consult_logs',
    requiredScope: 'health:read',
    description:
      'Read shared cross-model AI consultant reviews, active constraints, and N-of-1 experiments written by GPT, Gemini, or Meta Muse.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max reviews to return (default 5, max 20)' },
      },
    },
    run: async (args, { vault }) => {
      const parsed = parseOrThrow(
        z.object({ limit: z.number().int().min(1).max(20).optional().default(5) }),
        args
      );
      const b = await vault.computeDashboardBundle();
      return {
        reviews: b.reviews.slice(0, parsed.limit),
        activeExperiments: b.experiments.filter((e) => e.status === 'active'),
      };
    },
  },
  {
    name: 'sync_garmin_now',
    requiredScope: 'health:write',
    description:
      'Trigger an immediate read-only pull from Garmin Connect Personal API (capped at 7 days per call for Workers reliability) and sync partitioned files to Google Drive.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Lookback days to sync (default 3, max 7)' },
      },
    },
    run: async (args, { vault, garminClient }) => {
      const parsed = parseOrThrow(
        z.object({ days: z.number().int().min(1).max(7).optional().default(3) }),
        args
      );
      if (!garminClient) {
        return {
          synced: false,
          message: 'GARMIN_PERSONAL_API_KEY 尚未設定，無法連線 Garmin Personal API。',
        };
      }
      const b = await vault.computeDashboardBundle();
      const end = getTodayInTimezone(b.profile.timezone);
      const start = shiftIsoDate(end, -(parsed.days - 1));
      const fetched = await garminClient.fetchRangeDetailed(start, end);
      const res = await vault.upsertGarminMetrics(
        fetched.metrics,
        fetched.rawByDate,
        fetched.endpointErrors.length > 0 ? fetched.endpointErrors.slice(0, 3).join('; ') : undefined
      );
      return {
        synced: true,
        range: `${start}..${end}`,
        recordsUpdated: res.updated,
        endpointWarnings: fetched.endpointErrors.length,
      };
    },
  },

  // CONTROLLED WRITE TOOLS (Garmin raw biometrics are strictly immutable; zero delete tools)
  {
    name: 'log_daily_checkin',
    requiredScope: 'health:write',
    description:
      'Log or field-merge daily Hooper Index (1=best..7=worst) and explicitly dated behavior tags (T-1 last-night retro or T today). Omitting Hooper scores will NOT create a fake Hooper entry. Never alters raw Garmin biometrics.',
    inputSchema: {
      type: 'object',
      required: ['morningDate'],
      properties: {
        morningDate: { type: 'string', description: 'YYYY-MM-DD morning wake date' },
        sleep: { type: 'number', minimum: 1, maximum: 7 },
        stress: { type: 'number', minimum: 1, maximum: 7 },
        fatigue: { type: 'number', minimum: 1, maximum: 7 },
        doms: { type: 'number', minimum: 1, maximum: 7 },
        note: { type: 'string' },
        behaviors: {
          type: 'array',
          items: {
            type: 'object',
            required: ['behaviorDate', 'tag'],
            properties: {
              behaviorDate: { type: 'string' },
              tag: { type: 'string' },
              dose: { type: 'string' },
              note: { type: 'string' },
            },
          },
        },
        expectedVersion: { type: 'number' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const hasAnyHooper =
        args.sleep !== undefined ||
        args.stress !== undefined ||
        args.fatigue !== undefined ||
        args.doms !== undefined ||
        args.note !== undefined;
      const validated = parseOrThrow(CheckinInputSchema, {
        morningDate: args.morningDate,
        hooper: hasAnyHooper
          ? {
              sleep: args.sleep,
              stress: args.stress,
              fatigue: args.fatigue,
              doms: args.doms,
              note: args.note,
            }
          : undefined,
        behaviors: args.behaviors,
        expectedVersion: args.expectedVersion,
        writtenBy: actor,
      });
      const res = await vault.writeDailyCheckin({
        ...validated,
        writtenBy: actor,
      });
      return { saved: true, hooper: res.record.hooper ?? null, behaviors: res.record.behaviors, auditId: res.audit.id };
    },
  },
  {
    name: 'log_workout_context',
    requiredScope: 'health:write',
    description:
      'Attach full 0-10 Foster sRPE, optional strength training metadata (muscleGroups, RIR 0..5, totalSets), and optional joint pain flag to a specific workout activity (running, badminton/racket, strength, etc.).',
    inputSchema: {
      type: 'object',
      required: ['activityId', 'date', 'durationMinutes', 'srpe', 'modality'],
      properties: {
        activityId: { type: 'string' },
        date: { type: 'string' },
        durationMinutes: { type: 'number' },
        srpe: { type: 'number', minimum: 0, maximum: 10 },
        modality: { type: 'string', enum: ['strength', 'aerobic', 'racket', 'mixed'] },
        muscleGroups: {
          type: 'array',
          items: { type: 'string' },
          description: 'Strength muscle groups trained (e.g. 下肢, 胸/推, 背/拉, 肩/手臂, 核心)',
        },
        rir: { type: 'number', minimum: 0, maximum: 5, description: 'Strength Reps in Reserve (0..5)' },
        totalSets: { type: 'number', minimum: 1, maximum: 200, description: 'Strength working sets count' },
        painLocation: { type: 'string' },
        painSeverity: { type: 'number', minimum: 0, maximum: 10 },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(WorkoutContextInputSchema, {
        activityId: args.activityId,
        date: args.date,
        durationMinutes: args.durationMinutes,
        srpe: args.srpe,
        modality: args.modality,
        muscleGroups: args.muscleGroups,
        rir: args.rir,
        totalSets: args.totalSets,
        painFlag:
          args.painLocation && args.painSeverity !== undefined
            ? { location: args.painLocation, severity: args.painSeverity }
            : undefined,
        writtenBy: actor,
      });
      const audit = await vault.writeWorkoutContext({ ...validated, writtenBy: actor });
      return { saved: true, auditId: audit.id };
    },
  },
  {
    name: 'log_health_event',
    requiredScope: 'health:write',
    description:
      'Mark an illness, injury, travel/jetlag, medication, or vaccine period with baselineExcluded=true in decoupled dayFlags to protect the 60-day SWC baseline.',
    inputSchema: {
      type: 'object',
      required: ['eventType', 'startDate', 'endDate'],
      properties: {
        eventType: { type: 'string', enum: ['illness', 'injury', 'travel_jetlag', 'medication', 'vaccine'] },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        baselineExcluded: { type: 'boolean' },
        note: { type: 'string' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(HealthEventInputSchema, { ...args, writtenBy: actor });
      const res = await vault.writeHealthEvent({ ...validated, writtenBy: actor });
      return { saved: true, event: res.event, auditId: res.audit.id };
    },
  },
  {
    name: 'log_body_and_nutrition_pulse',
    requiredScope: 'health:write',
    description:
      'Log low-friction weekly waist (cm), body fat (%), protein adherence, hydration, or creatine status (partial merge; untouched fields are preserved).',
    inputSchema: {
      type: 'object',
      required: ['date'],
      properties: {
        date: { type: 'string' },
        waistCm: { type: 'number' },
        bodyFatPct: { type: 'number' },
        proteinHit: { type: 'boolean' },
        hydrationOk: { type: 'boolean' },
        creatineActive: { type: 'boolean' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(BodyPulseInputSchema, { ...args, writtenBy: actor });
      const audit = await vault.writeBodyPulse({ ...validated, writtenBy: actor });
      return { saved: true, auditId: audit.id };
    },
  },
  {
    name: 'save_ai_review',
    requiredScope: 'health:write',
    description:
      'Save a structured expert review and active constraints to shared cross-model memory in Google Drive.',
    inputSchema: {
      type: 'object',
      required: ['date', 'protocol', 'title', 'summary'],
      properties: {
        date: { type: 'string' },
        protocol: { type: 'string', enum: ['daily', 'stress', 'pmc', 'experiment', 'longitudinal'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        actionItems: { type: 'array', items: { type: 'string' } },
        activeConstraints: { type: 'array', items: { type: 'string' } },
        redFlags: { type: 'array', items: { type: 'string' } },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(AiReviewInputSchema, { ...args, sourceAgent: actor });
      const rev = await vault.saveAiReview({
        date: validated.date,
        protocol: validated.protocol,
        sourceAgent: actor,
        title: validated.title,
        summary: validated.summary,
        actionItems: validated.actionItems,
        activeConstraints: validated.activeConstraints,
        redFlags: Array.isArray(args.redFlags) ? args.redFlags.map(String) : [],
      });
      return { saved: true, review: rev };
    },
  },
  {
    name: 'manage_experiment',
    requiredScope: 'health:write',
    description:
      'Create a 14-day N-of-1 single-variable experiment (strictly Tier-1 primaryMetric), log daily adherence, or mark complete.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'log_adherence', 'complete'] },
        experimentId: { type: 'string' },
        title: { type: 'string' },
        hypothesis: { type: 'string' },
        startDate: { type: 'string' },
        durationDays: { type: 'number' },
        primaryMetric: {
          type: 'string',
          enum: ['ln_rmssd', 'resting_hr', 'sleep_tst', 'mid_sleep_sd', 'night_stress'],
        },
        adherenceDate: { type: 'string' },
        adhered: { type: 'string', enum: ['yes', 'no', 'partial'] },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(ExperimentInputSchema, { ...args, writtenBy: actor });
      const exp = await vault.manageExperiment({ ...validated, writtenBy: actor });
      return { saved: true, experiment: exp };
    },
  },
  {
    name: 'update_physiology_profile',
    requiredScope: 'health:write',
    description:
      'Update personal calibration settings (HRmax, LTHR, sleep target, body phase, timezone, custom tags). Untouched fields are preserved.',
    inputSchema: {
      type: 'object',
      properties: {
        hrMax: { type: 'number' },
        lthr: { type: 'number' },
        sleepTargetMinutes: { type: 'number' },
        dailyNeatStepGoal: { type: 'number' },
        bodyGoalPhase: { type: 'string', enum: ['cut', 'maintain', 'bulk'] },
        timezone: { type: 'string' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
    run: async (args, { vault, actor }) => {
      const validated = parseOrThrow(ProfilePatchSchema, {
        hrMax: args.hrMax,
        lthr: args.lthr,
        sleepTargetMinutes: args.sleepTargetMinutes,
        dailyNeatStepGoal: args.dailyNeatStepGoal,
        bodyGoalPhase: args.bodyGoalPhase,
        timezone: args.timezone,
      });
      const prof = await vault.updateProfile(validated, actor);
      return { saved: true, profile: prof };
    },
  },
];

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export async function handleMcpJsonRpc(
  reqBody: JsonRpcRequest,
  vault: McpVaultGateway,
  garminClient: GarminPersonalApiClient | null,
  authCtx?: AuthContext
): Promise<McpResponseEnvelope> {
  // JSON-RPC notifications (no id) must return HTTP 202 with empty body per MCP Streamable HTTP spec
  if (reqBody.id === undefined && reqBody.method.startsWith('notifications/')) {
    return { status: 202, body: null };
  }

  const id = reqBody.id ?? null;

  if (reqBody.method === 'initialize') {
    const requested = typeof reqBody.params?.protocolVersion === 'string' ? reqBody.params.protocolVersion : '';
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : SUPPORTED_PROTOCOL_VERSIONS[0]!;
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: 'venu4-health-lab-mcp',
            version: '0.11.1',
          },
        },
      },
    };
  }

  if (reqBody.method === 'ping' || reqBody.method === 'notifications/initialized') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: {} } };
  }

  if (reqBody.method === 'tools/list') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_TOOL_REGISTRY.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: {
              readOnlyHint: t.requiredScope === 'health:read',
              destructiveHint: false,
              idempotentHint: t.requiredScope === 'health:read' || t.name === 'update_physiology_profile',
              openWorldHint: t.name === 'sync_garmin_now',
            },
          })),
        },
      },
    };
  }

  if (reqBody.method === 'tools/call') {
    const name = String(reqBody.params?.name ?? '');
    const args = (reqBody.params?.arguments ?? {}) as Record<string, unknown>;
    const tool = MCP_TOOL_REGISTRY.find((t) => t.name === name);
    if (!tool) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown MCP tool: ${name}` },
        },
      };
    }

    // Enforce OAuth scope when AuthContext is provided
    if (authCtx && !authCtx.scopes.includes(tool.requiredScope)) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Insufficient scope: requires ${tool.requiredScope}` }],
          },
        },
      };
    }

    // Derive actor from authenticated OAuth clientId whenever available; only allow self-reported agent on static owner token
    const selfReported =
      typeof args.sourceAgent === 'string' &&
      (['gpt', 'gemini', 'muse', 'web_ui'] as string[]).includes(args.sourceAgent)
        ? (args.sourceAgent as AgentSource)
        : undefined;
    const actor: AgentSource = authCtx?.inferredAgent ?? selfReported ?? 'gpt';

    try {
      const payload = await tool.run(args, { vault, garminClient, actor });
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          },
        },
      };
    } catch (err) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          },
        },
      };
    }
  }

  return {
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${reqBody.method}` },
    },
  };
}
