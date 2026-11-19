// Registers slash commands: npm run commands:deploy [-- --target dev|prod]
// A manual step, not part of startup, because Discord limits how often commands can be created.
import { parseArgs } from 'node:util';
import { Routes } from 'discord.js';
import { discordEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createRestClient } from '../discord/client.js';
import { deployables } from '../discord/commands/index.js';
import { planDeployment, type DeployTarget } from '../discord/deploy.js';
import { UserFacingError } from '../errors.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const env = parseEnv(discordEnvSchema);
  const { values } = parseArgs({ options: { target: { type: 'string', default: 'dev' } } });
  if (values.target !== 'dev' && values.target !== 'prod') {
    throw new UserFacingError('--target must be dev or prod');
  }
  const target: DeployTarget = values.target;
  const plan = planDeployment(deployables, target);
  if (target === 'dev' && !env.DEV_GUILD_ID) {
    throw new UserFacingError('DEV_GUILD_ID is required for --target dev. Set it in .env.');
  }

  const rest = createRestClient(env.DISCORD_TOKEN);
  const names = (list: typeof plan.global) => list.map((c) => `/${c.name}`).join(', ') || '(none)';

  // Bulk overwrite: updating an existing command doesn't count against the daily creation limit.
  await rest.put(Routes.applicationCommands(env.DISCORD_APP_ID), { body: plan.global });
  console.log(`Global: ${names(plan.global)}`);
  if (env.DEV_GUILD_ID && target === 'dev') {
    await rest.put(Routes.applicationGuildCommands(env.DISCORD_APP_ID, env.DEV_GUILD_ID), {
      body: plan.guild,
    });
    console.log(`Test server ${env.DEV_GUILD_ID}: ${names(plan.guild)}`);
  }
});
