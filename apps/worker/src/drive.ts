import { VaultService } from './domain/commands.js';
import type { WorkerEnv } from './env.js';
import type { VaultKvStore } from './kv.js';
import { renderMonthlyMarkdown } from './storage/exporters.js';
import { DirectDriveVaultRepository, InMemoryVaultRepository } from './storage/repository.js';
import {
  DriveApiError,
  ValidationError,
  VaultUnavailableError,
  VersionConflictError,
  type VaultState,
} from './storage/types.js';

export {
  DriveApiError,
  ValidationError,
  VaultUnavailableError,
  VersionConflictError,
  renderMonthlyMarkdown,
  type VaultState,
};

/**
 * Clean facade composing VaultService with DirectDriveVaultRepository (fail-closed)
 * or InMemoryVaultRepository (for isolated tests with optional explicit seedState).
 */
export class GoogleDriveVault extends VaultService {
  constructor(env: WorkerEnv, kv?: VaultKvStore, seedStateForTests?: VaultState) {
    super(
      seedStateForTests
        ? new InMemoryVaultRepository(seedStateForTests)
        : new DirectDriveVaultRepository(env, kv)
    );
  }
}
