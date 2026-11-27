import type { GuildCategory } from '../../db/schema/index.js';
import { CATEGORY_CHANNEL_LIMIT } from '../../domain/lobbies/rules.js';
import type { RequiredPermission } from '../permissions.js';
import { formatService, type ServiceStatus } from '../services.js';

export const GUILD_CHANNEL_LIMIT = 500;
const CHANNEL_WARNING_AT = 450;
const MAX_PROBLEMS_SHOWN = 8;

export interface CategoryFact {
  entry: Pick<GuildCategory, 'kind' | 'label' | 'categoryId'>;
  exists: boolean;
  missing: readonly string[];
  /** Channels already in the category; Discord allows 50. Absent where not counted. */
  children?: number;
}

/** Where lobby posts go: a usable channel, a channel the bot can't post in, or none set. */
export type LobbyChannelFact =
  | { state: 'ok'; channelId: string }
  | { state: 'unusable'; channelId: string }
  | { state: 'unset' };

export interface CheckFacts {
  database: ServiceStatus;
  redis: ServiceStatus;
  missingGuildPermissions: readonly RequiredPermission[];
  categories: readonly CategoryFact[];
  lobbyChannel: LobbyChannelFact;
  channelCount: number;
  /** Whether a member list request succeeded, which needs the Server Members intent. */
  memberDataOk: boolean;
  presencesCached: number;
  /** Members in the bot's cache, the server's member count, and whether the full list loaded. */
  members: { cached: number; total: number; loaded: boolean };
  /** The caller's own status as the bot sees it. Undefined means no presence data for them. */
  callerStatus: string | undefined;
}

const isUsable = ({ exists, missing }: CategoryFact) => exists && missing.length === 0;

/**
 * Prefers a category with nothing missing, but still tries one with missing permissions. The probe
 * exists to find out what Discord really allows, so it must not assume the answer.
 */
export function pickProbeCategory(categories: readonly CategoryFact[]): CategoryFact | undefined {
  return categories.find(isUsable) ?? categories.find(({ exists }) => exists);
}

function describeProblem({ entry, exists, missing }: CategoryFact): string {
  const name = `${entry.kind} "${entry.label}"`;
  if (!exists) return `FAIL ${name}: the category no longer exists`;
  return `FAIL ${name}: missing ${missing.join(', ')}`;
}

/** Problems get a line each. Working categories are only counted, to stay within message limits. */
function describeCategories(categories: readonly CategoryFact[]): string[] {
  if (categories.length === 0) return ['None yet. Add one with `/admin category add`.'];
  const problems = categories.filter((category) => !isUsable(category));
  const shown = problems.slice(0, MAX_PROBLEMS_SHOWN).map(describeProblem);
  if (problems.length > shown.length) {
    shown.push(`...and ${problems.length - shown.length} more problems`);
  }
  const usable = categories.length - problems.length;
  return usable > 0 ? [`OK: ${usable} of ${categories.length} ready`, ...shown] : shown;
}

/** Pure, so what admins are told can be tested without Discord. */
export function formatCheckReport(facts: CheckFacts): string {
  const lines = ['**Services**'];
  lines.push(formatService('Database', facts.database), formatService('Redis', facts.redis));

  lines.push('', '**Bot permissions**');
  if (facts.missingGuildPermissions.length === 0) lines.push('OK: nothing missing');
  for (const { name, usedFor } of facts.missingGuildPermissions) {
    lines.push(`FAIL ${name} (${usedFor})`);
  }

  lines.push('', '**Categories for temporary channels**', ...describeCategories(facts.categories));
  const lobbyCategories = facts.categories.filter(
    (c) => c.entry.kind === 'lobby' && c.exists && c.children !== undefined,
  );
  if (facts.categories.length > 0 && !facts.categories.some((c) => c.entry.kind === 'lobby')) {
    lines.push('FAIL No lobby category: lobbies cannot make channels. Add one with `kind:lobby`.');
  }
  for (const c of lobbyCategories.slice(0, MAX_PROBLEMS_SHOWN)) {
    const used = `${c.children} of ${CATEGORY_CHANNEL_LIMIT} channels`;
    const prefix = (c.children ?? 0) >= CATEGORY_CHANNEL_LIMIT - 5 ? 'WARN' : 'OK';
    lines.push(`${prefix} lobby "${c.entry.label}": ${used}`);
  }

  lines.push('', '**Lobby posts**');
  const lobby = facts.lobbyChannel;
  lines.push(
    lobby.state === 'ok'
      ? `OK Lobbies are posted in <#${lobby.channelId}>`
      : lobby.state === 'unusable'
        ? `FAIL The bot can't post in <#${lobby.channelId}> (needs View Channel, Send Messages, Embed Links)`
        : 'WARN No lobby channel set: lobbies are posted where they are started. Set one with `/admin config lobby-channel`.',
  );

  lines.push('', '**Gateway data**');
  lines.push(facts.memberDataOk ? 'OK Member data' : 'FAIL Member data: Server Members intent');
  const { cached, total, loaded } = facts.members;
  lines.push(
    loaded
      ? `OK Member list: ${cached} of ${total} loaded`
      : `WARN Member list: still loading (${cached} of ${total}). Roles and DM search wait for it.`,
  );
  lines.push(
    facts.callerStatus
      ? `OK Presence data: ${facts.presencesCached} cached, you are ${facts.callerStatus}`
      : `WARN Presence data: ${facts.presencesCached} cached, none for you (offline or invisible?)`,
  );

  lines.push('', '**Channel capacity**');
  const usage = `${facts.channelCount} of ${GUILD_CHANNEL_LIMIT} channels used`;
  lines.push(facts.channelCount >= CHANNEL_WARNING_AT ? `WARN ${usage}` : `OK ${usage}`);
  return lines.join('\n');
}
