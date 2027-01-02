export const VAULT_SCHEMA_VERSION = 2;

export type AgentSource =
  | 'web_ui'
  | 'gpt'
  | 'gemini'
  | 'muse'
  | 'cron_sync'
  | 'health_connect'
  | 'manual_paste';

export type HealthDataSource = 'garmin' | 'health_connect' | 'manual';

export interface DayFlags {
  unworn?: boolean;
  baselineExcluded?: boolean;
  exclusionReason?: string;
  writtenBy: AgentSource;
  updatedAt: string;
}

export interface SyncHealthStatus {
  lastGarminSyncAt?: string;
  lastActivitySyncAt?: string;
  /** Earliest YYYY-MM-DD covered by a completed 365d/historical activity backfill */
  activityCoverageStartDate?: string;
  lastGarminError?: string;
  lastDriveSyncAt?: string;
  lastDriveError?: string;
  pendingDriveSyncCount?: number;
  lastHealthConnectSyncAt?: string;
}

export interface HealthConnectDailyPayload {
  date: string; // YYYY-MM-DD
  weightKg?: number | null;
  bodyFatPct?: number | null;
  restingHr?: number | null;
  hrvRmssdMs?: number | null;
  sleepTotalMinutes?: number | null;
  sleepDeepMinutes?: number | null;
  sleepRemMinutes?: number | null;
  sleepLightMinutes?: number | null;
  sleepAwakeMinutes?: number | null;
  stepsTotal?: number | null;
  spo2Avg?: number | null;
  respirationBrpm?: number | null;
  workouts?: Array<{
    id: string;
    name: string;
    type: WorkoutSummary['type'];
    durationMinutes: number;
    distanceMeters?: number;
    avgHr?: number;
    maxHr?: number;
    activeCalories?: number;
    steps?: number;
    totalSets?: number;
    totalReps?: number;
  }>;
}

export type CalibrationStage = 'day_1_6' | 'day_7_27' | 'day_28_59' | 'calibrated_60d';

export type QuadrantCode =
  | 'swc_homeostasis'
  | 'q1_positive_adaptation'
  | 'q2_sympathetic_load'
  | 'q3a_parasympathetic_nfor'
  | 'q3b_parasympathetic_saturation'
  | 'q_artifact_coactivation'
  | 'missing_data';

export type ReadinessLight = 'green' | 'yellow' | 'red' | 'calibrating' | 'partial_missing';

export type BodyGoalPhase = 'cut' | 'maintain' | 'bulk';

export interface PhysiologyProfile {
  hrMax: number;
  lthr: number;
  hrRestBaseline: number;
  zoneMethod: 'lthr' | 'hrr';
  sleepTargetMinutes: number;
  dailyNeatStepGoal: number;
  bodyGoalPhase: BodyGoalPhase;
  customTags: string[];
  /** IANA timezone for local morning date & sync calculations (default: Asia/Taipei) */
  timezone?: string;
  /** Optional flags that modify HR interpretation */
  betaBlockerActive?: boolean;
  menstrualTrackingEnabled?: boolean;
  garminKeyExpiresAt?: string; // ISO date YYYY-MM-DD
}

export interface ExerciseSetSummary {
  category: string;
  subCategory?: string;
  sets: number;
  reps: number;
  maxWeightKg?: number;
  volumeKg?: number;
}

