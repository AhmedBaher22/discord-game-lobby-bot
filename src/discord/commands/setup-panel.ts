import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Guild,
  type SlashCommandSubcommandGroupBuilder,
} from 'discord.js';
import { isGuildMuted, muteGuild, unmuteGuilds } from '../../domain/players/profile.js';
import { UserFacingError } from '../../errors.js';
import { buildSetupPanel } from '../players/panels.js';
import { gameListView, panelReply, privateText, settingsView, viewerOf } from '../players/views.js';
import type { AppContext, ComponentHandler } from '../types.js';

export function addPanelGroup(group: SlashCommandSubcommandGroupBuilder) {
  return group
    .setName('panel')
    .setDescription('A message members use to set up their games and notifications')
    .addSubcommand((sub) =>
      sub
        .setName('post')
        .setDescription('Post the setup panel in a channel')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Where to post it. Leave empty for this channel.')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    );
}

export async function handlePanel(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  _ctx: AppContext,
): Promise<void> {
  const chosen = interaction.options.getChannel('channel');
  const channel = guild.channels.cache.get(chosen?.id ?? interaction.channelId);
  if (!channel?.isTextBased() || channel.isThread() || channel.isVoiceBased()) {
    throw new UserFacingError('Choose a text channel for the panel.');
  }
  const me = await guild.members.fetchMe();
  const permissions = channel.permissionsFor(me);
  if (!permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    throw new UserFacingError(
      `The bot can't post in <#${channel.id}>. It needs View Channel and Send Messages there.`,
    );
  }
  try {
    const panel = buildSetupPanel();
    const message = await channel.send({
      components: panel.components,
      flags: panel.flags,
      allowedMentions: { parse: [] },
    });
    await interaction.editReply(
      `Posted in <#${channel.id}>: ${message.url}\nPin it so members find it.`,
    );
  } catch (error) {
    if (error instanceof DiscordAPIError) {
      throw new UserFacingError(
        `Discord refused to post the panel (${error.code}: ${error.message}).`,
      );
    }
    throw error;
  }
}

const gamesButton: ComponentHandler = {
  feature: 'panel',
  action: 'games',
  async execute(interaction, _id, ctx) {
    await interaction.reply(panelReply(await gameListView(ctx, viewerOf(interaction)), true));
  },
};

const notifyButton: ComponentHandler = {
  feature: 'panel',
  action: 'notify',
  async execute(interaction, _id, ctx) {
    await interaction.reply(panelReply(await settingsView(ctx, viewerOf(interaction)), true));
  },
};

const muteButton: ComponentHandler = {
  feature: 'panel',
  action: 'mute',
  async execute(interaction, _id, ctx) {
    const guildId = interaction.guildId;
    if (!guildId) throw new UserFacingError('This control only works in a server.');
    const userId = interaction.user.id;
    if (await isGuildMuted(ctx.db, userId, guildId)) {
      await unmuteGuilds(ctx.db, userId, [guildId]);
      await interaction.reply(
        privateText('Unmuted. You can get notices from this server again.', true),
      );
    } else {
      await muteGuild(ctx.db, userId, guildId);
      await interaction.reply(
        privateText(
          'Muted. You get no notices from this server. Press the button again to unmute.',
          true,
        ),
      );
    }
  },
};

export const setupPanelComponents: readonly ComponentHandler[] = [
  gamesButton,
  notifyButton,
  muteButton,
];
