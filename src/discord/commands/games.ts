import {
  ApplicationIntegrationType,
  DiscordAPIError,
  InteractionContextType,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
} from 'discord.js';
import { gameRef, resolveGameId } from '../../domain/catalog/games.js';
import { truncate } from '../../domain/catalog/normalize.js';
import { searchGames } from '../../domain/catalog/search.js';
import {
  addGames,
  listGameIds,
  removeGames,
  searchListedGames,
  type AddResult,
} from '../../domain/players/game-list.js';
import { UserFacingError } from '../../errors.js';
import { gameChoices } from '../catalog/autocomplete.js';
import { gameScopeFor, guildNames, mutualGuilds } from '../players/live.js';
import { buildSearchModal, buildSearchResults } from '../players/panels.js';
import { gameListView, panelReply, privateText, viewerOf, panelUpdate } from '../players/views.js';
import type { AppContext, Command, ComponentHandler, ComponentInteraction } from '../types.js';

const gameOption =
  (description: string) => (option: import('discord.js').SlashCommandStringOption) =>
    option
      .setName('game')
      .setDescription(description)
      .setRequired(true)
      .setAutocomplete(true)
      .setMaxLength(100);

function describeAdd(result: AddResult): string {
  const parts: string[] = [];
  if (result.added.length > 0) {
    parts.push(`**Added:** ${result.added.map((g) => g.name).join(', ')}`);
  }
  if (result.alreadyListed > 0) {
    parts.push(
      result.alreadyListed === 1
        ? 'That game is already on your list.'
        : `${result.alreadyListed} were already on your list.`,
    );
  }
  if (result.notVisible > 0) parts.push("Some of those games aren't available to you.");
  return truncate(parts.join(' ') || 'Nothing changed.', 1_500);
}

export const gamesCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('games')
    .setDescription('Your list of games: you hear about lobbies for these')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addSubcommand((sub) => sub.setName('list').setDescription('Show and manage your game list'))
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a game to your list')
        .addStringOption(gameOption('Start typing a game name')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a game from your list')
        .addStringOption(gameOption('Start typing one of your games')),
    )
    .toJSON(),
  deploy: 'global',
  // Panels reply directly: a deferred reply can't become a layout panel.
  defer: 'none',
  async execute(interaction, ctx) {
    const inGuild = interaction.guildId !== null;
    const viewer = viewerOf(interaction);
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') {
      await interaction.reply(panelReply(await gameListView(ctx, viewer), inGuild));
      return;
    }

    const value = interaction.options.getString('game', true);
    if (sub === 'add') {
      const scope = gameScopeFor(ctx.client, viewer.userId, interaction.guildId);
      const gameId = await resolveGameId(ctx.db, value, interaction.guildId ?? scope);
      const result = await addGames(ctx.db, viewer.userId, [gameId], scope);
      await interaction.reply(
        privateText(`${describeAdd(result)}\nSee your list with \`/games list\`.`, inGuild),
      );
      return;
    }

    // Remove: autocomplete gives game:<id>; typed text falls back to the closest listed name.
    const id = /^game:(\d{1,9})$/.exec(value.trim())?.[1];
    const target = id
      ? Number(id)
      : (await searchListedGames(ctx.db, viewer.userId, value, 1))[0]?.id;
    const removed = target === undefined ? [] : await removeGames(ctx.db, viewer.userId, [target]);
    await interaction.reply(
      privateText(
        removed.length > 0
          ? `**Removed:** ${removed.join(', ')}`
          : `"${truncate(value, 80)}" isn't on your list.`,
        inGuild,
      ),
    );
  },
  async autocomplete(interaction, ctx) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'game') return interaction.respond([]);
    const userId = interaction.user.id;
    if (interaction.options.getSubcommand() === 'remove') {
      const games = await searchListedGames(ctx.db, userId, focused.value);
      return interaction.respond(
        games.map((g) => ({
          name: truncate(`${g.name}${g.releaseYear ? ` (${g.releaseYear})` : ''}`, 100),
          value: gameRef(g.id),
        })),
      );
    }
    const scope = gameScopeFor(ctx.client, userId, interaction.guildId);
    const names = guildNames(mutualGuilds(ctx.client, userId));
    await interaction.respond(
      await gameChoices(ctx.db, focused.value, interaction.guildId ?? scope, false, names),
    );
  },
};

const pageOf = (id: string | undefined) => {
  const page = Number(id);
  return Number.isInteger(page) && page >= 0 ? page : 0;
};

