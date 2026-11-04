import { Events } from 'discord.js';
import { markGuildJoined, markGuildLeft, syncGuilds } from '../domain/guild-settings/service.js';
import { commands, components } from './commands/index.js';
import { createRouter } from './router.js';
import type { AppContext } from './types.js';

export function registerEvents(ctx: AppContext): void {
  const { client, db, logger } = ctx;
  const route = createRouter(commands, components, ctx);

  client.once(Events.ClientReady, (ready) => {
    logger.info({ user: ready.user.tag, guilds: ready.guilds.cache.size }, 'Discord connected');
    syncGuilds(db, [...ready.guilds.cache.keys()]).catch((err: unknown) =>
      logger.error({ err }, 'Could not sync servers'),
    );
  });

  client.on(Events.GuildCreate, (guild) => {
    logger.info({ guildId: guild.id }, 'Joined server');
    markGuildJoined(db, guild.id).catch((err: unknown) =>
      logger.error({ err, guildId: guild.id }, 'Could not record joined server'),
    );
  });

  client.on(Events.GuildDelete, (guild) => {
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
}
