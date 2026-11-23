import type { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProducerConnection, createWorkerConnection } from '../../src/queue/connection.js';
import type { JobHandlers } from '../../src/queue/jobs.js';
import { addJob, createSystemQueue, registerSchedulers } from '../../src/queue/queues.js';
import { createWorker } from '../../src/queue/worker.js';
import { REDIS_URL, silentLogger, uniqueName } from './helpers.js';

const channelId = '123456789012345678';

function recordingHandlers() {
  const deleted: string[] = [];
  const handlers: JobHandlers = {
    'system.sweep': vi.fn(async () => undefined),
    'system.test-message': vi.fn(async () => undefined),
    'system.delete-probe-channel': vi.fn(async ({ channelId: id }) => {
      deleted.push(id);
    }),
    'catalog.import': vi.fn(async () => undefined),
    'lobby.open-channels': vi.fn(async () => undefined),
    'lobby.expire': vi.fn(async () => undefined),
    'lobby.add-voice': vi.fn(async () => undefined),
    'channel.check': vi.fn(async () => undefined),
  };
  return { deleted, handlers };
}

const connections: Redis[] = [];
function producer() {
  const connection = createProducerConnection(REDIS_URL, silentLogger);
  connections.push(connection);
  return connection;
}
function workerConnection() {
  const connection = createWorkerConnection(REDIS_URL, silentLogger);
  connections.push(connection);
  return connection;
}

async function startWorker(queueName: string, handlers: JobHandlers): Promise<Worker> {
  const worker = createWorker({
    connection: workerConnection(),
    handlers,
    logger: silentLogger,
    queueName,
  });
  await worker.waitUntilReady();
  return worker;
}

describe('job queue', () => {
  let queue: Queue;
  let queueName: string;
  const workers: Worker[] = [];

  beforeEach(async () => {
    queueName = uniqueName('test');
    queue = createSystemQueue(producer(), queueName);
    await queue.waitUntilReady();
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.close()));
    await queue.obliterate({ force: true });
    await queue.close();
  });

  afterAll(() => {
    for (const connection of connections) connection.disconnect();
  });

  it('runs on a Redis that will not evict jobs', async () => {
    const redis = producer();
    await new Promise((resolve) => redis.once('ready', resolve));
    const [, policy] = (await redis.config('GET', 'maxmemory-policy')) as [string, string];
    expect(policy).toBe('noeviction');
  });

  it('fires a delayed job after its delay, not before', async () => {
    const { deleted, handlers } = recordingHandlers();
    workers.push(await startWorker(queueName, handlers));

    const started = Date.now();
    await addJob(queue, 'system.delete-probe-channel', { channelId }, { delayMs: 1_500 });

    await vi.waitFor(() => expect(deleted).toEqual([channelId]), { timeout: 10_000, interval: 50 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_500);
  });

  it('keeps a delayed job through a worker restart and runs it exactly once', async () => {
    const first = recordingHandlers();
    const worker = await startWorker(queueName, first.handlers);
    await addJob(queue, 'system.delete-probe-channel', { channelId }, { delayMs: 2_000 });

    await worker.close();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(first.deleted).toEqual([]);
    expect(await queue.getDelayedCount()).toBe(1);

    const second = recordingHandlers();
    workers.push(await startWorker(queueName, second.handlers));
    await vi.waitFor(() => expect(second.deleted).toEqual([channelId]), {
      timeout: 15_000,
      interval: 50,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(second.deleted).toEqual([channelId]);
    expect(first.deleted).toEqual([]);
  });

  it('ignores a second job with the same ID', async () => {
    const { deleted, handlers } = recordingHandlers();
    const options = { delayMs: 500, jobId: `probe-vc-${channelId}` };
    await addJob(queue, 'system.delete-probe-channel', { channelId }, options);
    await addJob(queue, 'system.delete-probe-channel', { channelId }, options);
    expect(await queue.getDelayedCount()).toBe(1);

    workers.push(await startWorker(queueName, handlers));
    await vi.waitFor(() => expect(deleted.length).toBe(1), { timeout: 10_000, interval: 50 });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(deleted.length).toBe(1);
  });

  it('accepts the job ID format the plan will use, without colons', async () => {
    await expect(
      addJob(queue, 'system.delete-probe-channel', { channelId }, { jobId: 'escalate-42-1' }),
    ).resolves.toBe('escalate-42-1');
  });

  it.each(['probe:42', '12345'])(
    'refuses the job ID %s, as the convention warns',
    async (jobId) => {
      await expect(
        addJob(queue, 'system.delete-probe-channel', { channelId }, { jobId }),
      ).rejects.toThrow(/Custom Id/);
    },
  );

  it('refuses a bad payload before it reaches Redis', async () => {
    await expect(
      addJob(queue, 'system.delete-probe-channel', { channelId: 'nope' }),
    ).rejects.toThrow();
    expect(await queue.getWaitingCount()).toBe(0);
    expect(await queue.getDelayedCount()).toBe(0);
  });

  it('retries a failing job with backoff, then succeeds', async () => {
    let calls = 0;
    const { handlers } = recordingHandlers();
    handlers['system.sweep'] = async () => {
      calls += 1;
      if (calls === 1) throw new Error('temporary');
    };
    workers.push(await startWorker(queueName, handlers));
    await queue.add('system.sweep', {}, { attempts: 2, backoff: { type: 'fixed', delay: 100 } });
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 10_000, interval: 50 });
  });

  it('does not retry a job with an invalid payload', async () => {
    const { handlers } = recordingHandlers();
    const worker = await startWorker(queueName, handlers);
    workers.push(worker);
    const failed = new Promise<number>((resolve) =>
      worker.once('failed', (job) => resolve(job?.attemptsMade ?? -1)),
    );
    await queue.add('system.delete-probe-channel', { channelId: 'bad' }, { attempts: 5 });
    expect(await failed).toBe(1);
  });

  it('registers the sweep scheduler once, however many times it starts', async () => {
    await registerSchedulers(queue);
    await registerSchedulers(queue);
    await registerSchedulers(queue);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((s) => s.key)).toEqual(['system.sweep']);
    const { waiting, delayed } = await queue.getJobCounts('waiting', 'delayed');
    expect((waiting ?? 0) + (delayed ?? 0)).toBe(1);
    await queue.removeJobScheduler('system.sweep');
  });

  it('fails fast rather than hanging when Redis is unreachable', async () => {
    const dead = createProducerConnection('redis://127.0.0.1:1', silentLogger);
    connections.push(dead);
    const started = Date.now();
    await expect(dead.ping()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
