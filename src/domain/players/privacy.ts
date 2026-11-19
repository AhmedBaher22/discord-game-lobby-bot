import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { game, userGame, userGuildMute, userProfile, userRelation } from '../../db/schema/index.js';

export interface UserDataExport {
  exportedAt: string;
  userId: string;
  about: string;
  profile: {
    onlineScope: string;
    idleScope: string;
    whilePlaying: string;
    delivery: string;
    autoAddPlayed: boolean;
    pausedUntil: string | null;
    createdAt: string;
  } | null;
  games: Array<{ id: number; name: string; source: string; addedAt: string }>;
  ignored: Array<{ userId: string; since: string }>;
  blocked: Array<{ userId: string; since: string }>;
  mutedServers: string[];
}

const ABOUT =
  'Everything the lobby bot stores about you. Ignores and blocks other people set against you ' +
  'belong to them and are not included. What you play is read live and never stored.';

/** Everything stored about one person, and nothing other people set about them. */
export async function exportUserData(
  db: Db,
  userId: string,
  now = new Date(),
): Promise<UserDataExport> {
  const [profile] = await db.select().from(userProfile).where(eq(userProfile.userId, userId));
  const games = await db
    .select({ id: game.id, name: game.name, source: userGame.source, addedAt: userGame.addedAt })
    .from(userGame)
    .innerJoin(game, eq(game.id, userGame.gameId))
    .where(eq(userGame.userId, userId))
    .orderBy(asc(sql`lower(${game.name})`));
  const relations = await db
    .select()
    .from(userRelation)
    .where(eq(userRelation.userId, userId))
    .orderBy(asc(userRelation.createdAt));
  const mutes = await db
    .select({ guildId: userGuildMute.guildId })
    .from(userGuildMute)
    .where(eq(userGuildMute.userId, userId));

  const entry = (row: (typeof relations)[number]) => ({
    userId: row.targetId,
    since: row.createdAt.toISOString(),
  });
  return {
    exportedAt: now.toISOString(),
    userId,
    about: ABOUT,
    profile: profile
      ? {
          onlineScope: profile.onlineScope,
          idleScope: profile.idleScope,
          whilePlaying: profile.whilePlaying,
          delivery: profile.delivery,
          autoAddPlayed: profile.autoAddPlayed,
          pausedUntil: profile.pausedUntil?.toISOString() ?? null,
          createdAt: profile.createdAt.toISOString(),
        }
      : null,
    games: games.map((row) => ({ ...row, addedAt: row.addedAt.toISOString() })),
    ignored: relations.filter((row) => row.kind === 'ignore').map(entry),
    blocked: relations.filter((row) => row.kind === 'block').map(entry),
    mutedServers: mutes.map((row) => row.guildId),
  };
}

export interface DeleteResult {
  profile: number;
  games: number;
  relations: number;
  mutes: number;
}

/**
 * Deletes everything this person set, at once. Ignores and blocks other people set against them
 * stay: those protect the people who set them.
 */
export async function deleteUserData(db: Db, userId: string): Promise<DeleteResult> {
  return db.transaction(async (tx) => {
    const games = await tx
      .delete(userGame)
      .where(eq(userGame.userId, userId))
      .returning({ id: userGame.gameId });
    const relations = await tx
      .delete(userRelation)
      .where(eq(userRelation.userId, userId))
      .returning({ id: userRelation.targetId });
    const mutes = await tx
      .delete(userGuildMute)
      .where(eq(userGuildMute.userId, userId))
      .returning({ id: userGuildMute.guildId });
    const profile = await tx
      .delete(userProfile)
      .where(eq(userProfile.userId, userId))
      .returning({ id: userProfile.userId });
    return {
      profile: profile.length,
      games: games.length,
      relations: relations.length,
      mutes: mutes.length,
    };
  });
}
