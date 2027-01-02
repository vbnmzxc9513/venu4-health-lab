import { z } from 'zod';
import { ValidationError } from '../storage/types.js';

export const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式須為 YYYY-MM-DD');

export const AgentSourceSchema = z.enum([
  'web_ui',
  'gpt',
  'gemini',
  'muse',
  'cron_sync',
  'health_connect',
  'manual_paste',
]);

export const HooperPatchSchema = z
  .object({
    sleep: z.number().int().min(1).max(7).optional(),
    stress: z.number().int().min(1).max(7).optional(),
    fatigue: z.number().int().min(1).max(7).optional(),
    doms: z.number().int().min(1).max(7).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const BehaviorInputSchema = z.object({
  behaviorDate: IsoDateSchema,
  tag: z.string().min(1).max(80),
  dose: z.string().max(80).optional(),
  note: z.string().max(300).optional(),
});

export const CheckinInputSchema = z.object({
  morningDate: IsoDateSchema,
  hooper: HooperPatchSchema.optional(),
  behaviors: z.array(BehaviorInputSchema).max(30).optional(),
  /** True when Web UI submits full tag selection so unchecked tags are removed; false/omitted appends safely */
  replaceBehaviors: z.boolean().optional(),
  writtenBy: AgentSourceSchema.optional(),
  expectedVersion: z.number().int().min(0).optional(),
  forceOverwrite: z.boolean().optional(),
});

export const WorkoutContextInputSchema = z.object({
  activityId: z.string().min(1).max(120),
  date: IsoDateSchema,
  durationMinutes: z.number().int().min(1).max(1440),
  srpe: z.number().int().min(0).max(10),
  modality: z.enum(['strength', 'aerobic', 'racket', 'mixed']),
  muscleGroups: z.array(z.string().min(1).max(40)).max(10).optional(),
  rir: z.number().int().min(0).max(5).optional(),
  totalSets: z.number().int().min(1).max(200).optional(),
  painFlag: z
    .object({
      location: z.string().min(1).max(80),
      severity: z.number().int().min(0).max(10),
    })
    .optional(),
  writtenBy: AgentSourceSchema.optional(),
});

export const HealthEventInputSchema = z
  .object({
    eventType: z.enum(['illness', 'injury', 'travel_jetlag', 'medication', 'vaccine']),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema,
    baselineExcluded: z.boolean().optional().default(true),
    note: z.string().max(500).optional(),
    writtenBy: AgentSourceSchema.optional(),
  })
  .refine((v) => v.endDate >= v.startDate, { message: 'endDate 不可早於 startDate' });

export const BodyPulseInputSchema = z.object({
  date: IsoDateSchema,
  waistCm: z.number().min(40).max(200).optional(),
  bodyFatPct: z.number().min(3).max(65).optional(),
  proteinHit: z.boolean().optional(),
  hydrationOk: z.boolean().optional(),
  creatineActive: z.boolean().optional(),
  writtenBy: AgentSourceSchema.optional(),
});

export const MarkUnwornInputSchema = z.object({
  date: IsoDateSchema,
  unworn: z.boolean().optional().default(true),
  writtenBy: AgentSourceSchema.optional(),
});

export const AiReviewInputSchema = z.object({
  date: IsoDateSchema,
  protocol: z.enum(['daily', 'stress', 'pmc', 'experiment', 'longitudinal']),
  sourceAgent: AgentSourceSchema.optional(),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(4000),
  actionItems: z.array(z.string().max(300)).max(20).optional().default([]),
  activeConstraints: z.array(z.string().max(300)).max(20).optional().default([]),
});

export const ExperimentInputSchema = z.object({
  action: z.enum(['create', 'log_adherence', 'complete']),
  experimentId: z.string().max(80).optional(),
  title: z.string().max(160).optional(),
  hypothesis: z.string().max(600).optional(),
  startDate: IsoDateSchema.optional(),
  durationDays: z.number().int().min(3).max(90).optional(),
  primaryMetric: z.enum(['ln_rmssd', 'resting_hr', 'sleep_tst', 'mid_sleep_sd', 'night_stress']).optional(),
  adherenceDate: IsoDateSchema.optional(),
  adhered: z.enum(['yes', 'no', 'partial']).optional(),
  writtenBy: AgentSourceSchema.optional(),
});

export const ProfilePatchSchema = z.object({
  hrMax: z.number().int().min(100).max(230).optional(),
  lthr: z.number().int().min(80).max(220).optional(),
  hrRestBaseline: z.number().int().min(30).max(110).optional(),
  zoneMethod: z.enum(['lthr', 'hrr']).optional(),
  sleepTargetMinutes: z.number().int().min(240).max(720).optional(),
  dailyNeatStepGoal: z.number().int().min(1000).max(30000).optional(),
  bodyGoalPhase: z.enum(['cut', 'maintain', 'bulk']).optional(),
  timezone: z.string().min(1).max(64).optional(),
  customTags: z.array(z.string().min(1).max(60)).max(30).optional(),
  betaBlockerActive: z.boolean().optional(),
  menstrualTrackingEnabled: z.boolean().optional(),
  garminKeyExpiresAt: z.union([IsoDateSchema, z.literal('')]).optional(),
});

export const HealthConnectWorkoutSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  type: z.enum(['running', 'badminton', 'cycling', 'swimming', 'strength', 'walking', 'hiit', 'other']),
  durationMinutes: z.number().min(1).max(1440),
  distanceMeters: z.number().min(0).max(500000).optional(),
  avgHr: z.number().min(30).max(240).optional(),
  maxHr: z.number().min(30).max(240).optional(),
  activeCalories: z.number().min(0).max(10000).optional(),
  steps: z.number().min(0).max(200000).optional(),
  totalSets: z.number().int().min(1).max(200).optional(),
  totalReps: z.number().int().min(1).max(5000).optional(),
});

