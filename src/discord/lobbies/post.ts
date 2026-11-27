import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
  Routes,
  SeparatorBuilder,
  TextDisplayBuilder,
  type REST,
} from 'discord.js';
import { truncate } from '../../domain/catalog/normalize.js';
import type { LobbyView } from '../../domain/lobbies/service.js';
import type { Logger } from '../../logger.js';
import type { Panel } from '../players/panels.js';
import { buildCustomId } from '../router.js';

const COLORS = {
  open: 0x5865f2,
  playing: 0x23a55a,
  closed: 0x80848e,
  failed: 0xda373c,
} as const;

const unix = (date: Date) => Math.floor(date.getTime() / 1_000);
const text = (content: string) => new TextDisplayBuilder().setContent(content);

function statusLine(view: LobbyView): string {
  const { lobby } = view;
  const channels = view.channels.map((c) => `<#${c.channelId}>`).join(' ');
  switch (lobby.status) {
    case 'open':
      return `**Open** · closes <t:${unix(lobby.expiresAt)}:R> if it doesn't fill`;
    case 'filled':
      return channels
        ? `**Full.** Your channel: ${channels}`
        : lobby.deliveredAt
          ? '**Full.** The lobby has played; its channel has closed.'
          : '**Full.** Setting up your channel, links are on their way.';
    case 'started':
      return channels
        ? `**Started** with ${view.members.length} players. Your channel: ${channels}`
        : lobby.deliveredAt
          ? `**Started** with ${view.members.length} players. The lobby has played; its channel has closed.`
          : `**Started** with ${view.members.length} players. Setting up your channel.`;
    case 'expired':
      return '**Expired:** nobody filled it in time.';
    case 'cancelled':
      return '**Cancelled.**';
    case 'failed':
      return `**Couldn't create a channel:** ${lobby.failureReason ?? 'unknown reason'}`;
  }
}

/**
 * The public lobby post: game, mode, host, members and places left, with Join, Leave, Start now
 * and Cancel while it's open. Built the same way by the bot (after a click) and by the worker
 * (after channels are made, or on expiry), so both always show the same thing.
 */
export function buildLobbyPost(view: LobbyView): Panel {
  const { lobby } = view;
  const color =
    lobby.status === 'open'
      ? COLORS.open
      : lobby.status === 'filled' || lobby.status === 'started'
        ? COLORS.playing
        : lobby.status === 'failed'
          ? COLORS.failed
          : COLORS.closed;
  const container = new ContainerBuilder().setAccentColor(color);

  const title = view.modeName ? `${view.gameName} · ${view.modeName}` : view.gameName;
  const left = lobby.size - view.members.length;
  const count =
    lobby.status === 'open'
      ? `**${view.members.length} of ${lobby.size}** players · ${left} ${left === 1 ? 'place' : 'places'} left`
      : `**${view.members.length} of ${lobby.size}** players`;
  const lines = [`## ${truncate(title, 200)}`, `${count} · hosted by <@${lobby.hostId}>`];
  if (lobby.note) lines.push(`> ${truncate(lobby.note.replace(/\s+/g, ' '), 100)}`);
  container.addTextDisplayComponents(text(lines.join('\n')));

  container.addTextDisplayComponents(
    text(
      view.members
        .map((m, i) => `${i + 1}. <@${m.userId}>${m.userId === lobby.hostId ? ' · host' : ''}`)
        .join('\n'),
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(text(statusLine(view)));

  if (lobby.status === 'open') {
    const id = String(lobby.id);
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(buildCustomId('lobby', 'join', id))
          .setLabel('Join')
          .setStyle(ButtonStyle.Success)
          .setDisabled(left <= 0),
        new ButtonBuilder()
          .setCustomId(buildCustomId('lobby', 'leave', id))
          .setLabel('Leave')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(buildCustomId('lobby', 'start', id))
          .setLabel('Start now')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(buildCustomId('lobby', 'cancel', id))
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Danger),
      ),
    );
    container.addTextDisplayComponents(
      text('-# Start now and Cancel are for the host. The channel appears when the lobby fills.'),
    );
  }
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/** The post as a raw REST body, for edits made outside an interaction. */
export function lobbyPostBody(view: LobbyView) {
  const panel = buildLobbyPost(view);
  return {
    components: panel.components.map((c) => c.toJSON()),
    flags: panel.flags,
    allowed_mentions: { parse: [] },
  };
}

/** Redraws a lobby's post. A post someone deleted is not an error. */
export async function editLobbyPost(rest: REST, view: LobbyView, logger?: Logger): Promise<void> {
  const { postChannelId, postMessageId } = view.lobby;
  if (!postMessageId) return;
  try {
    await rest.patch(Routes.channelMessage(postChannelId, postMessageId), {
      body: lobbyPostBody(view),
    });
  } catch (error) {
    if (
      error instanceof DiscordAPIError &&
      (error.code === RESTJSONErrorCodes.UnknownMessage ||
        error.code === RESTJSONErrorCodes.UnknownChannel ||
        error.code === RESTJSONErrorCodes.MissingAccess)
    ) {
      logger?.info({ lobbyId: view.lobby.id, code: error.code }, 'Lobby post no longer editable');
      return;
    }
    throw error;
  }
}
