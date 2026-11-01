import { UnrecoverableError } from 'bullmq';
import { DiscordAPIError, Routes, type REST } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../src/logger.js';
import { createJobHandlers } from '../../src/queue/handlers/index.js';

const channelId = '123456789012345678';
const logger = { debug: vi.fn(), info: vi.fn() } as unknown as Logger;

function apiError(code: number, status: number): DiscordAPIError {
  return new DiscordAPIError(
    { code, message: 'x' },
    code,
    status,
    'POST',
    'https://discord.com/api',
    { body: undefined, files: undefined },
  );
}

function setup() {
  const rest = { post: vi.fn(), delete: vi.fn() };
  return { rest, handlers: createJobHandlers({ rest: rest as unknown as REST, logger }) };
}

describe('system.test-message', () => {
  const payload = { channelId, requestedBy: '223456789012345678', delaySeconds: 30 };

  it('posts to the channel without pinging anyone', async () => {
    const { rest, handlers } = setup();
    await handlers['system.test-message'](payload);
    const [route, options] = rest.post.mock.calls[0]!;
    expect(route).toBe(Routes.channelMessages(channelId));
    expect(options.body.allowed_mentions).toEqual({ parse: [] });
    expect(options.body.content).toContain('30s');
  });

  it('does not retry when Discord refuses for good', async () => {
    const { rest, handlers } = setup();
    rest.post.mockRejectedValue(apiError(50001, 403));
    await expect(handlers['system.test-message'](payload)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it.each([429, 500, 503])('retries on HTTP %i', async (status) => {
    const { rest, handlers } = setup();
    rest.post.mockRejectedValue(apiError(0, status));
    await expect(handlers['system.test-message'](payload)).rejects.toBeInstanceOf(DiscordAPIError);
  });
});

describe('system.delete-probe-channel', () => {
  it('deletes the channel', async () => {
    const { rest, handlers } = setup();
    await handlers['system.delete-probe-channel']({ channelId });
    expect(rest.delete).toHaveBeenCalledWith(Routes.channel(channelId));
  });

  it('treats an already deleted channel as success', async () => {
    const { rest, handlers } = setup();
    rest.delete.mockRejectedValue(apiError(10003, 404));
    await expect(handlers['system.delete-probe-channel']({ channelId })).resolves.toBeUndefined();
  });

  it('does not retry a missing-permission refusal', async () => {
    const { rest, handlers } = setup();
    rest.delete.mockRejectedValue(apiError(50013, 403));
    await expect(handlers['system.delete-probe-channel']({ channelId })).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