async function showList(
  interaction: ComponentInteraction,
  ctx: AppContext,
  page: number,
  notice?: string,
): Promise<void> {
  const panel = await gameListView(ctx, viewerOf(interaction), page, notice);
  if (
    interaction.isMessageComponent() ||
    (interaction.isModalSubmit() && interaction.isFromMessage())
  ) {
    await interaction.update(panelUpdate(panel));
  } else {
    await interaction.reply(panelReply(panel, interaction.guildId !== null));
  }
}

const listHandler = (action: string, pageFor: (page: number) => number): ComponentHandler => ({
  feature: 'games',
  action,
  async execute(interaction, id, ctx) {
    await showList(interaction, ctx, pageFor(pageOf(id)));
  },
});

const addButton: ComponentHandler = {
  feature: 'games',
  action: 'add',
  async execute(interaction) {
    if (!interaction.isButton()) throw new UserFacingError('This control is no longer available.');
    await interaction.showModal(buildSearchModal());
  },
};

const searchModal: ComponentHandler = {
  feature: 'games',
  action: 'search',
  async execute(interaction, _id, ctx) {
    if (!interaction.isModalSubmit())
      throw new UserFacingError('This form is no longer available.');
    const query = interaction.fields.getTextInputValue('query');
    const userId = interaction.user.id;
    const scope = gameScopeFor(ctx.client, userId, interaction.guildId);
    const [hits, listed] = await Promise.all([
      searchGames(ctx.db, query, interaction.guildId ?? scope),
      listGameIds(ctx.db, userId),
    ]);
    const panel = buildSearchResults(
      query,
      hits,
      listed,
      guildNames(mutualGuilds(ctx.client, userId)),
    );
    if (interaction.isFromMessage()) {
      await interaction.update(panelUpdate(panel));
    } else {
      await interaction.reply(panelReply(panel, interaction.guildId !== null));
    }
  },
};

const pickSelect: ComponentHandler = {
  feature: 'games',
  action: 'pick',
  async execute(interaction, _id, ctx) {
    if (!interaction.isStringSelectMenu())
      throw new UserFacingError('This control is no longer available.');
    const ids = interaction.values.map(Number).filter(Number.isInteger);
    const scope = gameScopeFor(ctx.client, interaction.user.id, interaction.guildId);
    const result = await addGames(ctx.db, interaction.user.id, ids, scope);
    await showList(interaction, ctx, 0, describeAdd(result));
  },
};

const removeSelect: ComponentHandler = {
  feature: 'games',
  action: 'remove',
  async execute(interaction, id, ctx) {
    if (!interaction.isStringSelectMenu())
      throw new UserFacingError('This control is no longer available.');
    const removed = await removeGames(
      ctx.db,
      interaction.user.id,
      interaction.values.map(Number).filter(Number.isInteger),
    );
    await showList(
      interaction,
      ctx,
      pageOf(id),
      removed.length > 0 ? `**Removed:** ${removed.join(', ')}` : 'Those games were already gone.',
    );
  },
};

const addPlayingButton: ComponentHandler = {
  feature: 'games',
  action: 'addplaying',
  async execute(interaction, id, ctx) {
    const gameId = Number(id);
    if (!Number.isInteger(gameId)) throw new UserFacingError('That game is no longer available.');
    const scope = gameScopeFor(ctx.client, interaction.user.id, interaction.guildId);
    const result = await addGames(ctx.db, interaction.user.id, [gameId], scope);
    await showList(interaction, ctx, 0, describeAdd(result));
  },
};

/** Sends the list to the person's DMs, where it stays as a normal message. */
const dmButton: ComponentHandler = {
  feature: 'games',
  action: 'dm',
  async execute(interaction, _id, ctx) {
    const panel = await gameListView(ctx, { userId: interaction.user.id, guild: null });
    try {
      await interaction.user.send({
        components: panel.components,
        flags: panel.flags,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      if (
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser
      ) {
        throw new UserFacingError(
          "Your DMs are closed for this server. Allow direct messages in this server's privacy settings, then try again.",
        );
      }
      throw error;
    }
    await interaction.reply(privateText('Sent to your DMs.', true));
  },
};

export const gamesComponents: readonly ComponentHandler[] = [
  listHandler('page', (page) => page),
  listHandler('prev', (page) => Math.max(0, page - 1)),
  listHandler('next', (page) => page + 1),
  addButton,
  searchModal,
  pickSelect,
  removeSelect,
  addPlayingButton,
  dmButton,
];
