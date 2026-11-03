import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { checkDatabase, checkRedis, formatService } from '../services.js';
import type { Command } from '../types.js';

export const pingCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check that the bot and its services are working')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .toJSON(),
  deploy: 'global',
  defer: 'ephemeral',
  async execute(interaction, ctx) {
    const [database, redis] = await Promise.all([checkDatabase(ctx.db), checkRedis(ctx.redis)]);
    await interaction.editReply(
      [
        'Pong!',
        `Gateway: ${ctx.client.ws.ping} ms`,
        formatService('Database', database),
        formatService('Redis', redis),
      ].join('\n'),
    );
  },
};
