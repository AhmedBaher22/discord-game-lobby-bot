import type { Redis } from 'ioredis';
import { pingDatabase, type Db } from '../db/client.js';

export interface ServiceStatus {
  ok: boolean;
  latencyMs: number;
}

async function measure(check: () => Promise<unknown>): Promise<ServiceStatus> {
  const started = performance.now();
  try {
    await check();
    return { ok: true, latencyMs: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - started) };
  }
}

export const checkDatabase = (db: Db) => measure(() => pingDatabase(db));
export const checkRedis = (redis: Redis) => measure(() => redis.ping());

export function formatService(name: string, status: ServiceStatus): string {
  return status.ok ? `${name}: OK (${status.latencyMs} ms)` : `${name}: DOWN`;
}
