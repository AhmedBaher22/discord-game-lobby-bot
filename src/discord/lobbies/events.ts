import { ChannelType, Events, type Guild, type VoiceState } from 'discord.js';
import type { TempChannelKind } from '../../db/schema/index.js';
import {
  forgetTempChannel,
  getTempChannel,
  listTempChannels,
  setOccupants,
  touchTempChannel,
} from '../../domain/lobbies/channels.js';
import { LAST_LEAVE_GRACE_MS } from '../../domain/lobbies/rules.js';
import { getLobbyView, removeFromOpenLobbies } from '../../domain/lobbies/service.js';
import type { AppContext } from '../types.js';
import {
  GATEWAY_HEARTBEAT_KEY,
  GATEWAY_HEARTBEAT_TTL_MS,
  scheduleChannelCheck,
} from './channels.js';
import { editLobbyPost } from './post.js';

const HEARTBEAT_MS = 30_000;
/** How long "not a temporary channel" is remembered before asking the database again. */
const NEGATIVE_TTL_MS = 60_000;
/** A text channel's activity is written at most this often. */
const TOUCH_EVERY_MS = 60_000;

interface Known {
  kind: TempChannelKind | null;
  at: number;
}

/**
 * Keeps temporary channels' head counts and activity in Postgres, from the gateway the bot
 * process alone receives. The worker's deletion jobs read them and act only while the heartbeat
 * says this process is connected and counting.
 */
export function registerLobbyEvents(ctx: AppContext): { stop(): Promise<void> } {
  const { client, db, logger, queue, redis } = ctx;
  const known = new Map<string, Known>();
  const touched = new Map<string, number>();
  let heartbeat: NodeJS.Timeout | undefined;

  async function kindOf(channelId: string): Promise<TempChannelKind | null> {
    const cached = known.get(channelId);
    if (cached && (cached.kind !== null || Date.now() - cached.at < NEGATIVE_TTL_MS)) {
      return cached.kind;
    }
    const row = await getTempChannel(db, channelId);
    const kind = row?.kind ?? null;
    known.set(channelId, { kind, at: Date.now() });
    return kind;
  }

  const humansIn = (guild: Guild, channelId: string) => {
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildVoice) return 0;
    return channel.members.filter((m) => !m.user.bot).size;
  };

  async function recount(guild: Guild, channelId: string): Promise<void> {
    if ((await kindOf(channelId)) !== 'voice') return;
    const change = await setOccupants(db, channelId, humansIn(guild, channelId));
    if (change?.becameEmpty) {
      await scheduleChannelCheck(
        queue,
        channelId,
        LAST_LEAVE_GRACE_MS + 1_000,
        `left-${Date.now()}`,
      );
    }
  }

  /** After a restart: who is where now, what was deleted meanwhile, what is already overdue. */
  async function reconcile(guild: Guild): Promise<void> {
    const rows = await listTempChannels(db, guild.id);
    for (const row of rows) {
      known.set(row.channelId, { kind: row.kind, at: Date.now() });
      if (!guild.channels.cache.has(row.channelId)) {
        await forgetTempChannel(db, row.channelId);
        known.delete(row.channelId);
        continue;
      }
      if (row.kind === 'voice') {
        await setOccupants(db, row.channelId, humansIn(guild, row.channelId));
      }
      await scheduleChannelCheck(queue, row.channelId, 1_000, `boot-${Date.now()}`);
    }
    if (rows.length > 0)
      logger.info({ guildId: guild.id, channels: rows.length }, 'Temporary channels reconciled');
  }

  const beat = () =>
    redis
      .set(GATEWAY_HEARTBEAT_KEY, String(Date.now()), 'PX', GATEWAY_HEARTBEAT_TTL_MS)
      .catch((err: unknown) => logger.warn({ err }, 'Heartbeat failed'));

  client.once(Events.ClientReady, (ready) => {
    void (async () => {
      for (const guild of ready.guilds.cache.values()) {
        await reconcile(guild).catch((err: unknown) =>
          logger.error({ err, guildId: guild.id }, 'Could not reconcile temporary channels'),
        );
      }
      // Only now are the head counts trustworthy, so deletions may start.
      await beat();
      heartbeat = setInterval(() => void beat(), HEARTBEAT_MS);
      heartbeat.unref();
    })();
  });

  client.on(Events.GuildCreate, (guild) => {
    reconcile(guild).catch((err: unknown) =>
      logger.error({ err, guildId: guild.id }, 'Could not reconcile temporary channels'),
    );
  });

  client.on(Events.VoiceStateUpdate, (before: VoiceState, after: VoiceState) => {
    const ids = new Set([before.channelId, after.channelId].filter((id): id is string => !!id));
    if (before.channelId === after.channelId) return;
    for (const channelId of ids) {
      recount(after.guild, channelId).catch((err: unknown) =>
        logger.error({ err, channelId }, 'Could not count a temporary channel'),
      );
    }
  });

  client.on(Events.MessageCreate, (message) => {
    if (!message.guildId) return;
    const channelId = message.channelId;
    void kindOf(channelId)
      .then(async (kind) => {
        if (kind !== 'text') return;
        const last = touched.get(channelId) ?? 0;
        if (Date.now() - last < TOUCH_EVERY_MS) return;
        touched.set(channelId, Date.now());
        await touchTempChannel(db, channelId);
      })
      .catch((err: unknown) =>
        logger.error({ err, channelId }, 'Could not record channel activity'),
      );
  });

  client.on(Events.ChannelDelete, (channel) => {
    if (channel.isDMBased()) return;
    known.delete(channel.id);
    touched.delete(channel.id);
    forgetTempChannel(db, channel.id)
      .then(async (row) => {
        if (!row) return;
        logger.info({ channelId: channel.id }, 'Temporary channel removed');
        // Its lobby post no longer links a channel that's gone.
        const view = row.lobbyId ? await getLobbyView(db, row.lobbyId) : undefined;
        if (view) await editLobbyPost(client.rest, view, logger);
      })
      .catch((err: unknown) => logger.error({ err }, 'Could not forget a deleted channel'));
  });

  client.on(Events.GuildMemberRemove, (member) => {
    removeFromOpenLobbies(db, member.guild.id, member.id)
      .then(async (results) => {
        for (const { view } of results) await editLobbyPost(client.rest, view, logger);
      })
      .catch((err: unknown) => logger.error({ err }, 'Could not remove a departed member'));
  });

  return {
    async stop() {
      if (heartbeat) clearInterval(heartbeat);
      // Deletions pause as soon as this process stops counting.
      await redis.del(GATEWAY_HEARTBEAT_KEY).catch(() => undefined);
    },
  };
}
