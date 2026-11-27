import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type Guild,
} from 'discord.js';
import { gameRef, resolveGameId } from '../../domain/catalog/games.js';
import { truncate } from '../../domain/catalog/normalize.js';
import { MAX_PARTY_SIZE, MIN_PARTY_SIZE } from '../../domain/catalog/party-size.js';
import { NOTE_MAX } from '../../domain/lobbies/rules.js';
import {
  cancelLobby,
  getLobbyView,
  hostedOpenLobby,
  joinLobby,
  leaveLobby,
  listOpenLobbies,
  startNow,
  type LobbyView,
} from '../../domain/lobbies/service.js';
import { listGames, searchListedGames } from '../../domain/players/game-list.js';
import { UserFacingError } from '../../errors.js';
import { addJob } from '../../queue/queues.js';
import { gameChoices, modeChoices } from '../catalog/autocomplete.js';
import { buildLobbyPost, editLobbyPost } from '../lobbies/post.js';
import { describePosted, modePicker, startLobby, type StartRequest } from '../lobbies/start.js';
import { panelUpdate } from '../players/views.js';
import { buildCustomId } from '../router.js';
import type { AppContext, Command, ComponentHandler, ComponentInteraction } from '../types.js';

const PENDING_TTL_SECONDS = 600;
const pendingKey = (userId: string, gameId: number) => `lobby:pending:${userId}:${gameId}`;

function requireGuild(guild: Guild | null): Guild {
  if (!guild) throw new UserFacingError('Lobbies are started inside a server.');
  return guild;
}

/** Starts a lobby and turns the outcome into a private reply, asking for a mode if needed. */
async function runStart(
  ctx: AppContext,
  interaction: ComponentInteraction | import('discord.js').ChatInputCommandInteraction,
  request: StartRequest,
): Promise<void> {
  const guild = requireGuild(interaction.guild);
  const outcome = await startLobby(ctx, guild, interaction.channel, request);
  if (outcome.kind === 'needs-mode') {
    // The size and note wait here while the host picks a mode.
    await ctx.redis.set(
      pendingKey(request.userId, request.gameId),
      JSON.stringify({ size: request.size ?? null, note: request.note ?? null }),
      'EX',
      PENDING_TTL_SECONDS,
    );
    await interaction.editReply({
      content: `${outcome.view.game.name} has several modes. Which one?`,
      components: [modePicker(outcome.view)],
    });
    return;
  }
  await interaction.editReply({ content: describePosted(outcome), components: [] });
}

