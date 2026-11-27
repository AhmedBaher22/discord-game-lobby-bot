import {
  ButtonStyle,
  ChannelType,
  ComponentType,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  Routes,
  type APIChannel,
  type APIOverwrite,
  type REST,
} from 'discord.js';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db } from '../../db/client.js';
import type { TempChannelKind } from '../../db/schema/index.js';
import { getGuildSettings, listCategories } from '../../domain/guild-settings/service.js';
import { getTempChannel, isTempChannel, recordTempChannel } from '../../domain/lobbies/channels.js';
import { channelBaseName, nextChannelName, usableCategories } from '../../domain/lobbies/rules.js';
import {
  failLobby,
  getLobbyView,
  markDelivered,
  type LobbyView,
} from '../../domain/lobbies/service.js';
import type { Logger } from '../../logger.js';
import { addJob } from '../../queue/queues.js';
import { editLobbyPost } from './post.js';

export interface LobbyJobDeps {
  rest: REST;
  db: Db;
  queue: Queue;
  redis: Redis;
  /** The bot's user ID, which for a bot is its application ID. */
  botId: string;
  logger: Logger;
}

const bits = (...flags: bigint[]) => flags.reduce((a, b) => a | b, 0n).toString();

/**
 * Who may see and use a lobby channel: nobody but its members and the bot. The @everyone role's
 * ID is the server's ID. Only permissions the bot itself has are granted, as Discord requires.
 */
export function lobbyChannelOverwrites(
  kind: TempChannelKind,
  guildId: string,
  memberIds: readonly string[],
  botId: string,
): APIOverwrite[] {
  const { ViewChannel, Connect, SendMessages, ReadMessageHistory, ManageChannels } =
    PermissionFlagsBits;
  const memberAllow =
    kind === 'voice'
      ? bits(ViewChannel, Connect)
      : bits(ViewChannel, SendMessages, ReadMessageHistory);
  const botAllow =
    kind === 'voice'
      ? bits(ViewChannel, Connect, ManageChannels)
      : bits(ViewChannel, SendMessages, ReadMessageHistory, ManageChannels);
  return [
    {
      id: guildId,
      type: OverwriteType.Role,
      allow: '0',
      deny: kind === 'voice' ? bits(ViewChannel, Connect) : bits(ViewChannel),
    },
    ...[...new Set(memberIds)]
      .filter((id) => id !== botId)
      .map((id) => ({ id, type: OverwriteType.Member, allow: memberAllow, deny: '0' })),
    { id: botId, type: OverwriteType.Member, allow: botAllow, deny: '0' },
  ];
}

const discordType = (kind: TempChannelKind) =>
  kind === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText;

type GuildChannel = APIChannel & {
  name?: string | null;
  parent_id?: string | null;
  permission_overwrites?: APIOverwrite[];
};

/**
 * A channel this lobby already got before a crash: in a lobby category, of the right type and
 * name, its member overwrites exactly the lobby's members, and not yet recorded.
 */
async function findAdoptable(
  db: Db,
  channels: readonly GuildChannel[],
  categoryIds: ReadonlySet<string>,
  kind: TempChannelKind,
  gameName: string,
  memberIds: readonly string[],
  botId: string,
): Promise<GuildChannel | undefined> {
  const base = channelBaseName(gameName, kind).toLowerCase();
  const wanted = [...new Set(memberIds)].sort().join(',');
  for (const channel of channels) {
    if (channel.type !== discordType(kind) || !channel.parent_id) continue;
    if (!categoryIds.has(channel.parent_id)) continue;
    if (!channel.name?.toLowerCase().startsWith(base)) continue;
    const members = (channel.permission_overwrites ?? [])
      .filter((o) => o.type === OverwriteType.Member && o.id !== botId)
      .map((o) => o.id)
      .sort()
      .join(',');
    if (members !== wanted) continue;
    if (await isTempChannel(db, channel.id)) continue;
    return channel;
  }
  return undefined;
}

class LobbyFailure extends Error {}

const CREATE_REFUSED = new Set<number>([
  RESTJSONErrorCodes.MissingPermissions,
  RESTJSONErrorCodes.MissingAccess,
  RESTJSONErrorCodes.UnknownChannel,
]);

