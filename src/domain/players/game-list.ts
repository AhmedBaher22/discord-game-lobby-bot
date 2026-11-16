import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { anySnowflake } from '../../db/sql.js';
import { game, userGame, userProfile, type UserGameSource } from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';
import { normalizeName } from '../catalog/normalize.js';
import { getProfile } from './profile.js';

export const MAX_LIST_GAMES = 200;
/** One page of the panel: a dropdown holds 25 options. */
export const LIST_PAGE_SIZE = 25;

export interface ListedGame {
  id: number;
  name: string;
  releaseYear: number | null;
  /** Set for a server's own game. */
  guildId: string | null;
  source: UserGameSource;
}

export interface GamePage {
  games: ListedGame[];
  total: number;
  /** Zero-based, clamped to the last page. */
  page: number;
  pages: number;
}

/** Shared games, and the own games of the servers given (where the person is a member). */
function visibleIn(scope: readonly string[]) {
  return scope.length === 0
    ? isNull(game.guildId)
    : or(isNull(game.guildId), inArray(game.guildId, [...scope]));
}

const listedColumns = {
  id: game.id,
  name: game.name,
  releaseYear: game.releaseYear,
  guildId: game.guildId,
  source: userGame.source,
};

export interface AddResult {
  added: ListedGame[];
  alreadyListed: number;
  /** Games this person can't see, such as another server's own game. */
  notVisible: number;
}

/**
 * Adds games the person can see. Safe to repeat. Refuses the whole request if it would take the
 * list past the cap, so nothing is half-added.
 */
export async function addGames(
  db: Db,
  userId: string,
  gameIds: readonly number[],
  scope: readonly string[],
  source: UserGameSource = 'manual',
): Promise<AddResult> {
  const wanted = [...new Set(gameIds)];
  if (wanted.length === 0) return { added: [], alreadyListed: 0, notVisible: 0 };
  await getProfile(db, userId);

  return db.transaction(async (tx) => {
    // Serialises one person's adds, so two at once can't both pass the cap.
    await tx
      .select({ userId: userProfile.userId })
      .from(userProfile)
      .where(eq(userProfile.userId, userId))
      .for('update');

    const visible = await tx
      .select({ id: game.id })
      .from(game)
      .where(and(inArray(game.id, wanted), visibleIn(scope)));
    const visibleIds = visible.map((row) => row.id);
    const listed = new Set(
      (
        await tx
          .select({ gameId: userGame.gameId })
          .from(userGame)
          .where(
            and(
              eq(userGame.userId, userId),
              visibleIds.length > 0 ? inArray(userGame.gameId, visibleIds) : sql`false`,
            ),
          )
      ).map((row) => row.gameId),
    );
    const fresh = visibleIds.filter((id) => !listed.has(id));
    const result = {
      alreadyListed: listed.size,
      notVisible: wanted.length - visibleIds.length,
    };
    if (fresh.length === 0) return { added: [], ...result };

    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(userGame)
      .where(eq(userGame.userId, userId));
    if (total + fresh.length > MAX_LIST_GAMES) {
      const room = MAX_LIST_GAMES - total;
      throw new UserFacingError(
        room <= 0
          ? `Your list is full at ${MAX_LIST_GAMES} games. Remove some first.`
          : `Your list holds ${MAX_LIST_GAMES} games, so only ${room} more fit. Remove some or add fewer.`,
      );
    }

    await tx
      .insert(userGame)
      .values(fresh.map((gameId) => ({ userId, gameId, source })))
      .onConflictDoNothing();
    const added = await tx
      .select(listedColumns)
      .from(userGame)
      .innerJoin(game, eq(game.id, userGame.gameId))
      .where(and(eq(userGame.userId, userId), inArray(userGame.gameId, fresh)))
      .orderBy(asc(sql`lower(${game.name})`));
    return { added, ...result };
  });
}

/** Removes games from the list and returns the names removed. */
export async function removeGames(
  db: Db,
  userId: string,
  gameIds: readonly number[],
): Promise<string[]> {
  if (gameIds.length === 0) return [];
  const ids = [...new Set(gameIds)];
  const names = await db
    .select({ id: game.id, name: game.name })
    .from(userGame)
    .innerJoin(game, eq(game.id, userGame.gameId))
    .where(and(eq(userGame.userId, userId), inArray(userGame.gameId, ids)));
  if (names.length === 0) return [];
  await db.delete(userGame).where(
    and(
      eq(userGame.userId, userId),
      inArray(
        userGame.gameId,
        names.map((row) => row.id),
      ),
    ),
  );
  return names.map((row) => row.name).sort((a, b) => a.localeCompare(b));
}

export async function listGames(db: Db, userId: string, page = 0): Promise<GamePage> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(userGame)
    .where(eq(userGame.userId, userId));
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const current = Math.min(Math.max(0, Math.trunc(page) || 0), pages - 1);
  const games = await db
    .select(listedColumns)
    .from(userGame)
    .innerJoin(game, eq(game.id, userGame.gameId))
    .where(eq(userGame.userId, userId))
    .orderBy(asc(sql`lower(${game.name})`), asc(game.id))
    .limit(LIST_PAGE_SIZE)
    .offset(current * LIST_PAGE_SIZE);
  return { games, total, page: current, pages };
}

export async function listGameIds(db: Db, userId: string): Promise<Set<number>> {
  const rows = await db
    .select({ gameId: userGame.gameId })
    .from(userGame)
    .where(eq(userGame.userId, userId));
  return new Set(rows.map((row) => row.gameId));
}

/** Suggestions for removing: games on the list whose name contains the typed text. */
export async function searchListedGames(
  db: Db,
  userId: string,
  query: string,
  limit = 25,
): Promise<ListedGame[]> {
  const q = normalizeName(query);
  return db
    .select(listedColumns)
    .from(userGame)
    .innerJoin(game, eq(game.id, userGame.gameId))
    .where(
      and(
        eq(userGame.userId, userId),
        q === '' ? undefined : sql`${game.searchName} LIKE ${`%${q}%`}`,
      ),
    )
    .orderBy(asc(sql`lower(${game.name})`))
    .limit(limit);
}

/** Of these people, who has this game on their list. The first step of every notification. */
export async function playersOf(
  db: Db,
  gameId: number,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: userGame.userId })
    .from(userGame)
    .where(and(eq(userGame.gameId, gameId), anySnowflake(userGame.userId, [...new Set(userIds)])));
  return new Set(rows.map((row) => row.userId));
}
