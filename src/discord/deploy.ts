import type { RESTPostAPIApplicationCommandsJSONBody } from 'discord.js';

/** Anything Discord registers as an application command: slash commands and right-click menus. */
export interface Deployable {
  data: RESTPostAPIApplicationCommandsJSONBody;
  deploy: 'global' | 'guild';
}

export type DeployTarget = 'dev' | 'prod';

export interface DeployPlan {
  global: RESTPostAPIApplicationCommandsJSONBody[];
  guild: RESTPostAPIApplicationCommandsJSONBody[];
}

/**
 * Discord doesn't offer guild commands in DMs, so DM-capable commands are always global. In
 * development everything else goes to the test server, where updates are instant. A command is
 * never registered both ways, which would show duplicates.
 */
export function planDeployment(commands: readonly Deployable[], target: DeployTarget): DeployPlan {
  if (target === 'prod') return { global: commands.map((c) => c.data), guild: [] };
  return {
    global: commands.filter((c) => c.deploy === 'global').map((c) => c.data),
    guild: commands.filter((c) => c.deploy === 'guild').map((c) => c.data),
  };
}
