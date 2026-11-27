import { ApplicationCommandOptionType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  formatCheckReport,
  pickProbeCategory,
  type CheckFacts,
} from '../../src/discord/commands/admin-check.js';
import {
  adminCommand,
  describeConfigChange,
  requireManageGuild,
} from '../../src/discord/commands/admin.js';
import { deployables } from '../../src/discord/commands/index.js';
import { pingCommand } from '../../src/discord/commands/ping.js';
import { describeLoginError } from '../../src/discord/client.js';
import { planDeployment } from '../../src/discord/deploy.js';
import { UserFacingError } from '../../src/errors.js';

describe('requireManageGuild', () => {
  const guild = { id: '1' } as never;

  it('allows admins', () => {
    const memberPermissions = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
    expect(requireManageGuild({ guild, memberPermissions } as never)).toBe(guild);
  });

  it('refuses members without Manage Server', () => {
    const memberPermissions = new PermissionsBitField(PermissionFlagsBits.SendMessages);
    expect(() => requireManageGuild({ guild, memberPermissions } as never)).toThrow(
      UserFacingError,
    );
  });

  it('refuses outside a server', () => {
    expect(() => requireManageGuild({ guild: null, memberPermissions: null } as never)).toThrow(
      /only works in a server/,
    );
  });
});

describe('command definitions', () => {
  it('limits /admin to servers and Manage Server', () => {
    expect(adminCommand.data.default_member_permissions).toBe(
      PermissionFlagsBits.ManageGuild.toString(),
    );
    expect(adminCommand.data.contexts).toEqual([0]);
  });

  it('makes /ping available in DMs', () => {
    expect(pingCommand.data.contexts).toEqual([0, 1]);
    expect(pingCommand.deploy).toBe('global');
  });

  it('has every planned /admin subcommand', () => {
    const names = (adminCommand.data.options ?? []).flatMap((option) =>
      option.type === ApplicationCommandOptionType.SubcommandGroup
        ? (option.options ?? []).map((sub) => `${option.name} ${sub.name}`)
        : [option.name],
    );
    expect(names.sort()).toEqual(
      [
        'category add',
        'category list',
        'category remove',
        'check',
        'config lobby-channel',
        'config limits',
        'config not-playing-role',
        'config notify-via',
        'config timezone',
        'config view',
        'game add',
        'game add-mode',
        'game overrides',
        'game remove',
        'game reset',
        'game set-size',
        'panel post',
        'test-job',
      ].sort(),
    );
  });
});

describe('planDeployment', () => {
  it('in dev, keeps DM commands global and the rest on the test server', () => {
    const plan = planDeployment(deployables, 'dev');
    expect(plan.global.map((c) => c.name)).toEqual([
      'ping',
      'game',
      'games',
      'notifications',
      'block',
      'ignore',
      'privacy',
    ]);
    expect(plan.guild.map((c) => c.name)).toEqual([
      'lobby',
      'admin',
      'Block in lobbies',
      'Ignore in lobbies',
    ]);
  });

  it('in production, makes everything global', () => {
    const plan = planDeployment(deployables, 'prod');
    expect(plan.global.map((c) => c.name).sort()).toEqual(
      [
        'Block in lobbies',
        'Ignore in lobbies',
        'admin',
        'block',
        'game',
        'games',
        'ignore',
        'lobby',
        'notifications',
        'ping',
        'privacy',
      ].sort(),
    );
    expect(plan.guild).toEqual([]);
  });

  it('never registers a command both ways', () => {
    for (const target of ['dev', 'prod'] as const) {
      const plan = planDeployment(deployables, target);
      const global = plan.global.map((c) => c.name);
      expect(plan.guild.filter((c) => global.includes(c.name))).toEqual([]);
    }
  });
});

describe('describeLoginError', () => {
  it('explains a bad token', () => {
    expect(describeLoginError({ code: 'TokenInvalid' })).toMatch(/DISCORD_TOKEN/);
  });

  it('explains disabled intents', () => {
    expect(describeLoginError(new Error('Used disallowed intents'))).toMatch(/Presence Intent/);
    expect(describeLoginError({ code: 4014 })).toMatch(/Server Members Intent/);
  });

  it('leaves other errors alone', () => {
    expect(describeLoginError(new Error('network'))).toBeUndefined();
  });
});

describe('pickProbeCategory', () => {
  const fact = (categoryId: string, exists: boolean, missing: string[]) => ({
    entry: { kind: 'lobby' as const, label: 'x', categoryId },
    exists,
    missing,
  });

  it('prefers a category with nothing missing', () => {
    const picked = pickProbeCategory([fact('1', true, ['ManageRoles']), fact('2', true, [])]);
    expect(picked?.entry.categoryId).toBe('2');
  });

  it('still tries a category with missing permissions', () => {
    const picked = pickProbeCategory([fact('1', false, []), fact('2', true, ['ManageRoles'])]);
    expect(picked?.entry.categoryId).toBe('2');
  });

  it('skips when no category exists', () => {
    expect(pickProbeCategory([fact('1', false, [])])).toBeUndefined();
    expect(pickProbeCategory([])).toBeUndefined();
  });
});

