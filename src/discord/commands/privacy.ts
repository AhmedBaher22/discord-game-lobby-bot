import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { deleteUserData, exportUserData } from '../../domain/players/privacy.js';
import { UserFacingError } from '../../errors.js';
import { buildCustomId } from '../router.js';
import type { Command, ComponentHandler } from '../types.js';

export const privacyCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('privacy')
    .setDescription('See or delete what the bot stores about you')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addSubcommand((sub) =>
      sub.setName('export').setDescription('Get a file with everything the bot stores about you'),
    )
    .addSubcommand((sub) =>
      sub.setName('delete').setDescription('Delete everything the bot stores about you'),
    )
    .toJSON(),
  deploy: 'global',
  defer: 'none',
  async execute(interaction, ctx) {
    const ephemeral =
      interaction.guildId !== null ? { flags: MessageFlags.Ephemeral as const } : {};
    if (interaction.options.getSubcommand() === 'export') {
      const data = await exportUserData(ctx.db, interaction.user.id);
      const file = new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2), 'utf8'), {
        name: 'lobby-bot-data.json',
      });
      await interaction.reply({
        content: `Everything the bot stores about you: ${data.games.length} games, ${data.ignored.length} ignored, ${data.blocked.length} blocked, ${data.mutedServers.length} muted servers.`,
        files: [file],
        ...ephemeral,
      });
      return;
    }
    await interaction.reply({
      content: [
        '**Delete everything the bot stores about you?**',
        'Your game list, notification settings, ignore and block lists, and muted servers are deleted now. This cannot be undone.',
        'Ignores and blocks other people set against you stay, because they protect those people. Nobody is told.',
      ].join('\n'),
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(buildCustomId('privacy', 'delete'))
            .setLabel('Delete everything')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(buildCustomId('privacy', 'cancel'))
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
      ...ephemeral,
    });
  },
};

const deleteButton: ComponentHandler = {
  feature: 'privacy',
  action: 'delete',
  async execute(interaction, _id, ctx) {
    if (!interaction.isButton()) throw new UserFacingError('This control is no longer available.');
    const result = await deleteUserData(ctx.db, interaction.user.id);
    ctx.players.forget(interaction.user.id);
    ctx.logger.info(result, 'User data deleted on request');
    await interaction.update({
      content: `Deleted: ${result.games} games, ${result.relations} ignore and block entries, ${result.mutes} muted servers, ${result.lobbies} past lobbies, and your settings. Using the bot again starts fresh.`,
      components: [],
    });
  },
};

const cancelButton: ComponentHandler = {
  feature: 'privacy',
  action: 'cancel',
  async execute(interaction) {
    if (!interaction.isButton()) throw new UserFacingError('This control is no longer available.');
    await interaction.update({ content: 'Nothing was deleted.', components: [] });
  },
};

export const privacyComponents: readonly ComponentHandler[] = [deleteButton, cancelButton];
