import { Redis } from 'ioredis';
import type { Logger } from '../logger.js';

function create(url: string, logger: Logger, role: string, fastFail: boolean): Redis {
  const redis = new Redis(
    url,
    fastFail
      ? { maxRetriesPerRequest: 1, enableOfflineQueue: false }
      : { maxRetriesPerRequest: null },
  );
  redis.on('error', (err) => logger.error({ err, role }, 'Redis connection error'));
  return redis;
}

/** Workers wait out a Redis outage. BullMQ requires maxRetriesPerRequest: null here. */
export function createWorkerConnection(url: string, logger: Logger): Redis {
  return create(url, logger, 'worker', false);
}

/** Producers fail fast, so a Redis outage gives a quick clear error instead of a hung command. */
export function createProducerConnection(url: string, logger: Logger): Redis {
  return create(url, logger, 'producer', true);
}
