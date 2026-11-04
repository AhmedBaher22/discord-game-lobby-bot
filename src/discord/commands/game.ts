import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { getGameView, resolveGameRef } from '../../domain/catalog/games.js';
import { UserFacingError } from '../../errors.js';
import { gameChoices } from '../catalog/autocomplete.js';
import { buildGameCard } from '../catalog/card.js';
import type { Command, ComponentHandler } from '../types.js';

export const gameCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('game')
    .setDescription('Look up games and their party sizes')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addSubcommand((sub) =>
      sub
        .setName('search')
        .setDescription('Show a game, its modes and its party sizes')
        .addStringOption((option) =>
          option
            .setName('game')
            .setDescription('Start typing a game name')
            .setRequired(true)
            .setAutocomplete(true)
            .setMaxLength(100),
        ),
    )
    .toJSON(),
  // Global, so it also works in DMs, where M3's game list setup happens.
  deploy: 'global',
  defer: 'ephemeral',
  async execute(interaction, ctx) {
    const view = await resolveGameRef(
      ctx.db,
      interaction.options.getString('game', true),
      interaction.guildId,
    );
    if (view.modes.length === 0) throw new UserFacingError(`${view.game.name} has no modes yet.`);
    await interaction.editReply(buildGameCard(view));
  },
  async autocomplete(interaction, ctx) {
    const focused = interaction.options.getFocused(true);
    await interaction.respond(
      focused.name === 'game' ? await gameChoices(ctx.db, focused.value, interaction.guildId) : [],
    );
  },
};

/** The mode dropdown on a game card: shows the picked mode's size, re-reading everything. */
export const gameModeSelect: ComponentHandler = {
  feature: 'game',
  action: 'mode',
  async execute(interaction, id, ctx) {
    if (!interaction.isStringSelectMenu())
      throw new UserFacingError('This control is no longer available.');
    const gameId = Number(id);
    const view = Number.isInteger(gameId)
      ? await getGameView(ctx.db, gameId, interaction.guildId)
      : undefined;
    if (!view) throw new UserFacingError('That game is no longer available.');
    const modeId = Number(interaction.values[0]);
    if (!view.modes.some((mode) => mode.id === modeId)) {
      throw new UserFacingError('That mode is no longer available. Search for the game again.');
    }
    await interaction.update(buildGameCard(view, modeId));
  },
};
