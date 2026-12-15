import type { WorkerEnv } from './env.js';

interface MemoryEntry {
  value: string;
  expiresAtMs: number | null;
}

/** Process-local fallback map used during local dev / unit tests when VAULT_KV is unbound */
const memoryFallback = new Map<string, MemoryEntry>();

export class VaultKvStore {
  private kv: KVNamespace | undefined;
  private coordinator: DurableObjectNamespace | undefined;

  constructor(env: WorkerEnv) {
    this.kv = env.VAULT_KV;
    this.coordinator = env.VAULT_COORDINATOR;
  }

  get isPersistent(): boolean {
    return Boolean(this.kv || this.coordinator);
  }

  private getCoordinatorStub(): DurableObjectStub | null {
    if (!this.coordinator) return null;
    return this.coordinator.get(this.coordinator.idFromName('single-user-vault'));
  }

  private isStronglyConsistentKey(key: string): boolean {
    return key.startsWith('oauth:');
  }

  private isEphemeralHandshakeKey(key: string): boolean {
    return (
      key.startsWith('oauth:pending:') ||
      key.startsWith('oauth:consent:') ||
      key.startsWith('oauth:code:')
    );
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.isStronglyConsistentKey(key)) {
      const stub = this.getCoordinatorStub();
      if (stub) {
        try {
          const res = await stub.fetch('https://vault.internal/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'kv_get', payload: { key } }),
          });
          if (res.ok) {
            const body = (await res.json()) as { result?: string | null };
            if (typeof body.result === 'string') {
              return JSON.parse(body.result) as T;
            }
            if (this.isEphemeralHandshakeKey(key)) {
              return null;
            }
          }
        } catch {
          // Fall through to KV read for resilience
        }
      }
    }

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
    if (this.isStronglyConsistentKey(key)) {
      const stub = this.getCoordinatorStub();
      if (stub) {
        const res = await stub.fetch('https://vault.internal/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'kv_put',
            payload: { key, value: serialized, ttlSeconds },
          }),
        });
        if (!res.ok) {
          throw new Error(`Coordinator kv_put failed (${res.status})`);
        }
        // Best-effort mirror long-lived keys to KV for inspection / backup
        if (this.kv && !this.isEphemeralHandshakeKey(key)) {
          await this.kv
            .put(key, serialized, ttlSeconds ? { expirationTtl: Math.max(60, ttlSeconds) } : undefined)
            .catch(() => undefined);
        }
        return;
      }
    }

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
    if (this.isStronglyConsistentKey(key)) {
      const stub = this.getCoordinatorStub();
      if (stub) {
        await stub
          .fetch('https://vault.internal/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'kv_delete', payload: { key } }),
          })
          .catch(() => undefined);
      }
    }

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
