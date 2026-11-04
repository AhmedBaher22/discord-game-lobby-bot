import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Guild,
  SlashCommandSubcommandGroupBuilder,
} from 'discord.js';
import {
  addServerGame,
  addServerGameMode,
  getGameView,
  listOverrides,
  pickMode,
  removeServerGame,
  resetOverrides,
  resolveGameRef,
  setOverride,
} from '../../domain/catalog/games.js';
import { MAX_PARTY_SIZE, MIN_PARTY_SIZE, describeSize } from '../../domain/catalog/party-size.js';
import { gameChoices, modeChoices } from '../catalog/autocomplete.js';
import { fitLines } from '../format.js';
import type { AppContext } from '../types.js';

/** Subcommands whose game must be one of this server's own. */
const OWN_GAME_ONLY = new Set(['add-mode', 'remove']);

export function addGameGroup(group: SlashCommandSubcommandGroupBuilder) {
  const gameOption =
    (description: string) => (option: import('discord.js').SlashCommandStringOption) =>
      option
        .setName('game')
        .setDescription(description)
        .setRequired(true)
        .setAutocomplete(true)
        .setMaxLength(100);
  const sizeOption =
    (required: boolean) => (option: import('discord.js').SlashCommandIntegerOption) =>
      option
        .setName('size')
        .setDescription(`Players in a party, ${MIN_PARTY_SIZE} to ${MAX_PARTY_SIZE}`)
        .setRequired(required)
        .setMinValue(MIN_PARTY_SIZE)
        .setMaxValue(MAX_PARTY_SIZE);

  return group
    .setName('game')
    .setDescription('Party sizes and games for this server')
    .addSubcommand((sub) =>
      sub
        .setName('set-size')
        .setDescription("Change a mode's party size on this server only")
        .addStringOption(gameOption('The game'))
        .addIntegerOption(sizeOption(true))
        .addStringOption((option) =>
          option
            .setName('mode')
            .setDescription('Needed when the game has several modes')
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription("Go back to the catalog's sizes for a game")
        .addStringOption(gameOption('The game'))
        .addStringOption((option) =>
          option
            .setName('mode')
            .setDescription('Only this mode. Leave empty for all.')
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('overrides').setDescription('List sizes changed on this server'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a game only this server can see, such as a private server')
        .addStringOption((option) =>
          option.setName('name').setDescription('The game name').setRequired(true).setMaxLength(90),
        )
        .addIntegerOption(sizeOption(true))
        .addStringOption((option) =>
          option
            .setName('mode')
            .setDescription('First mode name. Default: Standard')
            .setMaxLength(50),
        )
        .addBooleanOption((option) =>
          option
            .setName('ingame-voice')
            .setDescription('Do players talk inside the game rather than on Discord?'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('add-mode')
        .setDescription("Add a mode to one of this server's own games")
        .addStringOption(gameOption("One of this server's games"))
        .addStringOption((option) =>
          option.setName('mode').setDescription('The mode name').setRequired(true).setMaxLength(50),
        )
        .addIntegerOption(sizeOption(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription("Delete one of this server's own games")
        .addStringOption(gameOption("One of this server's games")),
    );
}

export async function handleGame(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ctx: AppContext,
): Promise<void> {
  const { options } = interaction;
  const sub = options.getSubcommand();
  const reply = (content: string) =>
    interaction.editReply({ content, allowedMentions: { parse: [] } });

  if (sub === 'overrides') {
    const rows = await listOverrides(ctx.db, guild.id);
    await reply(
      rows.length === 0
        ? 'No sizes are changed on this server. Use `/admin game set-size` to change one.'
        : fitLines(rows.map((r) => `${r.gameName}, ${r.modeName}: ${r.partySize} players`)),
    );
    return;
  }

  if (sub === 'add') {
    const created = await addServerGame(ctx.db, guild.id, {
      name: options.getString('name', true),
      size: options.getInteger('size', true),
      modeName: options.getString('mode') ?? undefined,
      ingameVoice: options.getBoolean('ingame-voice') ?? undefined,
    });
    const view = await getGameView(ctx.db, created.id, guild.id);
    const mode = view?.modes[0];
    await reply(
      `Added **${created.name}** for this server${mode ? `: ${mode.name}, ${describeSize(mode.resolved, mode)}` : ''}. ` +
        'Members find it with `/game search`.',
    );
    return;
  }

  const view = await resolveGameRef(ctx.db, options.getString('game', true), guild.id);
  const name = view.game.name;

  if (sub === 'set-size') {
    const mode = pickMode(view, options.getString('mode'));
    const before = describeSize(mode.resolved, mode);
    await setOverride(
      ctx.db,
      guild.id,
      mode,
      options.getInteger('size', true),
      interaction.user.id,
    );
    await reply(
      `**${name}**, ${mode.name}: now ${options.getInteger('size', true)} players on this server (was ${before}).`,
    );
  } else if (sub === 'reset') {
    const modeValue = options.getString('mode');
    const mode = modeValue ? pickMode(view, modeValue) : undefined;
    const removed = await resetOverrides(ctx.db, guild.id, view, mode);
    await reply(
      removed === 0
        ? `**${name}** had no changed sizes on this server.`
        : `**${name}** is back to the catalog's sizes (${removed} change${removed === 1 ? '' : 's'} removed).`,
    );
  } else if (sub === 'add-mode') {
    const modeName = options.getString('mode', true);
    await addServerGameMode(ctx.db, guild.id, view, modeName, options.getInteger('size', true));
    await reply(`Added the mode **${modeName}** to **${name}**.`);
  } else if (sub === 'remove') {
    await removeServerGame(ctx.db, guild.id, view);
    await reply(`Removed **${name}** and its modes from this server.`);
  } else {
    throw new Error(`Unknown admin game subcommand: ${sub}`);
  }
}

export async function autocompleteGame(
  interaction: AutocompleteInteraction,
  ctx: AppContext,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  const sub = interaction.options.getSubcommand(false) ?? '';
  const choices =
    focused.name === 'game'
      ? await gameChoices(ctx.db, focused.value, interaction.guildId, OWN_GAME_ONLY.has(sub))
      : focused.name === 'mode' && sub !== 'add' && sub !== 'add-mode'
        ? await modeChoices(
            ctx.db,
            interaction.options.getString('game'),
            focused.value,
            interaction.guildId,
          )
        : [];
  await interaction.respond(choices);
}
