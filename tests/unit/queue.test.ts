import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { JobHandlers } from '../../src/queue/jobs.js';
import { dispatchJob } from '../../src/queue/worker.js';

function handlers(): JobHandlers {
  return {
    'system.sweep': vi.fn(async () => undefined),
    'system.test-message': vi.fn(async () => undefined),
    'system.delete-probe-channel': vi.fn(async () => undefined),
    'catalog.import': vi.fn(async () => undefined),
    'lobby.open-channels': vi.fn(async () => undefined),
    'lobby.expire': vi.fn(async () => undefined),
    'lobby.add-voice': vi.fn(async () => undefined),
    'channel.check': vi.fn(async () => undefined),
  };
}

describe('dispatchJob', () => {
  it('passes a valid payload to its handler', async () => {
    const h = handlers();
    const data = { channelId: '123456789012345678' };
    await dispatchJob({ name: 'system.delete-probe-channel', data }, h);
    expect(h['system.delete-probe-channel']).toHaveBeenCalledWith(data);
  });

  it('fails an unknown job for good', async () => {
    await expect(dispatchJob({ name: 'nope', data: {} }, handlers())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('does not treat inherited object properties as job names', async () => {
    await expect(dispatchJob({ name: 'toString', data: {} }, handlers())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('fails an invalid payload for good without calling the handler', async () => {
    const h = handlers();
    await expect(
      dispatchJob({ name: 'system.delete-probe-channel', data: { channelId: 'x' } }, h),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(h['system.delete-probe-channel']).not.toHaveBeenCalled();
  });

  it('lets handler errors through so BullMQ can retry them', async () => {
    const h = handlers();
    vi.mocked(h['system.sweep']).mockRejectedValue(new Error('temporary'));
    await expect(dispatchJob({ name: 'system.sweep', data: {} }, h)).rejects.not.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
