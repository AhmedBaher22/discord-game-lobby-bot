// Tests whether the bot can launch Watch Together in a voice channel, for M12:
//   npm run probe:watch-together -- --channel <voiceChannelId> [--app <activityAppId>]
// Prints an invite link. Open it to see whether the activity actually starts.
import { parseArgs } from 'node:util';
import { InviteTargetType, Routes } from 'discord.js';
import { discordEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createRestClient } from '../discord/client.js';
import { UserFacingError } from '../errors.js';
import { runCli } from './cli.js';

await runCli(async () => {
  // Believed to be Watch Together's ID. The lookup below confirms the name before anything else.
  const WATCH_TOGETHER_APP_ID = '880218394199220334';

  loadDotEnv();
  const env = parseEnv(discordEnvSchema);
  const { values } = parseArgs({
    options: {
      channel: { type: 'string' },
      app: { type: 'string', default: WATCH_TOGETHER_APP_ID },
    },
  });
  if (!values.channel) throw new UserFacingError('--channel <voiceChannelId> is required');

  const lookup = await fetch(`https://discord.com/api/v10/applications/${values.app}/rpc`);
  const application = (await lookup.json()) as { name?: string };
  console.log(
    `Activity ${values.app}: HTTP ${lookup.status}, name "${application.name ?? 'unknown'}"`,
  );

  const rest = createRestClient(env.DISCORD_TOKEN);
  const invite = (await rest.post(Routes.channelInvites(values.channel), {
    body: {
      max_age: 3600,
      target_type: InviteTargetType.EmbeddedApplication,
      target_application_id: values.app,
    },
  })) as { code: string };
  console.log(`Invite created: https://discord.gg/${invite.code}`);
});
