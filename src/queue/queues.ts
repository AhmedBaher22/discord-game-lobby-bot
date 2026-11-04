import { Queue, type DefaultJobOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { jobSchemas, type JobName, type JobPayload } from './jobs.js';

export const SYSTEM_QUEUE = 'system';
export const SWEEP_INTERVAL_MS = 60_000;

export const defaultJobOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5_000 },
  // BullMQ keeps finished jobs forever unless told otherwise.
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 5_000 },
} satisfies DefaultJobOptions;

export function createSystemQueue(connection: Redis, name = SYSTEM_QUEUE): Queue {
  return new Queue(name, { connection, defaultJobOptions });
}

export interface AddJobOptions {
  delayMs?: number;
  /**
   * Adding a second job with the same ID is ignored. Separate parts with '-', as in
   * escalate-42-1: BullMQ refuses all-digit IDs and most IDs containing ':'.
   */
  jobId?: string;
}

/** The only way to add a job: the payload is checked here and again by the worker. */
export async function addJob<N extends JobName>(
  queue: Queue,
  name: N,
  payload: JobPayload<N>,
  { delayMs, jobId }: AddJobOptions = {},
): Promise<string | undefined> {
  const data = jobSchemas[name].parse(payload);
  const job = await queue.add(name, data, {
    ...(delayMs !== undefined && { delay: delayMs }),
    ...(jobId !== undefined && { jobId }),
  });
  return job.id;
}

/** The nightly IGDB refresh, at a quiet hour. */
export const CATALOG_IMPORT_PATTERN = '0 4 * * *';

/**
 * Safe on every startup: re-running with the same ID updates the schedule, never duplicates it.
 * The catalog refresh is scheduled only when IGDB credentials are set, and removed otherwise.
 */
export async function registerSchedulers(
  queue: Queue,
  { catalogImport }: { catalogImport: boolean } = { catalogImport: false },
): Promise<void> {
  await queue.upsertJobScheduler(
    'system.sweep',
    { every: SWEEP_INTERVAL_MS },
    { name: 'system.sweep', data: {}, opts: { ...defaultJobOptions, attempts: 1 } },
  );
  if (catalogImport) {
    await queue.upsertJobScheduler(
      'catalog.import',
      { pattern: CATALOG_IMPORT_PATTERN, tz: 'UTC' },
      {
        name: 'catalog.import',
        data: { kind: 'incremental' },
        opts: {
          ...defaultJobOptions,
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
        },
      },
    );
  } else {
    await queue.removeJobScheduler('catalog.import');
  }
}
