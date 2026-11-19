import type { Interaction } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { buildCustomId, createRouter, parseCustomId } from '../../src/discord/router.js';
import type { AppContext, Command, ComponentHandler } from '../../src/discord/types.js';
import { UserFacingError } from '../../src/errors.js';

describe('custom IDs', () => {
  it('round-trips', () => {
    expect(parseCustomId(buildCustomId('lobby', 'join', '42'))).toEqual({
      feature: 'lobby',
      action: 'join',
      id: '42',
    });
    expect(parseCustomId('lobby:join')).toEqual({
      feature: 'lobby',
      action: 'join',
      id: undefined,
    });
  });

  it.each(['', 'lobby', ':join', 'a:b:c:d'])('rejects %j', (value) => {
    expect(parseCustomId(value)).toBeUndefined();
  });
});

function logger() {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() };
  log.child.mockReturnValue(log);
  return log;
}

function context() {
  const log = logger();
  return { ctx: { logger: log } as unknown as AppContext, log };
}

function fakeCommand(name: string, overrides: Record<string, unknown> = {}) {
  const interaction = {
    id: '1',
    guildId: '2',
    user: { id: '3' },
    commandName: name,
    deferred: false,
    replied: false,
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    isUserContextMenuCommand: () => false,
    isButton: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    deferReply: vi.fn(async function (this: { deferred: boolean }) {
      this.deferred = true;
    }),
    editReply: vi.fn(async () => undefined),
    reply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
    respond: vi.fn(async () => undefined),
    ...overrides,
  };
  return { interaction, asInteraction: interaction as unknown as Interaction };
}

function command(execute: Command['execute'], defer: Command['defer'] = 'ephemeral'): Command {
  return { data: { name: 'test', description: 'x' }, deploy: 'guild', defer, execute };
}

describe('router', () => {
  it('defers before running a command', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    const order: string[] = [];
    interaction.deferReply.mockImplementation(async () => {
      order.push('defer');
    });
    await createRouter([command(async () => void order.push('run'))], [], ctx)(asInteraction);
    expect(order).toEqual(['defer', 'run']);
  });

  it('does not defer when the command asks not to', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    await createRouter([command(async () => undefined, 'none')], [], ctx)(asInteraction);
    expect(interaction.deferReply).not.toHaveBeenCalled();
  });

  it('shows a user-facing error as written, without logging it as a failure', async () => {
    const { ctx, log } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    const failing = command(async () => {
      throw new UserFacingError('Pick a smaller number.');
    });
    await createRouter([failing], [], ctx)(asInteraction);
    expect(interaction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Pick a smaller number.' }),
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('hides internal errors behind a code that matches the log', async () => {
    const { ctx, log } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    const failing = command(async () => {
      throw new Error('connection string postgres://secret');
    });
    await createRouter([failing], [], ctx)(asInteraction);

    const [[{ content }]] = interaction.editReply.mock.calls as unknown as [[{ content: string }]];
    expect(content).not.toContain('secret');
    const code = /code ([0-9a-f]{8})/.exec(content)?.[1];
    expect(code).toBeDefined();
    expect(log.error.mock.calls[0]![0]).toMatchObject({ errorCode: code });
  });

  it('uses reply when the failure happened before deferring', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    interaction.deferReply.mockRejectedValue(new Error('network'));
    await createRouter([command(async () => undefined)], [], ctx)(asInteraction);
    expect(interaction.reply).toHaveBeenCalledOnce();
  });

  it('survives when even the error message cannot be sent', async () => {
    const { ctx, log } = context();
    const { interaction, asInteraction } = fakeCommand('test');
    interaction.editReply.mockRejectedValue(new Error('Unknown interaction'));
    const failing = command(async () => {
      throw new Error('boom');
    });
    await expect(createRouter([failing], [], ctx)(asInteraction)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
  });

  it('answers an unknown command politely', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('gone');
    await createRouter([], [], ctx)(asInteraction);
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'This command is no longer available.' }),
    );
  });

  it('routes components by feature and action, passing the ID', async () => {
    const { ctx } = context();
    const execute = vi.fn(async () => undefined);
    const handler: ComponentHandler = { feature: 'lobby', action: 'join', execute };
    const { asInteraction } = fakeCommand('x', {
      customId: 'lobby:join:42',
      isChatInputCommand: () => false,
      isButton: () => true,
    });
    await createRouter([], [handler], ctx)(asInteraction);
    expect(execute).toHaveBeenCalledWith(asInteraction, '42', ctx);
  });

  it('answers a stale or tampered component politely', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('x', {
      customId: 'nonsense',
      isChatInputCommand: () => false,
      isButton: () => true,
    });
    await createRouter([], [], ctx)(asInteraction);
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'This control is no longer available.' }),
    );
  });

  it('answers failed autocomplete with an empty list', async () => {
    const { ctx } = context();
    const { interaction, asInteraction } = fakeCommand('test', {
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
    });
    const withAuto = command(async () => undefined);
    withAuto.autocomplete = async () => {
      throw new Error('db down');
    };
    await createRouter([withAuto], [], ctx)(asInteraction);
    expect(interaction.respond).toHaveBeenCalledWith([]);
  });
});