async function createChannel(
  deps: LobbyJobDeps,
  view: LobbyView,
  kind: TempChannelKind,
): Promise<{ id: string; name: string }> {
  const { rest, db, botId } = deps;
  const { lobby } = view;
  const categories = (await listCategories(db, lobby.guildId)).filter((c) => c.kind === 'lobby');
  if (categories.length === 0) {
    throw new LobbyFailure(
      'this server has no lobby category. An admin can add one with /admin category add kind:lobby.',
    );
  }
  const channels = (await rest.get(Routes.guildChannels(lobby.guildId))) as GuildChannel[];
  const memberIds = view.members.map((m) => m.userId);
  const categoryIds = new Set(categories.map((c) => c.categoryId));

  const adopted = await findAdoptable(
    db,
    channels,
    categoryIds,
    kind,
    view.gameName,
    memberIds,
    botId,
  );
  if (adopted) return { id: adopted.id, name: adopted.name ?? view.gameName };

  const usable = usableCategories(
    categories.map((c) => ({
      categoryId: c.categoryId,
      exists: channels.some(
        (ch) => ch.id === c.categoryId && ch.type === ChannelType.GuildCategory,
      ),
      childCount: channels.filter((ch) => ch.parent_id === c.categoryId).length,
    })),
  );
  if (usable.length === 0) {
    throw new LobbyFailure(
      'every lobby category is missing or full (Discord allows 50 channels in one). An admin can add another with /admin category add kind:lobby.',
    );
  }
  const name = nextChannelName(
    view.gameName,
    kind,
    channels.map((ch) => ch.name ?? ''),
  );
  const limit = lobby.status === 'started' ? view.members.length : lobby.size;
  for (const parentId of usable) {
    try {
      const created = (await rest.post(Routes.guildChannels(lobby.guildId), {
        body: {
          name,
          type: discordType(kind),
          parent_id: parentId,
          ...(kind === 'voice' ? { user_limit: Math.min(99, Math.max(2, limit)) } : {}),
          permission_overwrites: lobbyChannelOverwrites(kind, lobby.guildId, memberIds, botId),
        },
        reason: `Lobby ${lobby.id}`,
      })) as GuildChannel;
      return { id: created.id, name: created.name ?? name };
    } catch (error) {
      if (error instanceof DiscordAPIError) {
        if (error.code === RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached) {
          throw new LobbyFailure(
            "this server has reached Discord's limit of 500 channels. An admin needs to remove some.",
          );
        }
        if (CREATE_REFUSED.has(Number(error.code))) {
          deps.logger.warn({ lobbyId: lobby.id, parentId, code: error.code }, 'Category refused');
          continue;
        }
      }
      throw error;
    }
  }
  throw new LobbyFailure(
    'the bot lacks permissions in the lobby categories (View Channel, Manage Channels, Connect). An admin can run /admin check.',
  );
}

/** Gives a new channel its first deletion check. */
export async function scheduleChannelCheck(
  queue: Queue,
  channelId: string,
  delayMs: number,
  reason: string,
): Promise<void> {
  await addJob(
    queue,
    'channel.check',
    { channelId },
    { delayMs: Math.max(1_000, delayMs), jobId: `chan-check-${channelId}-${reason}` },
  );
}

const channelLink = (guildId: string, channelId: string) =>
  `https://discord.com/channels/${guildId}/${channelId}`;

/** DMs each member the link; anyone who can't get a DM is mentioned once in the lobby channel. */
async function deliverLinks(deps: LobbyJobDeps, view: LobbyView): Promise<number> {
  const { rest, logger } = deps;
  const { lobby } = view;
  const channel = view.channels[0];
  if (!channel) return 0;
  let serverName = 'the server';
  try {
    serverName = ((await rest.get(Routes.guild(lobby.guildId))) as { name: string }).name;
  } catch {
    // The name is only a nicety in the DM.
  }
  const link = channelLink(lobby.guildId, channel.channelId);
  const what = channel.kind === 'voice' ? 'voice channel' : 'text channel for gamertags';
  const content = [
    `Your **${view.gameName}** lobby on **${serverName}** is ready.`,
    `Your ${what}, **${channel.name}**: ${link}`,
    channel.kind === 'voice'
      ? 'Only lobby members can join. It closes after everyone leaves.'
      : 'Only lobby members can see it. It closes after a quiet spell.',
  ].join('\n');

  const failed: string[] = [];
  for (const { userId } of view.members) {
    try {
      const dm = (await rest.post(Routes.userChannels(), { body: { recipient_id: userId } })) as {
        id: string;
      };
      await rest.post(Routes.channelMessages(dm.id), {
        body: { content, allowed_mentions: { parse: [] } },
      });
    } catch (error) {
      if (error instanceof DiscordAPIError && error.status < 500 && error.status !== 429) {
        failed.push(userId);
        continue;
      }
      throw error;
    }
  }
  if (failed.length > 0) {
    try {
      await rest.post(Routes.channelMessages(lobby.postChannelId), {
        body: {
          content: `${failed.map((id) => `<@${id}>`).join(' ')} your ${view.gameName} lobby is ready: <#${channel.channelId}>`,
          allowed_mentions: { users: failed },
        },
      });
    } catch (error) {
      logger.warn({ err: error, lobbyId: lobby.id }, 'Could not post the fallback mention');
    }
  }
  return failed.length;
}

/**
 * The `lobby.open-channels` job: create (or adopt) the lobby's channel, then send the links. Safe
 * to run twice: a recorded channel is reused and delivered lobbies are left alone.
 */
