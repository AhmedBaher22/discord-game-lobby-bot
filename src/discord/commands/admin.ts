import {
  ApplicationIntegrationType,
  ChannelType,
  DiscordAPIError,
  InteractionContextType,
  OverwriteType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js';
import { categoryKindEnum, type CategoryKind, type GuildSettings } from '../../db/schema/index.js';
import {
  addCategory,
  getGuildSettings,
  listCategories,
  removeCategory,
  updateGuildSettings,
} from '../../domain/guild-settings/service.js';
import { LIMITS } from '../../domain/guild-settings/validation.js';
import { UserFacingError } from '../../errors.js';
import { addJob } from '../../queue/queues.js';
import { fitLines } from '../format.js';
import { CATEGORY_PERMISSIONS, REQUIRED_PERMISSIONS, missingPermissions } from '../permissions.js';
import { checkDatabase, checkRedis } from '../services.js';
import type { AppContext, Command } from '../types.js';
import {
  formatCheckReport,
  pickProbeCategory,
  type CategoryFact,
  type LobbyChannelFact,
} from './admin-check.js';
import { addGameGroup, autocompleteGame, handleGame } from './admin-game.js';
import { addPanelGroup, handlePanel } from './setup-panel.js';

export const PROBE_CHANNEL_TTL_SECONDS = 120;
const TEST_JOB_MAX_SECONDS = 600;

const kindChoices = categoryKindEnum.enumValues.map((kind) => ({ name: kind, value: kind }));

const data = new SlashCommandBuilder()
  .setName('admin')
  .setDescription('Server setup for the lobby bot')
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommandGroup((group) =>
    group
      .setName('config')
      .setDescription('Server settings')
      .addSubcommand((sub) => sub.setName('view').setDescription('Show all settings'))
      .addSubcommand((sub) =>
        sub
          .setName('lobby-channel')
          .setDescription('Set where lobby posts go')
          .addChannelOption((option) =>
            option
              .setName('channel')
              .setDescription('Leave empty to clear')
              .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('not-playing-role')
          .setDescription('Set the role that opts members out of notifications')
          .addRoleOption((option) => option.setName('role').setDescription('Leave empty to clear')),
      )
      .addSubcommand((sub) =>
        sub
          .setName('limits')
          .setDescription('Set timers and caps')
          .addIntegerOption((option) =>
            option
              .setName('empty-vc-minutes')
              .setDescription('Minutes an empty temporary channel stays open')
              .setMinValue(LIMITS.emptyVcTtlMin.min)
              .setMaxValue(LIMITS.emptyVcTtlMin.max),
          )
          .addIntegerOption((option) =>
            option
              .setName('escalation-minutes')
              .setDescription('Minutes before an unfilled lobby notifies more people')
              .setMinValue(LIMITS.escalationMin.min)
              .setMaxValue(LIMITS.escalationMin.max),
          )
          .addIntegerOption((option) =>
            option
              .setName('lobby-expiry-minutes')
              .setDescription('Minutes an unfilled lobby stays open')
              .setMinValue(LIMITS.lobbyExpiryMin.min)
              .setMaxValue(LIMITS.lobbyExpiryMin.max),
          )
          .addIntegerOption((option) =>
            option
              .setName('hangout-cap')
              .setDescription('Maximum people in hangouts and watch parties')
              .setMinValue(LIMITS.hangoutCap.min)
              .setMaxValue(LIMITS.hangoutCap.max),
          )
          .addIntegerOption((option) =>
            option
              .setName('squad-cap')
              .setDescription('Maximum squad size for games with larger teams')
              .setMinValue(LIMITS.maxSquadCap.min)
              .setMaxValue(LIMITS.maxSquadCap.max),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('notify-via')
          .setDescription('Set how notifications are delivered by default')
          .addStringOption((option) =>
            option
              .setName('method')
              .setDescription('Delivery method')
              .setRequired(true)
              .addChoices(
                { name: 'Direct message', value: 'dm' },
                { name: 'Channel mention', value: 'channel' },
              ),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('timezone')
          .setDescription('Set the default timezone')
          .addStringOption((option) =>
            option
              .setName('zone')
              .setDescription('For example Europe/Paris or America/New_York')
              .setRequired(true),
          ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('category')
      .setDescription('Where temporary channels may be created')
      .addSubcommand((sub) =>
        sub
          .setName('add')
          .setDescription('Allow temporary channels in a category')
          .addStringOption((option) =>
            option
              .setName('kind')
              .setDescription('Type of channel')
              .setRequired(true)
              .addChoices(...kindChoices),
          )
          .addChannelOption((option) =>
            option
              .setName('category')
              .setDescription('The category')
              .setRequired(true)
              .addChannelTypes(ChannelType.GuildCategory),
          )
          .addStringOption((option) =>
            option
              .setName('label')
              .setDescription('A name for this section, such as Hobbies')
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('remove')
          .setDescription('Stop using a category')
          .addChannelOption((option) =>
            option
              .setName('category')
              .setDescription('The category')
              .setRequired(true)
              .addChannelTypes(ChannelType.GuildCategory),
          )
          .addStringOption((option) =>
            option
              .setName('kind')
              .setDescription('Only this type. Leave empty for all types.')
              .addChoices(...kindChoices),
          ),
      )
      .addSubcommand((sub) => sub.setName('list').setDescription('List configured categories')),
  )
  .addSubcommandGroup(addGameGroup)
  .addSubcommandGroup(addPanelGroup)
  .addSubcommand((sub) =>
    sub
      .setName('check')
      .setDescription('Check permissions, services and setup')
      .addBooleanOption((option) =>
        option
          .setName('probe-vc')
          .setDescription('Also create a real locked voice channel, deleted after 2 minutes'),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('test-job')
      .setDescription('Post to this channel from a delayed background job')
      .addIntegerOption((option) =>
        option
          .setName('seconds')
          .setDescription('Delay in seconds')
          .setMinValue(1)
          .setMaxValue(TEST_JOB_MAX_SECONDS),
      ),
  )
  .toJSON();

/** Discord's permission gate can be changed by server admins, so the real check happens here. */
export function requireManageGuild(
  interaction: Pick<ChatInputCommandInteraction, 'guild' | 'memberPermissions'>,
): Guild {
  if (!interaction.guild) throw new UserFacingError('This command only works in a server.');
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    throw new UserFacingError('You need the Manage Server permission to use this.');
  }
  return interaction.guild;
}

function formatSettings(settings: GuildSettings): string {
  const channel = settings.lobbyChannelId ? `<#${settings.lobbyChannelId}>` : 'not set';
  const role = settings.notPlayingRoleId ? `<@&${settings.notPlayingRoleId}>` : 'not set';
  return [
    `Lobby channel: ${channel}`,
    `Not-playing role: ${role}`,
    `Empty channel timer: ${settings.emptyVcTtlMin} min`,
    `Escalation timer: ${settings.escalationMin} min`,
    `Lobby expiry: ${settings.lobbyExpiryMin} min`,
    `Hangout cap: ${settings.hangoutCap}`,
    `Squad cap: ${settings.maxSquadCap}`,
    `Notify via: ${settings.notifyVia}`,
    `Timezone: ${settings.timezone}`,
  ].join('\n');
}

/**
 * The first line of a config reply. The channel and role options are optional, so sending the
 * command without picking one clears the setting; the reply must say so rather than "Saved".
 */
export function describeConfigChange(sub: string, patch: Record<string, unknown>): string {
  if (sub === 'lobby-channel') {
    return patch.lobbyChannelId
      ? `Lobby channel set to <#${String(patch.lobbyChannelId)}>.`
      : 'Lobby channel cleared, because no channel was picked. To set one, run the command again and fill in the **channel** option.';
  }
  if (sub === 'not-playing-role') {
    return patch.notPlayingRoleId
      ? `Not-playing role set to <@&${String(patch.notPlayingRoleId)}>. Members with it get no notices from this server.`
      : 'Not-playing role cleared, because no role was picked. To set one, run the command again and fill in the **role** option.';
  }
  return 'Saved.';
}

async function handleConfig(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ctx: AppContext,
): Promise<void> {
  const { options } = interaction;
  const sub = options.getSubcommand();
  let patch: Record<string, unknown>;
  switch (sub) {
    case 'view':
      await interaction.editReply({
        content: formatSettings(await getGuildSettings(ctx.db, guild.id)),
        allowedMentions: { parse: [] },
      });
      return;
    case 'lobby-channel':
      patch = { lobbyChannelId: options.getChannel('channel')?.id ?? null };
      break;
    case 'not-playing-role':
      patch = { notPlayingRoleId: options.getRole('role')?.id ?? null };
      break;
    case 'limits': {
      const values = {
        emptyVcTtlMin: options.getInteger('empty-vc-minutes'),
        escalationMin: options.getInteger('escalation-minutes'),
        lobbyExpiryMin: options.getInteger('lobby-expiry-minutes'),
        hangoutCap: options.getInteger('hangout-cap'),
        maxSquadCap: options.getInteger('squad-cap'),
      };
      patch = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
      break;
    }
    case 'notify-via':
      patch = { notifyVia: options.getString('method', true) };
      break;
    case 'timezone':
      patch = { timezone: options.getString('zone', true) };
      break;
    default:
      throw new Error(`Unknown config subcommand: ${sub}`);
  }
  const updated = await updateGuildSettings(ctx.db, guild.id, patch);
  await interaction.editReply({
    content: `${describeConfigChange(sub, patch)}\n\n${formatSettings(updated)}`,
    allowedMentions: { parse: [] },
  });
}

async function handleCategory(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ctx: AppContext,
): Promise<void> {
  const { options } = interaction;
  const sub = options.getSubcommand();
  if (sub === 'list') {
    const rows = await listCategories(ctx.db, guild.id);
    await interaction.editReply({
      content:
        rows.length === 0
          ? 'No categories yet. Add one with `/admin category add`.'
          : fitLines(rows.map((r) => `${r.kind}: <#${r.categoryId}> "${r.label}"`)),
      // Labels are free text, so an admin's "@everyone" label must not ping anyone.
      allowedMentions: { parse: [] },
    });
    return;
  }

  const category = options.getChannel('category', true, [ChannelType.GuildCategory]);
  if (sub === 'remove') {
    const kind = options.getString('kind') as CategoryKind | null;
    const removed = await removeCategory(ctx.db, guild.id, category.id, kind ?? undefined);
    await interaction.editReply(
      removed === 0 ? 'That category was not set up.' : `Removed <#${category.id}>.`,
    );
    return;
  }

  // Refuse now rather than failing later, when a lobby needs a channel.
  const me = await guild.members.fetchMe();
  const missing = missingPermissions(category.permissionsFor(me), CATEGORY_PERMISSIONS);
  if (missing.length > 0) {
    throw new UserFacingError(
      `The bot can't create channels in <#${category.id}>. It is missing: ${missing.join(', ')}.`,
    );
  }
  const row = await addCategory(ctx.db, guild.id, {
    kind: options.getString('kind', true) as CategoryKind,
    categoryId: category.id,
    label: options.getString('label', true),
  });
  await interaction.editReply(`Added <#${row.categoryId}> for ${row.kind} channels.`);
}

async function runProbe(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ctx: AppContext,
  categories: readonly CategoryFact[],
): Promise<string> {
  const target = pickProbeCategory(categories);
  if (!target) return 'Probe skipped: add a category with `/admin category add` first.';

  const botId = ctx.client.user?.id;
  if (!botId) throw new Error('Client user unavailable');

  let channelId: string;
  let channelName: string;
  try {
    const channel = await guild.channels.create({
      name: `probe-${interaction.user.username}`,
      type: ChannelType.GuildVoice,
      parent: target.entry.categoryId,
      userLimit: 2,
      permissionOverwrites: [
        {
          id: guild.roles.everyone.id,
          type: OverwriteType.Role,
          deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect],
        },
        {
          id: interaction.user.id,
          type: OverwriteType.Member,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect],
        },
        {
          id: botId,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.ManageChannels,
          ],
        },
      ],
    });
    channelId = channel.id;
    channelName = channel.name;
  } catch (error) {
    if (error instanceof DiscordAPIError) {
      ctx.logger.warn({ err: error, guildId: guild.id }, 'Probe channel creation refused');
      return `Probe FAILED: Discord refused to create the channel (${error.code}: ${error.message}).`;
    }
    throw error;
  }

  try {
    await addJob(
      ctx.queue,
      'system.delete-probe-channel',
      { channelId },
      { delayMs: PROBE_CHANNEL_TTL_SECONDS * 1_000, jobId: `probe-vc-${channelId}` },
    );
  } catch (error) {
    // Without its timer the channel would stay forever, so remove it right away.
    await guild.channels.delete(channelId).catch(() => undefined);
    throw error;
  }

  const link = `https://discord.com/channels/${guild.id}/${channelId}`;
  let dm: string;
  try {
    await interaction.user.send(`Probe voice channel "${channelName}": ${link}`);
    dm = 'Link sent by DM.';
  } catch (error) {
    if (
      error instanceof DiscordAPIError &&
      error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser
    ) {
      dm = 'Could not DM you (your DMs are closed for this server).';
    } else {
      throw error;
    }
  }
  return [
    `Probe channel created: ${link}`,
    dm,
    `Only you can see it, with a limit of 2. It is deleted in ${PROBE_CHANNEL_TTL_SECONDS / 60} minutes.`,
  ].join('\n');
}

async function handleCheck(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ctx: AppContext,
): Promise<void> {
  const me = await guild.members.fetchMe();
  const rows = await listCategories(ctx.db, guild.id);
  const categories = rows.map((entry): CategoryFact => {
    const channel = guild.channels.cache.get(entry.categoryId);
    return {
      entry,
      exists: channel !== undefined,
      missing: channel ? missingPermissions(channel.permissionsFor(me), CATEGORY_PERMISSIONS) : [],
      children: guild.channels.cache.filter((c) => c.parentId === entry.categoryId).size,
    };
  });
  const settings = await getGuildSettings(ctx.db, guild.id);
  let lobbyChannel: LobbyChannelFact = { state: 'unset' };
  if (settings.lobbyChannelId) {
    const posted = guild.channels.cache.get(settings.lobbyChannelId);
    const usable =
      posted?.isTextBased() === true &&
      posted
        .permissionsFor(me)
        .has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ]);
    lobbyChannel = { state: usable ? 'ok' : 'unusable', channelId: settings.lobbyChannelId };
  }

  const [database, redis, memberDataOk] = await Promise.all([
    checkDatabase(ctx.db),
    checkRedis(ctx.redis),
    guild.members.list({ limit: 1 }).then(
      () => true,
      () => false,
    ),
  ]);

  const report = formatCheckReport({
    database,
    redis,
    missingGuildPermissions: missingPermissions(me.permissions, REQUIRED_PERMISSIONS),
    categories,
    lobbyChannel,
    channelCount: guild.channels.channelCountWithoutThreads,
    memberDataOk,
    presencesCached: guild.presences.cache.size,
    members: {
      cached: guild.members.cache.size,
      total: guild.memberCount,
      loaded: ctx.players.membersLoaded.has(guild.id),
    },
    callerStatus: guild.presences.cache.get(interaction.user.id)?.status,
  });
  const probe = interaction.options.getBoolean('probe-vc')
    ? `\n\n**Voice channel probe**\n${await runProbe(interaction, guild, ctx, categories)}`
    : '';
  await interaction.editReply({ content: report + probe, allowedMentions: { parse: [] } });
}

async function handleTestJob(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
): Promise<void> {
  const seconds = interaction.options.getInteger('seconds') ?? 30;
  await addJob(
    ctx.queue,
    'system.test-message',
    { channelId: interaction.channelId, requestedBy: interaction.user.id, delaySeconds: seconds },
    { delayMs: seconds * 1_000 },
  );
  await interaction.editReply(`Scheduled. A background job posts here in ${seconds} seconds.`);
}

export const adminCommand: Command = {
  data,
  deploy: 'guild',
  defer: 'ephemeral',
  async execute(interaction, ctx) {
    const guild = requireManageGuild(interaction);
    const group = interaction.options.getSubcommandGroup(false);
    if (group === 'config') return handleConfig(interaction, guild, ctx);
    if (group === 'category') return handleCategory(interaction, guild, ctx);
    if (group === 'game') return handleGame(interaction, guild, ctx);
    if (group === 'panel') return handlePanel(interaction, guild, ctx);
    const sub = interaction.options.getSubcommand();
    if (sub === 'check') return handleCheck(interaction, guild, ctx);
    if (sub === 'test-job') return handleTestJob(interaction, ctx);
    throw new Error(`Unknown admin subcommand: ${sub}`);
  },
  async autocomplete(interaction, ctx) {
    // Suggestions only list games; changing anything is still checked in execute.
    if (interaction.options.getSubcommandGroup(false) === 'game')
      return autocompleteGame(interaction, ctx);
    await interaction.respond([]);
  },
};