export interface WorkoutSummary {
  id: string;
  date: string; // YYYY-MM-DD
  /** Local start timestamp YYYY-MM-DD HH:mm:ss for intra-day ordering */
  startTimeLocal?: string;
  name: string;
  type: 'running' | 'badminton' | 'cycling' | 'swimming' | 'strength' | 'walking' | 'hiit' | 'other';
  /** Raw Garmin activityType.typeKey (e.g. resort_snowboarding, treadmill_running, mobility, yoga, hiking) */
  rawActivityType?: string;
  isAerobicEndurance: boolean;
  durationMinutes: number;
  /** Actual moving duration in minutes (excludes ski lift rides / strength rest pauses) */
  movingDurationMinutes?: number;
  /** Distance in meters (running / cycling / swimming / snowboarding / hiking) */
  distanceMeters?: number;
  /** Derived average pace in seconds per km when distanceMeters > 100 */
  avgPaceSecPerKm?: number;
  /** Average and max speed in km/h (useful for skiing / snowboarding / cycling) */
  avgSpeedKmh?: number;
  maxSpeedKmh?: number;
  /** Elevation gain/loss and bounds in meters */
  elevationGainM?: number;
  elevationLossM?: number;
  maxElevationM?: number;
  minElevationM?: number;
  avgHr?: number;
  maxHr?: number;
  activeCalories?: number;
  steps?: number;
  /** Cadence (spm for running, rpm for cycling, strokes/min for swimming) */
  avgCadence?: number;
  maxCadence?: number;
  cadenceUnit?: 'spm' | 'rpm' | 'strokes';
  /** Running dynamics & wrist power (Garmin Venu 4 native) */
  avgStrideLengthCm?: number;
  avgPowerW?: number;
  maxPowerW?: number;
  avgGroundContactTimeMs?: number;
  avgVerticalOscillationCm?: number;
  /** Garmin EPOC-based Activity Training Load */
  activityTrainingLoad?: number;
  /** Body Battery change during activity (typically negative, e.g. -16) */
  bodyBatteryDelta?: number;
  /** Activity VO2max estimate if recorded */
  vo2MaxValue?: number;
  /** Garmin Aerobic Training Effect (0.0..5.0) */
  aerobicTe?: number;
  /** Garmin Anaerobic Training Effect (0.0..5.0 — key for badminton rallies & intervals) */
  anaerobicTe?: number;
  /** Garmin Training Effect primary benefit label (e.g. AEROBIC_BASE, TEMPO) */
  trainingEffectLabel?: string;
  /** Lap/run count (ski runs, pool laps, track laps) */
  lapCount?: number;
  /** Estimated sweat/fluid loss in mL */
  waterEstimatedMl?: number;
  /** Location name reported by Garmin (e.g. ski resort town) */
  locationName?: string;
  /** Strength session working sets / reps / total volume load from Garmin or user */
  totalSets?: number;
  totalReps?: number;
  volumeLoadKg?: number;
  /** Compact summarized exercise sets from Garmin strength/mobility activities */
  exerciseSetsSummary?: ExerciseSetSummary[];
  /** Seconds spent in Garmin HR zones 1..5 */
  hrZoneSeconds?: [number, number, number, number, number];
}

export interface WorkoutContext {
  activityId: string;
  date: string; // YYYY-MM-DD
  durationMinutes: number;
  /** Full Foster 0..10 integer scale */
  srpe: number;
  modality: 'strength' | 'aerobic' | 'racket' | 'mixed';
  /** Optional strength training metadata (muscle groups, RIR 0..5, working sets) */
  muscleGroups?: string[];
  rir?: number;
  totalSets?: number;
  painFlag?: {
    location: string;
    severity: number; // 0..10
  };
  writtenBy: AgentSource;
  updatedAt: string;
}

export interface DataQualityFlags {
  validNight: boolean;
  sleepHours: number | null;
  hrvCoveragePct: number | null;
  baselineExcluded: boolean;
  exclusionReason?: string;
}

export interface DaytimeRestSegment {
  startMinFromMidnight: number;
  endMinFromMidnight: number;
  durationMinutes: number;
  bbGain: number;
  avgStress: number | null;
  avgHr?: number | null;
  source: 'garmin_nap' | 'bb_stress_inferred';
}

export interface DaytimeRestRecharge {
  totalMinutes: number;
  bbGain: number;
  confidence: 'confirmed_nap' | 'likely_nap_recharge' | 'passive_rest_recharge';
  /** True when any rest/nap segment ends after 15:30 or lasts > 45 min (may delay bedtime) */
  lateNapWarning?: boolean;
  segments: DaytimeRestSegment[];
}

