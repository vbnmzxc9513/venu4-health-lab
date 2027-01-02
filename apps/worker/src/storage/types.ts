import {
  VAULT_SCHEMA_VERSION,
  type AiConsultReview,
  type AuditEntry,
  type BehaviorEvent,
  type DailyVaultRecord,
  type HealthEvent,
  type HooperCheckin,
  type Nof1Experiment,
  type PhysiologyProfile,
  type SyncHealthStatus,
} from '@venu4/shared';

export interface VaultState {
  schemaVersion: number;
  profile: PhysiologyProfile;
  records: DailyVaultRecord[];
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  auditLogs: AuditEntry[];
  syncStatus: SyncHealthStatus;
  storageMode: 'google_drive_do' | 'google_drive' | 'memory_local';
}

export interface VaultMetaFile {
  schemaVersion: number;
  profile: PhysiologyProfile;
  healthEvents: HealthEvent[];
  reviews: AiConsultReview[];
  experiments: Nof1Experiment[];
  syncStatus: SyncHealthStatus;
  updatedAt: string;
}

export interface MonthlyVaultFile {
  schemaVersion: number;
  yearMonth: string; // YYYY-MM
  records: DailyVaultRecord[];
  updatedAt: string;
}

export interface DirtySyncScope {
  meta?: boolean;
  months?: string[];
  rawGarminMonths?: Array<{ month: string; payloads: Record<string, unknown> }>;
  rawHcMonths?: Array<{ month: string; payloads: Record<string, unknown> }>;
  auditMonths?: string[];
  llmExports?: boolean;
  /** When true (or months.length > 3), commits to SQLite immediately and flushes Drive via batched DO alarms */
  deferDriveSync?: boolean;
}

export class DriveApiError extends Error {
  readonly status: number;
  readonly operation: string;

  constructor(operation: string, status: number, detail?: string) {
    super(`Google Drive ${operation} 失敗 (HTTP ${status})${detail ? `: ${detail}` : ''}`);
    this.name = 'DriveApiError';
    this.status = status;
    this.operation = operation;
  }
}

export class VaultUnavailableError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = 'VaultUnavailableError';
  }
}

export class ValidationError extends Error {
  readonly statusCode = 400;
  readonly issues?: unknown;

  constructor(message: string, issues?: unknown) {
    super(message);
    this.name = 'ValidationError';
    this.issues = issues;
  }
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

export function createDefaultProfile(): PhysiologyProfile {
  return {
    hrMax: 186,
    lthr: 168,
    hrRestBaseline: 52,
    zoneMethod: 'lthr',
    sleepTargetMinutes: 450,
    dailyNeatStepGoal: 7000,
    bodyGoalPhase: 'maintain',
    timezone: 'Asia/Taipei',
    customTags: [
      '加班 / 高壓會議',
      '飲酒',
      '晚間咖啡因 (>14:00)',
      '晚食 / 宵夜',
      '午睡',
      '跨時區 / 出差',
      '高碳水日',
      '冥想 / 呼吸放鬆',
    ],
  };
}

/**
 * Creates a genuinely EMPTY vault state (never pre-populated with fake 65-day demo records!).
 */
export function createEmptyVaultState(
  storageMode: VaultState['storageMode'] = 'memory_local'
): VaultState {
  return {
    schemaVersion: VAULT_SCHEMA_VERSION,
    profile: createDefaultProfile(),
    records: [],
    healthEvents: [],
    reviews: [],
    experiments: [],
    auditLogs: [],
    syncStatus: {},
    storageMode,
  };
}

/**
 * Safely migrates v1 monolithic vault snapshots or partial v2 objects into a valid v2 VaultState.
 */
export function migrateVaultState(
  raw: Partial<VaultState> | null | undefined,
  storageMode: VaultState['storageMode']
): VaultState {
  const empty = createEmptyVaultState(storageMode);
  if (!raw || typeof raw !== 'object') return empty;

  const profile: PhysiologyProfile = {
    ...empty.profile,
    ...(raw.profile ?? {}),
    timezone: raw.profile?.timezone || 'Asia/Taipei',
    customTags:
      Array.isArray(raw.profile?.customTags) && raw.profile.customTags.length > 0
        ? raw.profile.customTags
        : empty.profile.customTags,
  };

  const records: DailyVaultRecord[] = Array.isArray(raw.records)
    ? raw.records.map((r) => {
        // Migrate legacy v1 inline garmin.dataQuality.baselineExcluded into decoupled dayFlags
        const needsFlagMigration =
          !r.dayFlags &&
          r.garmin?.dataQuality?.baselineExcluded &&
          r.garmin?.dataQuality?.exclusionReason &&
          !r.garmin.dataQuality.exclusionReason.includes('有效睡眠不足');
        return {
          ...r,
          sources: r.sources ?? ['garmin'],
          dayFlags: needsFlagMigration
            ? {
                unworn: r.garmin.dataQuality.exclusionReason?.includes('未配戴') || false,
                baselineExcluded: true,
                exclusionReason: r.garmin.dataQuality.exclusionReason,
                writtenBy: 'web_ui',
                updatedAt: r.garmin.syncedAt || new Date().toISOString(),
              }
            : r.dayFlags,
          workoutContexts: Array.isArray(r.workoutContexts) ? r.workoutContexts : [],
          behaviors: Array.isArray(r.behaviors) ? r.behaviors : [],
        };
      })
    : [];

  return {
    schemaVersion: VAULT_SCHEMA_VERSION,
    profile,
    records: records.sort((a, b) => a.date.localeCompare(b.date)),
    healthEvents: Array.isArray(raw.healthEvents) ? raw.healthEvents : [],
    reviews: Array.isArray(raw.reviews) ? raw.reviews : [],
    experiments: Array.isArray(raw.experiments) ? raw.experiments : [],
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
    syncStatus: raw.syncStatus && typeof raw.syncStatus === 'object' ? raw.syncStatus : {},
    storageMode,
  };
}
