// Prints the link that adds the bot to a server: npm run invite-url
import { z } from 'zod';
import { discordEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { buildInviteUrl } from '../discord/permissions.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const { DISCORD_APP_ID } = parseEnv(
    z.object({ DISCORD_APP_ID: discordEnvSchema.shape.DISCORD_APP_ID }),
  );
  console.log(buildInviteUrl(DISCORD_APP_ID));
});
