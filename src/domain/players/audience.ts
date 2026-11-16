import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { anySnowflake } from '../../db/sql.js';
import { userGuildMute, userProfile } from '../../db/schema/index.js';
import {
  checkEligibility,
  type LiveFacts,
  type NotifyRequest,
  type Verdict,
} from './eligibility.js';
import { playersOf } from './game-list.js';
import { DEFAULT_PREFERENCES } from './profile.js';
import { excludedAmong } from './relations.js';

export interface AudienceRequest extends NotifyRequest {
  guildId: string;
}

/**
 * Checks many candidates at once: their lists, relations with the host, server mutes and settings
 * are loaded in four queries, then each person goes through `checkEligibility`. `live` holds what
 * the bot sees of each candidate right now.
 */
export async function eligibleAmong(
  db: Db,
  request: AudienceRequest,
  live: ReadonlyMap<string, LiveFacts>,
): Promise<Map<string, Verdict>> {
  const ids = [...live.keys()];
  const verdicts = new Map<string, Verdict>();
  if (ids.length === 0) return verdicts;

  const [listed, relations, mutedRows, profiles] = await Promise.all([
    playersOf(db, request.gameId, ids),
    excludedAmong(db, request.hostId, ids),
    db
      .select({ userId: userGuildMute.userId })
      .from(userGuildMute)
      .where(
        and(eq(userGuildMute.guildId, request.guildId), anySnowflake(userGuildMute.userId, ids)),
      ),
    db
      .select({
        userId: userProfile.userId,
        onlineScope: userProfile.onlineScope,
        idleScope: userProfile.idleScope,
        whilePlaying: userProfile.whilePlaying,
        pausedUntil: userProfile.pausedUntil,
      })
      .from(userProfile)
      .where(anySnowflake(userProfile.userId, ids)),
  ]);
  const muted = new Set(mutedRows.map((row) => row.userId));
  const prefs = new Map(profiles.map((row) => [row.userId, row]));

  for (const [userId, facts] of live) {
    verdicts.set(
      userId,
      checkEligibility(
        {
          userId,
          live: facts,
          prefs: prefs.get(userId) ?? DEFAULT_PREFERENCES,
          hasGame: listed.has(userId),
          mutedGuild: muted.has(userId),
          relation: relations.get(userId) ?? null,
        },
        request,
      ),
    );
  }
  return verdicts;
}
