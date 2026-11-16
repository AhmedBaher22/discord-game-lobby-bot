import type { Client, Guild, Presence } from 'discord.js';
import type { ActivityMatcher } from '../../domain/catalog/activity-match.js';
import type { LiveFacts, PresenceStatus } from '../../domain/players/eligibility.js';
import { summarizeActivities, type ActivitySummary } from '../../domain/players/presence.js';

export interface LiveView {
  status: PresenceStatus;
  summary: ActivitySummary;
}

const OFFLINE: LiveView = { status: 'offline', summary: { busy: false, gameNames: [] } };

function toStatus(status: string | undefined): PresenceStatus {
  return status === 'online' || status === 'idle' || status === 'dnd' ? status : 'offline';
}

export function viewPresence(presence: Presence | null | undefined): LiveView {
  if (!presence) return OFFLINE;
  return {
    status: toStatus(presence.status),
    summary: summarizeActivities(presence.activities.map((a) => ({ type: a.type, name: a.name }))),
  };
}

/**
 * What someone is doing right now. Status and activities are the same on every server, so any
 * shared server's cache will do, preferring the given one. No presence means offline or invisible.
 */
export function readLive(client: Client, userId: string, guild?: Guild | null): LiveView {
  const local = guild?.presences.cache.get(userId);
  if (local) return viewPresence(local);
  for (const other of client.guilds.cache.values()) {
    const presence = other.presences.cache.get(userId);
    if (presence) return viewPresence(presence);
  }
  return OFFLINE;
}

/** Servers the bot shares with this person, from the loaded member lists. */
export function mutualGuilds(client: Client, userId: string): Guild[] {
  return [...client.guilds.cache.values()].filter((guild) => guild.members.cache.has(userId));
}

/** Which servers' own games someone may see: this server, or in a DM every shared server. */
export function gameScopeFor(client: Client, userId: string, guildId: string | null): string[] {
  return guildId !== null ? [guildId] : mutualGuilds(client, userId).map((guild) => guild.id);
}

export function guildNames(guilds: readonly Guild[]): Map<string, string> {
  return new Map(guilds.map((guild) => [guild.id, guild.name]));
}

/**
 * Everything `checkEligibility` needs from Discord about one member of a server. A member whose
 * server hasn't finished loading is treated as having the "not playing" role, so nobody is told
 * anything on the strength of missing data.
 */
export async function liveFactsFor(
  guild: Guild,
  userId: string,
  matcher: ActivityMatcher,
  notPlayingRoleId: string | null,
  membersLoaded: boolean,
): Promise<LiveFacts> {
  const view = viewPresence(guild.presences.cache.get(userId));
  const member = guild.members.cache.get(userId);
  const hasNotPlayingRole =
    !membersLoaded ||
    member === undefined ||
    (notPlayingRoleId !== null && member.roles.cache.has(notPlayingRoleId));
  const { matched } = await matcher.matchAll(view.summary.gameNames);
  return {
    status: view.status,
    busy: view.summary.busy,
    playingGameIds: matched,
    hasNotPlayingRole,
  };
}