export async function openLobbyChannels(deps: LobbyJobDeps, lobbyId: number): Promise<void> {
  const { db, rest, logger, queue } = deps;
  let view = await getLobbyView(db, lobbyId);
  if (!view || (view.lobby.status !== 'filled' && view.lobby.status !== 'started')) return;
  if (view.lobby.deliveredAt) return;

  if (view.channels.length === 0) {
    const kind: TempChannelKind = view.hasIngameVoice ? 'text' : 'voice';
    let created;
    try {
      created = await createChannel(deps, view, kind);
    } catch (error) {
      if (error instanceof LobbyFailure) {
        logger.warn({ lobbyId, reason: error.message }, 'Lobby channel could not be created');
        const failed = await failLobby(db, lobbyId, error.message);
        await editLobbyPost(rest, failed, logger);
        return;
      }
      throw error;
    }
    await recordTempChannel(db, {
      channelId: created.id,
      guildId: view.lobby.guildId,
      lobbyId,
      kind,
      name: created.name,
    });
    const settings = await getGuildSettings(db, view.lobby.guildId);
    await scheduleChannelCheck(
      queue,
      created.id,
      settings.emptyVcTtlMin * 60_000 + 1_000,
      'created',
    );
    if (kind === 'text') {
      await rest
        .post(Routes.channelMessages(created.id), {
          body: {
            content: `${view.members.map((m) => `<@${m.userId}>`).join(' ')}\nThis is your **${view.gameName}** lobby. People usually talk inside this game, so you get a text channel to share gamertags. It closes after ${settings.emptyVcTtlMin} quiet minutes.\nPrefer Discord voice? Any lobby member can press the button below.`,
            allowed_mentions: { parse: [] },
            components: [
              {
                type: ComponentType.ActionRow,
                components: [
                  {
                    type: ComponentType.Button,
                    style: ButtonStyle.Secondary,
                    label: 'Make a voice channel too',
                    custom_id: `lobby:voice:${lobbyId}`,
                  },
                ],
              },
            ],
          },
        })
        .catch((error: unknown) => logger.warn({ err: error, lobbyId }, 'Intro message failed'));
    }
    logger.info({ lobbyId, channelId: created.id, kind }, 'Lobby channel ready');
    view = (await getLobbyView(db, lobbyId)) ?? view;
  }

  const undelivered = await deliverLinks(deps, view);
  await markDelivered(db, lobbyId);
  logger.info({ lobbyId, members: view.members.length, undelivered }, 'Lobby links sent');
  await editLobbyPost(rest, view, logger);
}

/**
 * The `lobby.add-voice` job: a text-channel lobby asked for a voice channel as well. Made once,
 * for the same members, then announced in the text channel.
 */
export async function addLobbyVoice(deps: LobbyJobDeps, lobbyId: number): Promise<void> {
  const { db, rest, logger, queue } = deps;
  const view = await getLobbyView(db, lobbyId);
  if (!view || (view.lobby.status !== 'filled' && view.lobby.status !== 'started')) return;
  if (view.channels.some((c) => c.kind === 'voice')) return;
  const text = view.channels.find((c) => c.kind === 'text');
  let created;
  try {
    created = await createChannel(deps, view, 'voice');
  } catch (error) {
    if (error instanceof LobbyFailure) {
      if (text) {
        await rest
          .post(Routes.channelMessages(text.channelId), {
            body: { content: `Couldn't make a voice channel: ${error.message}` },
          })
          .catch(() => undefined);
      }
      return;
    }
    throw error;
  }
  await recordTempChannel(db, {
    channelId: created.id,
    guildId: view.lobby.guildId,
    lobbyId,
    kind: 'voice',
    name: created.name,
  });
  const settings = await getGuildSettings(db, view.lobby.guildId);
  await scheduleChannelCheck(queue, created.id, settings.emptyVcTtlMin * 60_000 + 1_000, 'created');
  if (text) {
    await rest.post(Routes.channelMessages(text.channelId), {
      body: {
        content: `Voice channel ready: <#${created.id}>. Only lobby members can join.`,
        allowed_mentions: { parse: [] },
      },
    });
  }
  logger.info({ lobbyId, channelId: created.id }, 'Voice channel added to a text lobby');
  const fresh = await getLobbyView(db, lobbyId);
  if (fresh) await editLobbyPost(rest, fresh, logger);
}

/** Whether the bot process is connected and counting voice states. Set by the bot every 30 s. */
export const GATEWAY_HEARTBEAT_KEY = 'gateway:heartbeat';
export const GATEWAY_HEARTBEAT_TTL_MS = 90_000;

export async function gatewayAlive(redis: Redis): Promise<boolean> {
  return (await redis.exists(GATEWAY_HEARTBEAT_KEY)) === 1;
}

export { getTempChannel };
