import { Events } from 'discord.js';
import { markGuildJoined, markGuildLeft, syncGuilds } from '../domain/guild-settings/service.js';
import { commands, components, userMenus } from './commands/index.js';
import { registerLobbyEvents } from './lobbies/events.js';
import { MemberLoader } from './players/members.js';
import { createPresenceHandler } from './players/presence-events.js';
import { createRouter } from './router.js';
import type { AppContext } from './types.js';

const UNMATCHED_FLUSH_MS = 60_000;

export function registerEvents(ctx: AppContext): { stop(): Promise<void> } {
  const { client, db, logger, players } = ctx;
  const route = createRouter(commands, components, ctx, userMenus);
  const members = new MemberLoader(client, players, logger);
  const onPresence = createPresenceHandler(ctx);
  const lobbies = registerLobbyEvents(ctx);

  client.once(Events.ClientReady, (ready) => {
    logger.info({ user: ready.user.tag, guilds: ready.guilds.cache.size }, 'Discord connected');
    syncGuilds(db, [...ready.guilds.cache.keys()]).catch((err: unknown) =>
      logger.error({ err }, 'Could not sync servers'),
    );
    players
      .loadAutoAdd()
      .catch((err: unknown) => logger.error({ err }, 'Could not load player settings'));
    members.enqueue(ready.guilds.cache.keys());
  });

  client.on(Events.GuildCreate, (guild) => {
    logger.info({ guildId: guild.id }, 'Joined server');
    markGuildJoined(db, guild.id).catch((err: unknown) =>
      logger.error({ err, guildId: guild.id }, 'Could not record joined server'),
    );
    members.enqueue([guild.id]);
  });

  client.on(Events.PresenceUpdate, (_old, presence) => {
    onPresence(presence).catch((err: unknown) =>
      logger.error({ err }, 'Could not handle a presence update'),
    );
  });

  // Names the catalog didn't know, written in batches with no user IDs.
  const flush = () =>
    players
      .flushUnmatched()
      .catch((err: unknown) => logger.error({ err }, 'Could not save unmatched game names'));
  const timer = setInterval(() => void flush(), UNMATCHED_FLUSH_MS);
  timer.unref();

  client.on(Events.GuildDelete, (guild) => {
    members.forget(guild.id);
    logger.info({ guildId: guild.id }, 'Left server');
    markGuildLeft(db, guild.id).catch((err: unknown) =>
      logger.error({ err, guildId: guild.id }, 'Could not record left server'),
    );
  });

  client.on(Events.InteractionCreate, (interaction) => {
    route(interaction).catch((err: unknown) =>
      logger.error({ err, interactionId: interaction.id }, 'Interaction routing failed'),
    );
  });

  client.on(Events.Error, (err) => logger.error({ err }, 'Discord client error'));
  client.on(Events.Warn, (message) => logger.warn(message));
  client.on(Events.ShardDisconnect, (event, shardId) =>
    logger.warn({ code: event.code, shardId }, 'Gateway disconnected'),
  );
  client.on(Events.ShardResume, (shardId) => logger.info({ shardId }, 'Gateway resumed'));

  return {
    async stop() {
      clearInterval(timer);
      await lobbies.stop();
      await flush();
    },
  };
}