describe('formatCheckReport', () => {
  const healthy: CheckFacts = {
    database: { ok: true, latencyMs: 2 },
    redis: { ok: true, latencyMs: 1 },
    missingGuildPermissions: [],
    categories: [],
    lobbyChannel: { state: 'ok', channelId: '123456789012345678' },
    channelCount: 10,
    memberDataOk: true,
    presencesCached: 3,
    members: { cached: 10, total: 10, loaded: true },
    callerStatus: 'online',
  };

  it('reports a healthy server', () => {
    const report = formatCheckReport(healthy);
    expect(report).toContain('Database: OK');
    expect(report).toContain('OK: nothing missing');
    expect(report).toContain('10 of 500 channels');
    expect(report).not.toContain('FAIL');
  });

  it('flags each problem', () => {
    const report = formatCheckReport({
      ...healthy,
      database: { ok: false, latencyMs: 5 },
      missingGuildPermissions: [{ name: 'ManageChannels', usedFor: 'temporary voice channels' }],
      categories: [
        {
          entry: { kind: 'lobby', label: 'Games', categoryId: '1' },
          exists: false,
          missing: [],
        },
        {
          entry: { kind: 'watch', label: 'Movies', categoryId: '2' },
          exists: true,
          missing: ['Connect'],
        },
      ],
      channelCount: 480,
      memberDataOk: false,
      callerStatus: undefined,
    });
    expect(report).toContain('Database: DOWN');
    expect(report).toContain('FAIL ManageChannels');
    expect(report).toContain('no longer exists');
    expect(report).toContain('missing Connect');
    expect(report).toContain('WARN 480 of 500');
    expect(report).toContain('FAIL Member data');
    expect(report).toContain('WARN Presence data');
  });

  it('says when the member list is still loading', () => {
    const report = formatCheckReport({
      ...healthy,
      members: { cached: 40, total: 5500, loaded: false },
    });
    expect(report).toContain('WARN Member list: still loading (40 of 5500)');
    expect(formatCheckReport(healthy)).toContain('OK Member list: 10 of 10 loaded');
  });

  it('stays under Discord message length with a full category list', () => {
    const categories = Array.from({ length: 30 }, (_, i) => ({
      entry: { kind: 'lobby' as const, label: 'x'.repeat(50), categoryId: `${i}`.repeat(18) },
      exists: true,
      missing: [],
    }));
    expect(formatCheckReport({ ...healthy, categories }).length).toBeLessThanOrEqual(2000);
  });
});

describe('describeConfigChange', () => {
  it('names what was set', () => {
    expect(describeConfigChange('not-playing-role', { notPlayingRoleId: '42' })).toMatch(
      /^Not-playing role set to <@&42>/,
    );
    expect(describeConfigChange('lobby-channel', { lobbyChannelId: '7' })).toBe(
      'Lobby channel set to <#7>.',
    );
  });

  it('says plainly when an empty option cleared a setting', () => {
    expect(describeConfigChange('not-playing-role', { notPlayingRoleId: null })).toMatch(
      /cleared, because no role was picked/,
    );
    expect(describeConfigChange('lobby-channel', { lobbyChannelId: null })).toMatch(
      /cleared, because no channel was picked/,
    );
  });

  it('keeps "Saved." for other settings', () => {
    expect(describeConfigChange('limits', { hangoutCap: 5 })).toBe('Saved.');
  });
});

describe('/admin config replies', () => {
  it('use the clear first line, not just "Saved."', async () => {
    const { vi } = await import('vitest');
    const service = await import('../../src/domain/guild-settings/service.js');
    const settings = {
      guildId: '1',
      lobbyChannelId: '42',
      notPlayingRoleId: null,
      emptyVcTtlMin: 10,
      escalationMin: 6,
      lobbyExpiryMin: 30,
      hangoutCap: 7,
      maxSquadCap: 7,
      notifyVia: 'dm',
      timezone: 'UTC',
    };
    const spy = vi.spyOn(service, 'updateGuildSettings').mockResolvedValue(settings as never);
    const editReply = vi.fn(async () => undefined);
    const interaction = {
      guild: { id: '1' },
      memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
      options: {
        getSubcommandGroup: () => 'config',
        getSubcommand: () => 'lobby-channel',
        getChannel: () => ({ id: '42' }),
      },
      editReply,
    };
    await adminCommand.execute(interaction as never, { db: {} } as never);
    expect(editReply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringMatching(/^Lobby channel set to <#42>\./) }),
    );
    spy.mockRestore();
  });
});
