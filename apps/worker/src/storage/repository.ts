import type { WorkerEnv } from '../env.js';
import type { VaultKvStore } from '../kv.js';
import { GoogleDriveSyncClient } from './driveSync.js';
import {
  VaultUnavailableError,
  createEmptyVaultState,
  type DirtySyncScope,
  type VaultState,
} from './types.js';

export interface VaultRepository {
  load(): Promise<VaultState>;
  save(state: VaultState, dirty: DirtySyncScope): Promise<void>;
  isHydrated(): boolean;
}

/**
 * In-memory repository for unit tests and local dev without Google Drive credentials.
 * Starts genuinely EMPTY (unless test explicitly provides seedState).
 */
export class InMemoryVaultRepository implements VaultRepository {
  private state: VaultState;

  constructor(seedState?: VaultState) {
    this.state = seedState ? structuredClone(seedState) : createEmptyVaultState('memory_local');
  }

  isHydrated(): boolean {
    return true;
  }

  async load(): Promise<VaultState> {
    return this.state;
  }

  async save(state: VaultState, _dirty: DirtySyncScope): Promise<void> {
    this.state = state;
  }
}

/**
 * Direct Google Drive repository (used when VAULT_COORDINATOR DO is not bound, e.g. integration tests).
 * Strictly fail-closed: if Drive fails to hydrate, hydrated stays false and save() refuses to overwrite Drive.
 */
export class DirectDriveVaultRepository implements VaultRepository {
  private drive: GoogleDriveSyncClient;
  private cachedState: VaultState | null = null;
  private hydrated = false;

  constructor(env: WorkerEnv, kv?: VaultKvStore) {
    this.drive = new GoogleDriveSyncClient(env, kv);
  }

  isHydrated(): boolean {
    return this.hydrated;
  }

  async load(): Promise<VaultState> {
    if (this.hydrated && this.cachedState) {
      return this.cachedState;
    }
    if (!(await this.drive.isConfiguredAsync())) {
      this.cachedState = createEmptyVaultState('memory_local');
      this.hydrated = true;
      return this.cachedState;
    }
    // Throws VaultUnavailableError on ANY Drive error — NEVER falls back to demo data!
    const { state } = await this.drive.hydrateFromDrive('google_drive');
    this.cachedState = state;
    this.hydrated = true;
    return state;
  }

  async save(state: VaultState, dirty: DirtySyncScope): Promise<void> {
    if (!this.hydrated) {
      throw new VaultUnavailableError('尚未完成 Google Drive 安全載入，已拒絕寫入以防覆蓋真實資料');
    }
    this.cachedState = state;
    if (!(await this.drive.isConfiguredAsync())) return;

    await this.drive.pushPartitionedDelta(state, dirty);
    state.syncStatus.lastDriveSyncAt = new Date().toISOString();
    state.syncStatus.lastDriveError = undefined;
    state.syncStatus.pendingDriveSyncCount = 0;
  }
}