export interface DailyGarminMetrics {
  date: string; // YYYY-MM-DD (morning wake date)
  syncedAt: string;
  dataQuality: DataQualityFlags;
  /** Overnight mean rMSSD in ms (nullable if watch not worn) */
  hrvNightMs: number | null;
  restingHr: number | null;
  sleep: {
    totalMinutes: number | null;
    deepMinutes: number | null;
    remMinutes: number | null;
    lightMinutes: number | null;
    awakeMinutes: number | null;
    /** Daytime nap minutes confirmed by Garmin (napTimeSeconds / dailyNapDTOS / BB NAP events) */
    napMinutes?: number | null;
    /** Zero-manual daytime rest & parasympathetic recharge (Garmin confirmed nap or BB+Stress+HR inferred) */
    daytimeRestRecharge?: DaytimeRestRecharge | null;
    score: number | null;
    /** Minutes relative to midnight (e.g. -30 = 23:30, +420 = 07:00) */
    bedtimeMinFromMidnight: number | null;
    waketimeMinFromMidnight: number | null;
    /** Mid-sleep point in minutes after midnight (e.g. 210 = 03:30) */
    midSleepMinFromMidnight: number | null;
  };
  /** Daily min & max heart rate (bpm) from Garmin Daily Heart Rate */
  heartRateRange?: {
    min: number | null;
    max: number | null;
  };
  stress: {
    avg: number | null;
    nightAvg: number | null;
    highMinutes: number | null;
    restMinutes: number | null;
  };
  bodyBattery: {
    /** Most recent / end-of-day Body Battery level (0-100) */
    current?: number | null;
    /** ISO timestamp of the latest Body Battery reading if available */
    currentAt?: string | null;
    wake: number | null;
    high: number | null;
    low: number | null;
    charged: number | null;
    drained: number | null;
  };
  respirationNightBrpm?: number | null;
  skinTempDeviationC?: number | null;
  spo2NightAvg?: number | null;
  steps: {
    total: number;
    workoutSteps: number;
    /** True NEAT = max(0, total - workoutSteps) */
    neatSteps: number;
    /** Daily total walking/running distance in meters from Garmin User Summary */
    distanceMeters?: number | null;
    /** Daily floors climbed from Garmin User Summary */
    floorsAscended?: number | null;
  };
  /** Daily energy expenditure from Garmin User Summary (kcal) */
  calories?: {
    total: number | null;
    active: number | null;
    bmr: number | null;
  };
  /** WHO moderate & vigorous intensity minutes (totalWeighted = moderate + 2 * vigorous) */
  intensityMinutes?: {
    moderate: number;
    vigorous: number;
    totalWeighted: number;
  };
  weightKg?: number | null;
  /** Body fat percentage (%) from Garmin scale / Connect or Health Connect */
  bodyFatPct?: number | null;
  /** Extended body composition from Garmin weight-service (Index scale / manual entry) */
  bodyComposition?: {
    bmi?: number | null;
    muscleMassKg?: number | null;
    bodyWaterPct?: number | null;
    boneMassKg?: number | null;
    visceralFat?: number | null;
    metabolicAge?: number | null;
  };
  workouts: WorkoutSummary[];
}

export interface HooperCheckin {
  morningDate: string; // YYYY-MM-DD
  /** 1 = best / lowest burden, 7 = worst / highest burden */
  sleep: number;
  stress: number;
  fatigue: number;
  doms: number;
  total: number; // 4..28
  note?: string;
  writtenBy: AgentSource;
  updatedAt: string;
  version: number;
}

export interface BehaviorEvent {
  id: string;
  /** Explicit date when behavior occurred (T-1 for last-night retro, T for daytime/evening) */
  behaviorDate: string; // YYYY-MM-DD
  tag: string;
  dose?: string;
  note?: string;
  writtenBy: AgentSource;
  updatedAt: string;
}

