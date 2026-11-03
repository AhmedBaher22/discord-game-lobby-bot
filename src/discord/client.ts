import { Client, GatewayIntentBits, Options, REST } from 'discord.js';

export function createDiscordClient(): Client {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildVoiceStates,
      // Without Message Content this reveals that a message happened, not what it said. M4 uses
      // that to keep text-only groups' temporary channels alive.
      GatewayIntentBits.GuildMessages,
    ],
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 0,
    }),
  });
}

/** REST-only client: the worker talks to Discord without a gateway connection. */
export function createRestClient(token: string): REST {
  return new REST().setToken(token);
}

/** Explains the two login failures that are always a setup mistake. Otherwise returns undefined. */
export function describeLoginError(error: unknown): string | undefined {
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === 'TokenInvalid' || code === 4004) {
    return 'Discord rejected DISCORD_TOKEN. Reset the token in the Developer Portal (Bot tab) and update .env.';
  }
  if (code === 4014 || (typeof message === 'string' && /disallowed intents/i.test(message))) {
    return 'Discord refused the requested intents. In the Developer Portal, on the Bot tab, turn on Server Members Intent and Presence Intent.';
  }
  return undefined;
}
