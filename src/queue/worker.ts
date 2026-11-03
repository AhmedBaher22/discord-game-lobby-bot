import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../logger.js';
import { isJobName, jobSchemas, type JobHandlers, type JobName } from './jobs.js';
import { SYSTEM_QUEUE } from './queues.js';

/** Validates a job and runs its handler. Bad jobs can't succeed on retry, so they fail for good. */
export async function dispatchJob(
  job: Pick<Job, 'name' | 'data'>,
  handlers: JobHandlers,
): Promise<void> {
  const { name } = job;
  if (!isJobName(name)) throw new UnrecoverableError(`Unknown job: ${name}`);

  const parsed = jobSchemas[name].safeParse(job.data);
  if (!parsed.success) throw new UnrecoverableError(`Invalid payload for ${name}`);

  const handler = handlers[name] as (payload: unknown) => Promise<void>;
  await handler(parsed.data);
}

export interface WorkerOptions {
  connection: Redis;
  handlers: JobHandlers;
  logger: Logger;
  queueName?: string;
  concurrency?: number;
}

export function createWorker({
  connection,
  handlers,
  logger,
  queueName = SYSTEM_QUEUE,
  concurrency = 5,
}: WorkerOptions): Worker {
  const worker = new Worker(queueName, (job) => dispatchJob(job, handlers), {
    connection,
    concurrency,
  });

  const fields = (job: Job | undefined) => ({ jobId: job?.id, job: job?.name as JobName });
  worker.on('completed', (job) => logger.debug(fields(job), 'Job completed'));
  worker.on('failed', (job, err) =>
    logger.error({ ...fields(job), err, attempt: job?.attemptsMade }, 'Job failed'),
  );
  worker.on('stalled', (jobId) => logger.warn({ jobId }, 'Job stalled'));
  // Without this listener a Redis blip would crash the process.
  worker.on('error', (err) => logger.error({ err }, 'Worker error'));
  return worker;
}