export const lobbyCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('lobby')
    .setDescription('Start a lobby and get a private voice channel when it fills')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('start')
        .setDescription('Start a lobby for one of your games')
        .addStringOption((option) =>
          option
            .setName('game')
            .setDescription('Your games come first')
            .setRequired(true)
            .setAutocomplete(true)
            .setMaxLength(100),
        )
        .addStringOption((option) =>
          option
            .setName('mode')
            .setDescription('Needed when the game has several modes')
            .setAutocomplete(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('size')
            .setDescription('Fewer places than the full party, if you like')
            .setMinValue(MIN_PARTY_SIZE)
            .setMaxValue(MAX_PARTY_SIZE),
        )
        .addStringOption((option) =>
          option
            .setName('note')
            .setDescription('Shown on the lobby, such as "chill games, mic please"')
            .setMaxLength(NOTE_MAX),
        ),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Open lobbies on this server'))
    .addSubcommand((sub) => sub.setName('cancel').setDescription('Cancel the lobby you host'))
    .toJSON(),
  deploy: 'guild',
  defer: 'ephemeral',
  async execute(interaction, ctx) {
    const guild = requireGuild(interaction.guild);
    const sub = interaction.options.getSubcommand();
    if (sub === 'start') {
      const gameId = await resolveGameId(
        ctx.db,
        interaction.options.getString('game', true),
        guild.id,
      );
      const modeValue = interaction.options.getString('mode');
      const modeId = modeValue ? Number(/^mode:(\d{1,9})$/.exec(modeValue)?.[1]) : undefined;
      if (modeValue && !Number.isInteger(modeId)) {
        throw new UserFacingError('Pick the mode from the list as you type.');
      }
      await runStart(ctx, interaction, {
        userId: interaction.user.id,
        gameId,
        modeId,
        size: interaction.options.getInteger('size') ?? undefined,
        note: interaction.options.getString('note') ?? undefined,
      });
      return;
    }
    if (sub === 'list') {
      const rows = await listOpenLobbies(ctx.db, guild.id);
      await interaction.editReply({
        content:
          rows.length === 0
            ? 'No open lobbies right now. Start one with /lobby start.'
            : rows
                .map((r) => {
                  const link = r.postMessageId
                    ? `https://discord.com/channels/${guild.id}/${r.postChannelId}/${r.postMessageId}`
                    : `<#${r.postChannelId}>`;
                  return `**${truncate(r.gameName, 60)}** · ${r.members} of ${r.size} · host <@${r.hostId}> · closes <t:${Math.floor(r.expiresAt.getTime() / 1000)}:R> · ${link}`;
                })
                .join('\n'),
        allowedMentions: { parse: [] },
      });
      return;
    }
    const lobbyId = await hostedOpenLobby(ctx.db, guild.id, interaction.user.id);
    if (lobbyId === undefined) throw new UserFacingError("You aren't hosting an open lobby here.");
    const view = await cancelLobby(ctx.db, lobbyId, {
      actorId: interaction.user.id,
      isAdmin: false,
    });
    await editLobbyPost(ctx.client.rest, view, ctx.logger);
    await interaction.editReply('Your lobby is cancelled.');
  },
  async autocomplete(interaction, ctx) {
    const focused = interaction.options.getFocused(true);
    const guildId = interaction.guildId;
    if (!guildId) return interaction.respond([]);
    if (focused.name === 'mode') {
      return interaction.respond(
        await modeChoices(ctx.db, interaction.options.getString('game'), focused.value, guildId),
      );
    }
    if (focused.name !== 'game') return interaction.respond([]);
    // Your own games first, then the rest of the catalog.
    const own = await searchListedGames(ctx.db, interaction.user.id, focused.value, 25);
    const ownIds = new Set(own.map((g) => g.id));
    const choices = own.map((g) => ({
      name: truncate(`${g.name}${g.releaseYear ? ` (${g.releaseYear})` : ''}`, 100),
      value: gameRef(g.id),
    }));
    if (choices.length < 25) {
      for (const choice of await gameChoices(ctx.db, focused.value, guildId)) {
        if (choices.length >= 25) break;
        if (ownIds.has(Number(choice.value.slice(5)))) continue;
        choices.push({
          name: truncate(`${choice.name} · not on your list`, 100),
          value: choice.value,
        });
      }
    }
    await interaction.respond(choices);
  },
};

// ---------------------------------------------------------------------------------------------
// The lobby post's buttons

const lobbyIdOf = (id: string | undefined): number => {
  const lobbyId = Number(id);
  if (!Number.isInteger(lobbyId) || lobbyId <= 0) {
    throw new UserFacingError('This lobby is no longer available.');
  }
  return lobbyId;
};

async function redraw(interaction: ComponentInteraction, view: LobbyView): Promise<void> {
  if (!interaction.isMessageComponent()) return;
  await interaction.update(panelUpdate(buildLobbyPost(view)));
}

/** Channels are owed once a lobby fills or starts; the job is keyed so it runs once. */
async function requestChannels(ctx: AppContext, lobbyId: number): Promise<void> {
  await addJob(ctx.queue, 'lobby.open-channels', { lobbyId }, { jobId: `lobby-open-${lobbyId}` });
}

const joinButton: ComponentHandler = {
  feature: 'lobby',
  action: 'join',
  async execute(interaction, id, ctx) {
    const lobbyId = lobbyIdOf(id);
    const { view, filled } = await joinLobby(ctx.db, lobbyId, interaction.user.id);
    if (filled) await requestChannels(ctx, lobbyId);
    await redraw(interaction, view);
  },
};

const leaveButton: ComponentHandler = {
  feature: 'lobby',
  action: 'leave',
  async execute(interaction, id, ctx) {
    const { view } = await leaveLobby(ctx.db, lobbyIdOf(id), interaction.user.id);
    await redraw(interaction, view);
  },
};

const startButton: ComponentHandler = {
  feature: 'lobby',
  action: 'start',
  async execute(interaction, id, ctx) {
    const lobbyId = lobbyIdOf(id);
    const view = await startNow(ctx.db, lobbyId, { actorId: interaction.user.id, isAdmin: false });
    await requestChannels(ctx, lobbyId);
    await redraw(interaction, view);
  },
};