export const HealthConnectDailySchema = z.object({
  date: IsoDateSchema,
  weightKg: z.number().min(20).max(300).nullable().optional(),
  bodyFatPct: z.number().min(3).max(65).nullable().optional(),
  restingHr: z.number().min(25).max(180).nullable().optional(),
  hrvRmssdMs: z.number().min(5).max(350).nullable().optional(),
  sleepTotalMinutes: z.number().min(0).max(1440).nullable().optional(),
  sleepDeepMinutes: z.number().min(0).max(900).nullable().optional(),
  sleepRemMinutes: z.number().min(0).max(900).nullable().optional(),
  sleepLightMinutes: z.number().min(0).max(900).nullable().optional(),
  sleepAwakeMinutes: z.number().min(0).max(900).nullable().optional(),
  stepsTotal: z.number().min(0).max(200000).nullable().optional(),
  spo2Avg: z.number().min(50).max(100).nullable().optional(),
  respirationBrpm: z.number().min(4).max(60).nullable().optional(),
  workouts: z.array(HealthConnectWorkoutSchema).max(20).optional(),
});

export const HealthConnectIngestSchema = z.object({
  records: z.array(HealthConnectDailySchema).min(1).max(31),
});

export const SyncRangeRequestSchema = z
  .object({
    startDate: IsoDateSchema.optional(),
    endDate: IsoDateSchema.optional(),
    days: z.number().int().min(1).max(14).optional(),
  })
  .refine(
    (v) => {
      if (v.startDate && v.endDate) return v.endDate >= v.startDate;
      return true;
    },
    { message: 'endDate 不可早於 startDate' }
  );

export const SyncActivitiesRequestSchema = z
  .object({
    startDate: IsoDateSchema.optional(),
    endDate: IsoDateSchema.optional(),
    days: z.number().int().min(1).max(365).optional(),
  })
  .refine(
    (v) => {
      if (v.startDate && v.endDate) return v.endDate >= v.startDate;
      return true;
    },
    { message: 'endDate 不可早於 startDate' }
  );

/**
 * Strips all keys whose value is strictly `undefined` so partial patches never overwrite existing fields.
 */
export function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function parseOrThrow<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new ValidationError(
      `輸入參數驗證失敗：${res.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('；')}`,
      res.error.issues
    );
  }
  return res.data;
}
