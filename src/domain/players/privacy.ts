import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  game,
  lobby,
  lobbyMember,
  userGame,
  userGuildMute,
  userProfile,
  userRelation,
} from '../../db/schema/index.js';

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
  /** Lobbies the person was in during the last 30 days (closed ones are then removed). */
  lobbies: Array<{ id: number; game: string; status: string; hosted: boolean; createdAt: string }>;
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

  const lobbies = await db
    .select({
      id: lobby.id,
      game: game.name,
      status: lobby.status,
      hostId: lobby.hostId,
      createdAt: lobby.createdAt,
    })
    .from(lobbyMember)
    .innerJoin(lobby, eq(lobby.id, lobbyMember.lobbyId))
    .innerJoin(game, eq(game.id, lobby.gameId))
    .where(eq(lobbyMember.userId, userId))
    .orderBy(asc(lobby.createdAt));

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
    lobbies: lobbies.map((row) => ({
      id: row.id,
      game: row.game,
      status: row.status,
      hosted: row.hostId === userId,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export interface DeleteResult {
  profile: number;
  games: number;
  relations: number;
  mutes: number;
  lobbies: number;
}

/**
 * Deletes everything this person set, at once. Ignores and blocks other people set against them
 * stay: those protect the people who set them. A lobby still open is left alone, so the people in
 * it aren't disrupted; it expires within its timer and is removed with the rest of the history.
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
    const closedLobbies = tx.select({ id: lobby.id }).from(lobby).where(ne(lobby.status, 'open'));
    const memberships = await tx
      .delete(lobbyMember)
      .where(and(eq(lobbyMember.userId, userId), inArray(lobbyMember.lobbyId, closedLobbies)))
      .returning({ id: lobbyMember.lobbyId });
    const hosted = await tx
      .delete(lobby)
      .where(and(eq(lobby.hostId, userId), ne(lobby.status, 'open')))
      .returning({ id: lobby.id });
    const profile = await tx
      .delete(userProfile)
      .where(eq(userProfile.userId, userId))
      .returning({ id: userProfile.userId });
    return {
      profile: profile.length,
      games: games.length,
      relations: relations.length,
      mutes: mutes.length,
      lobbies: new Set([...memberships, ...hosted].map((row) => row.id)).size,
    };
  });
}