export interface HealthEvent {
  id: string;
  eventType: 'illness' | 'injury' | 'travel_jetlag' | 'medication' | 'vaccine';
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  baselineExcluded: boolean;
  note?: string;
  writtenBy: AgentSource;
  updatedAt: string;
}

export interface BodyNutritionPulse {
  date: string;
  waistCm?: number;
  bodyFatPct?: number;
  proteinHit?: boolean;
  hydrationOk?: boolean;
  creatineActive?: boolean;
  writtenBy: AgentSource;
  updatedAt: string;
}

export interface AiConsultReview {
  id: string;
  date: string;
  protocol: ExpertProtocolId;
  sourceAgent: AgentSource;
  title: string;
  summary: string;
  actionItems: string[];
  /** Structured constraints so other models do not contradict ongoing plans */
  activeConstraints: string[];
  redFlags: string[];
  createdAt: string;
}

export interface Nof1Experiment {
  id: string;
  title: string;
  hypothesis: string;
  startDate: string;
  durationDays: number;
  /** Strictly Tier-1 objective metric */
  primaryMetric: 'ln_rmssd' | 'resting_hr' | 'sleep_tst' | 'mid_sleep_sd' | 'night_stress';
  status: 'active' | 'completed' | 'aborted';
  createdBy: AgentSource;
  adherenceLog: Record<string, 'yes' | 'no' | 'partial'>;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  writtenBy: AgentSource;
  tool: string;
  targetPath: string;
  diffSummary: string;
  previousSnapshot?: unknown;
  undone?: boolean;
}

export type ExpertProtocolId = 'daily' | 'stress' | 'pmc' | 'experiment' | 'longitudinal';

export interface DailyVaultRecord {
  date: string;
  garmin: DailyGarminMetrics;
  /** User/Agent flags strictly decoupled from Garmin raw payload so re-syncs never wipe them */
  dayFlags?: DayFlags;
  /** Physiological data sources that contributed to this day */
  sources?: HealthDataSource[];
  hooper?: HooperCheckin;
  workoutContexts: WorkoutContext[];
  behaviors: BehaviorEvent[];
  bodyPulse?: BodyNutritionPulse;
}

export interface HrvDayAnalysis {
  date: string;
  hrvMs: number | null;
  lnRmssd: number | null;
  rhr: number | null;
  rolling7dLn: number | null;
  rolling7dMs: number | null;
  cv7dPct: number | null;
  baseline60dLnMean: number | null;
  baseline60dLnSd: number | null;
  swcLowLn: number | null;
  swcHighLn: number | null;
  swcLowMs: number | null;
  swcHighMs: number | null;
  rhrBaseline60dMean: number | null;
  rhrBaseline60dSd: number | null;
  hrvZScore: number | null;
  rhrZScore: number | null;
  quadrant: QuadrantCode;
  validCount60d: number;
  calibrationStage: CalibrationStage;
  belowSwcConsecutiveDays: number;
}

export interface ClinicalRedFlag {
  code: 'infection_fever' | 'cardiovascular' | 'sleep_apnea_spo2' | 'mental_burnout' | 'reds_energy';
  severity: 'veto' | 'warning';
  title: string;
  detail: string;
  guidance: string;
}

export interface ReadinessAssessment {
  date: string;
  light: ReadinessLight;
  quadrant: QuadrantCode;
  calibrationStage: CalibrationStage;
  prescription: string;
  signals: Array<{ tone: 'error' | 'warning' | 'success' | 'info'; title: string; detail: string }>;
  redFlags: ClinicalRedFlag[];
  divergence: {
    status: 'aligned' | 'mild_neutral' | 'persistent_hidden_strain' | 'cognitive_overload' | 'no_hooper';
    consecutiveDays: number;
    message: string;
  };
  disclaimer: string;
}