const cancelButton: ComponentHandler = {
  feature: 'lobby',
  action: 'cancel',
  async execute(interaction, id, ctx) {
    const view = await cancelLobby(ctx.db, lobbyIdOf(id), {
      actorId: interaction.user.id,
      isAdmin: interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false,
    });
    await redraw(interaction, view);
  },
};

/** "Make a voice channel too", in a text-channel lobby's first message. Members only. */
const voiceButton: ComponentHandler = {
  feature: 'lobby',
  action: 'voice',
  async execute(interaction, id, ctx) {
    const lobbyId = lobbyIdOf(id);
    const view = await getLobbyView(ctx.db, lobbyId);
    if (!view) throw new UserFacingError('This lobby is no longer available.');
    if (!view.members.some((m) => m.userId === interaction.user.id)) {
      throw new UserFacingError('Only lobby members can do that.');
    }
    const voice = view.channels.find((c) => c.kind === 'voice');
    if (voice) {
      await interaction.reply({
        content: `There's already a voice channel: <#${voice.channelId}>`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await addJob(ctx.queue, 'lobby.add-voice', { lobbyId }, { jobId: `lobby-voice-${lobbyId}` });
    await interaction.reply({
      content: 'Making a voice channel for the lobby. Its link appears here in a moment.',
      flags: MessageFlags.Ephemeral,
    });
  },
};

/** The mode dropdown shown privately when a game has several modes. */
const modeSelect: ComponentHandler = {
  feature: 'lobby',
  action: 'mode',
  async execute(interaction, id, ctx) {
    if (!interaction.isStringSelectMenu()) {
      throw new UserFacingError('This control is no longer available.');
    }
    const gameId = Number(id);
    const modeId = Number(interaction.values[0]);
    if (!Number.isInteger(gameId) || !Number.isInteger(modeId)) {
      throw new UserFacingError('This control is no longer available.');
    }
    await interaction.deferUpdate();
    const key = pendingKey(interaction.user.id, gameId);
    const pending = JSON.parse((await ctx.redis.get(key)) ?? '{}') as {
      size?: number | null;
      note?: string | null;
    };
    await ctx.redis.del(key);
    await runStart(ctx, interaction, {
      userId: interaction.user.id,
      gameId,
      modeId,
      size: pending.size ?? undefined,
      note: pending.note ?? undefined,
    });
  },
};

/** "Start a lobby" on the game list panel and the setup panel: pick one of your games. */
const startFromList: ComponentHandler = {
  feature: 'games',
  action: 'lobby',
  async execute(interaction, _id, ctx) {
    if (!interaction.isStringSelectMenu()) {
      throw new UserFacingError('This control is no longer available.');
    }
    const gameId = Number(interaction.values[0]);
    if (!Number.isInteger(gameId)) throw new UserFacingError('That game is no longer available.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await runStart(ctx, interaction, { userId: interaction.user.id, gameId });
  },
};

/** Builds the private game picker the setup panel's Start a lobby button opens. */
export function lobbyGamePicker(games: ReadonlyArray<{ id: number; name: string }>) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(buildCustomId('games', 'lobby'))
      .setPlaceholder('Start a lobby for…')
      .addOptions(
        games.slice(0, 25).map((g) => ({ label: truncate(g.name, 100), value: String(g.id) })),
      ),
  );
}

const setupPanelStart: ComponentHandler = {
  feature: 'panel',
  action: 'lobby',
  async execute(interaction, _id, ctx) {
    requireGuild(interaction.guild);
    const page = await listGames(ctx.db, interaction.user.id, 0);
    if (page.games.length === 0) {
      throw new UserFacingError(
        'Your game list is empty. Press My games to add the games you play, or use /lobby start for any game.',
      );
    }
    const more =
      page.total > page.games.length
        ? `\nShowing your first ${page.games.length} of ${page.total} games. For the others, use /lobby start.`
        : '';
    await interaction.reply({
      content: `Pick a game to start a lobby.${more}`,
      components: [lobbyGamePicker(page.games)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const lobbyComponents: readonly ComponentHandler[] = [
  joinButton,
  leaveButton,
  startButton,
  cancelButton,
  voiceButton,
  modeSelect,
  startFromList,
  setupPanelStart,
];
