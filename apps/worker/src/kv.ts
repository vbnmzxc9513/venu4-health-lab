import type { WorkerEnv } from './env.js';

interface MemoryEntry {
  value: string;
  expiresAtMs: number | null;
}

/** Process-local fallback map used during local dev / unit tests when VAULT_KV is unbound */
const memoryFallback = new Map<string, MemoryEntry>();

export class VaultKvStore {
  private kv: KVNamespace | undefined;

  constructor(env: WorkerEnv) {
    this.kv = env.VAULT_KV;
  }

  get isPersistent(): boolean {
    return Boolean(this.kv);
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.kv) {
      const raw = await this.kv.get(key);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    }

    const entry = memoryFallback.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && Date.now() > entry.expiresAtMs) {
      memoryFallback.delete(key);
      return null;
    }
    try {
      return JSON.parse(entry.value) as T;
    } catch {
      return null;
    }
  }

  async putJson(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (this.kv) {
      await this.kv.put(key, serialized, ttlSeconds ? { expirationTtl: Math.max(60, ttlSeconds) } : undefined);
      return;
    }
    memoryFallback.set(key, {
      value: serialized,
      expiresAtMs: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
    });
  }

  async delete(key: string): Promise<void> {
    if (this.kv) {
      await this.kv.delete(key);
      return;
    }
    memoryFallback.delete(key);
  }
}

export function clearMemoryKvForTests(): void {
  memoryFallback.clear();
}
