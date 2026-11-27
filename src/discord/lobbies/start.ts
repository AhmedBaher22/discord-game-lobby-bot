import {
  ActionRowBuilder,
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  type Guild,
  type GuildTextBasedChannel,
  type TextBasedChannel,
} from 'discord.js';
import { getGameView, type GameView, type ModeView } from '../../domain/catalog/games.js';
import { truncate } from '../../domain/catalog/normalize.js';
import { describeSize } from '../../domain/catalog/party-size.js';
import { getGuildSettings, listCategories } from '../../domain/guild-settings/service.js';
import { NOTE_MAX } from '../../domain/lobbies/rules.js';
import {
  discardLobby,
  getLobbyView,
  openLobby,
  setPostMessage,
} from '../../domain/lobbies/service.js';
import { addGames } from '../../domain/players/game-list.js';
import { UserFacingError } from '../../errors.js';
import { addJob } from '../../queue/queues.js';
import { buildCustomId } from '../router.js';
import type { AppContext } from '../types.js';
import { buildLobbyPost } from './post.js';

/** What the host asked for. Size and note only come from `/lobby start`. */
export interface StartRequest {
  userId: string;
  gameId: number;
  modeId?: number | undefined;
  size?: number | undefined;
  note?: string | undefined;
}

export type StartOutcome =
  | { kind: 'posted'; url: string; channelId: string; addedToList: boolean }
  | { kind: 'needs-mode'; view: GameView };

const POST_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
];

function canPost(guild: Guild, channel: TextBasedChannel | null | undefined) {
  if (!channel || channel.isDMBased() || channel.isThread()) return false;
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return false;
  }
  const me = guild.members.me;
  return me !== null && channel.permissionsFor(me).has(POST_PERMISSIONS);
}

/**
 * Lobby posts go to the server's lobby channel. Without one, they go where the lobby was started,
 * if the bot can post there.
 */
export function resolvePostChannel(
  guild: Guild,
  lobbyChannelId: string | null,
  here: TextBasedChannel | null,
): GuildTextBasedChannel {
  if (lobbyChannelId) {
    const configured = guild.channels.cache.get(lobbyChannelId);
    if (configured?.isTextBased() && canPost(guild, configured)) {
      return configured as GuildTextBasedChannel;
    }
    throw new UserFacingError(
      `The bot can't post in the lobby channel <#${lobbyChannelId}>. An admin can fix its permissions (View Channel, Send Messages, Embed Links) or change it with /admin config lobby-channel.`,
    );
  }
  if (canPost(guild, here)) return here as GuildTextBasedChannel;
  throw new UserFacingError(
    "The bot can't post a lobby in this channel. Try another channel, or ask an admin to set one with /admin config lobby-channel.",
  );
}

function pickMode(view: GameView, modeId: number | undefined): ModeView | undefined {
  if (modeId !== undefined) {
    const mode = view.modes.find((m) => m.id === modeId);
    if (!mode) throw new UserFacingError(`${view.game.name} has no such mode any more.`);
    return mode;
  }
  return view.modes.length === 1 ? view.modes[0] : undefined;
}

/**
 * Starts a lobby: checks the server is set up, works out the size from the party-size rule,
 * opens the lobby, posts it and arms its expiry. Asks for a mode first when the game has several.
 */
export async function startLobby(
  ctx: AppContext,
  guild: Guild,
  here: TextBasedChannel | null,
  request: StartRequest,
): Promise<StartOutcome> {
  const view = await getGameView(ctx.db, request.gameId, guild.id);
  if (!view) throw new UserFacingError('That game is no longer available here.');
  if (view.modes.length === 0) throw new UserFacingError(`${view.game.name} has no modes yet.`);
  const mode = pickMode(view, request.modeId);
  if (!mode) return { kind: 'needs-mode', view };

  const fullSize = mode.resolved.size;
  if (fullSize === undefined) throw new UserFacingError(`${view.game.name} has no party size.`);
  const size = request.size ?? fullSize;
  if (size < 2 || size > fullSize) {
    throw new UserFacingError(
      `A ${view.game.name} ${mode.name} lobby holds 2 to ${fullSize} players on this server.`,
    );
  }
  if (request.note && request.note.length > NOTE_MAX) {
    throw new UserFacingError(`Keep the note to ${NOTE_MAX} characters.`);
  }

  const settings = await getGuildSettings(ctx.db, guild.id);
  const categories = (await listCategories(ctx.db, guild.id)).filter((c) => c.kind === 'lobby');
  if (categories.length === 0) {
    throw new UserFacingError(
      'This server has no lobby category yet, so the bot has nowhere to make voice channels. An admin can add one with /admin category add kind:lobby.',
    );
  }
  const postChannel = resolvePostChannel(guild, settings.lobbyChannelId, here);

  // Starting a lobby for a game says you play it, so it joins your list if it wasn't there.
  const added = await addGames(ctx.db, request.userId, [view.game.id], [guild.id]);

  const opened = await openLobby(ctx.db, {
    guildId: guild.id,
    hostId: request.userId,
    gameId: view.game.id,
    modeId: view.modes.length > 1 ? mode.id : null,
    size,
    note: request.note ?? null,
    postChannelId: postChannel.id,
    expiryMinutes: settings.lobbyExpiryMin,
  });

  let message;
  try {
    const lobbyView = await getLobbyView(ctx.db, opened.id);
    if (!lobbyView) throw new Error('Lobby vanished after opening');
    const post = buildLobbyPost(lobbyView);
    message = await postChannel.send({
      components: post.components,
      flags: post.flags,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    await discardLobby(ctx.db, opened.id);
    if (error instanceof DiscordAPIError) {
      throw new UserFacingError(
        `The bot couldn't post the lobby in <#${postChannel.id}> (${error.message}).`,
      );
    }
    throw error;
  }
  await setPostMessage(ctx.db, opened.id, message.id);
  await addJob(
    ctx.queue,
    'lobby.expire',
    { lobbyId: opened.id },
    {
      delayMs: Math.max(1_000, opened.expiresAt.getTime() - Date.now() + 1_000),
      jobId: `lobby-expire-${opened.id}`,
    },
  );
  ctx.logger.info({ lobbyId: opened.id, guildId: guild.id, size }, 'Lobby opened');
  return {
    kind: 'posted',
    url: message.url,
    channelId: postChannel.id,
    addedToList: added.added.length > 0,
  };
}

/** The private dropdown shown when a game has several modes and none was chosen. */
export function modePicker(view: GameView) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(buildCustomId('lobby', 'mode', String(view.game.id)))
      .setPlaceholder(`Which ${truncate(view.game.name, 60)} mode?`)
      .addOptions(
        view.modes.slice(0, 25).map((mode) => ({
          label: truncate(mode.name, 100),
          description: truncate(describeSize(mode.resolved, mode), 100),
          value: String(mode.id),
        })),
      ),
  );
}

export function describePosted(outcome: Extract<StartOutcome, { kind: 'posted' }>): string {
  const lines = [`Your lobby is up in <#${outcome.channelId}>: ${outcome.url}`];
  if (outcome.addedToList) lines.push('The game was added to your list too.');
  lines.push('When it fills, everyone gets a private channel link by DM.');
  return lines.join('\n');
}
