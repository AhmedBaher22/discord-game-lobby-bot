import { and, asc, desc, eq, inArray, lt, lte, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  game,
  gameMode,
  lobby,
  lobbyMember,
  tempChannel,
  type Lobby,
  type LobbyStatus,
  type TempChannel,
} from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';
import { excludedAmong } from '../players/relations.js';
import { afterLeave, canStartNow, JOIN_REFUSAL_TEXT, joinRefusal, NOTE_MAX } from './rules.js';

export interface LobbyMemberView {
  userId: string;
  joinedAt: Date;
}

export interface LobbyView {
  lobby: Lobby;
  gameName: string;
  hasIngameVoice: boolean;
  modeName: string | null;
  /** In join order; the host is whoever `lobby.hostId` names. */
  members: LobbyMemberView[];
  channels: TempChannel[];
}

export async function getLobbyView(db: Db, lobbyId: number): Promise<LobbyView | undefined> {
  const [row] = await db
    .select({
      lobby,
      gameName: game.name,
      hasIngameVoice: game.hasIngameVoice,
      modeName: gameMode.name,
    })
    .from(lobby)
    .innerJoin(game, eq(game.id, lobby.gameId))
    .leftJoin(gameMode, eq(gameMode.id, lobby.modeId))
    .where(eq(lobby.id, lobbyId));
  if (!row) return undefined;
  const [members, channels] = await Promise.all([
    db
      .select({ userId: lobbyMember.userId, joinedAt: lobbyMember.joinedAt })
      .from(lobbyMember)
      .where(eq(lobbyMember.lobbyId, lobbyId))
      .orderBy(asc(lobbyMember.joinedAt), asc(lobbyMember.userId)),
    db
      .select()
      .from(tempChannel)
      .where(eq(tempChannel.lobbyId, lobbyId))
      .orderBy(asc(tempChannel.createdAt)),
  ]);
  return { ...row, members, channels };
}

async function requireView(db: Db, lobbyId: number): Promise<LobbyView> {
  const view = await getLobbyView(db, lobbyId);
  if (!view) throw new UserFacingError('That lobby no longer exists.');
  return view;
}

/**
 * Serialises one person's lobby actions on one server, so two joins at once can't both pass the
 * "only one open lobby" check. Held until the transaction ends.
 */
async function lockPerson(tx: Db, guildId: string, userId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`lobby:${guildId}:${userId}`}, 0))`,
  );
}

/** The open lobby on this server that the person is in, other than `exceptId`. */
async function otherOpenLobby(
  tx: Db,
  guildId: string,
  userId: string,
  exceptId?: number,
): Promise<number | undefined> {
  const [row] = await tx
    .select({ id: lobby.id })
    .from(lobbyMember)
    .innerJoin(lobby, eq(lobby.id, lobbyMember.lobbyId))
    .where(
      and(
        eq(lobbyMember.userId, userId),
        eq(lobby.guildId, guildId),
        eq(lobby.status, 'open'),
        exceptId === undefined ? undefined : sql`${lobby.id} <> ${exceptId}`,
      ),
    )
    .limit(1);
  return row?.id;
}

async function lockLobby(tx: Db, lobbyId: number): Promise<Lobby> {
  const [row] = await tx.select().from(lobby).where(eq(lobby.id, lobbyId)).for('update');
  if (!row) throw new UserFacingError('That lobby no longer exists.');
  return row;
}

async function memberIdsOf(tx: Db, lobbyId: number): Promise<string[]> {
  const rows = await tx
    .select({ userId: lobbyMember.userId })
    .from(lobbyMember)
    .where(eq(lobbyMember.lobbyId, lobbyId))
    .orderBy(asc(lobbyMember.joinedAt), asc(lobbyMember.userId));
  return rows.map((r) => r.userId);
}

export interface OpenLobbyInput {
  guildId: string;
  hostId: string;
  gameId: number;
  modeId: number | null;
  size: number;
  note: string | null;
  postChannelId: string;
  expiryMinutes: number;
  now?: Date;
}

/** Opens a lobby with the host as its first member. */
export async function openLobby(db: Db, input: OpenLobbyInput): Promise<Lobby> {
  const now = input.now ?? new Date();
  const note = input.note?.trim() ? input.note.trim().slice(0, NOTE_MAX) : null;
  if (input.size < 2 || input.size > 99) throw new UserFacingError('A lobby needs 2 to 99 places.');
  return db.transaction(async (tx) => {
    await lockPerson(tx, input.guildId, input.hostId);
    if ((await otherOpenLobby(tx, input.guildId, input.hostId)) !== undefined) {
      throw new UserFacingError(
        "You're already in an open lobby on this server. Leave or cancel it first (`/lobby list`).",
      );
    }
    const [created] = await tx
      .insert(lobby)
      .values({
        guildId: input.guildId,
        hostId: input.hostId,
        gameId: input.gameId,
        modeId: input.modeId,
        size: input.size,
        note,
        postChannelId: input.postChannelId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + input.expiryMinutes * 60_000),
      })
      .returning();
    if (!created) throw new Error('Lobby insert returned nothing');
    await tx
      .insert(lobbyMember)
      .values({ lobbyId: created.id, userId: input.hostId, joinedAt: now });
    return created;
  });
}

export async function setPostMessage(db: Db, lobbyId: number, messageId: string): Promise<void> {
  await db.update(lobby).set({ postMessageId: messageId }).where(eq(lobby.id, lobbyId));
}

/** For a lobby whose post couldn't be sent: it never really existed. */
export async function discardLobby(db: Db, lobbyId: number): Promise<void> {
  await db.delete(lobby).where(eq(lobby.id, lobbyId));
}

export interface JoinResult {
  view: LobbyView;
  /** The last place was just taken: channels are now owed. */
  filled: boolean;
}

export async function joinLobby(
  db: Db,
  lobbyId: number,
  userId: string,
  now = new Date(),
): Promise<JoinResult> {
  const filled = await db.transaction(async (tx) => {
    const [peek] = await tx
      .select({ guildId: lobby.guildId })
      .from(lobby)
      .where(eq(lobby.id, lobbyId));
    if (!peek) throw new UserFacingError('That lobby no longer exists.');
    await lockPerson(tx, peek.guildId, userId);
    const row = await lockLobby(tx, lobbyId);
    const memberIds = await memberIdsOf(tx, lobbyId);
    const relations = await excludedAmong(tx, userId, memberIds);
    const refusal = joinRefusal(userId, {
      status: row.status,
      size: row.size,
      memberIds,
      inOtherOpenLobby: (await otherOpenLobby(tx, row.guildId, userId, lobbyId)) !== undefined,
      blockedWithMember: [...relations.values()].includes('block'),
    });
    if (refusal) throw new UserFacingError(JOIN_REFUSAL_TEXT[refusal]);

    await tx.insert(lobbyMember).values({ lobbyId, userId, joinedAt: now });
    const isFull = memberIds.length + 1 >= row.size;
    if (isFull) {
      await tx.update(lobby).set({ status: 'filled', closedAt: now }).where(eq(lobby.id, lobbyId));
    }
    return isFull;
  });
  return { view: await requireView(db, lobbyId), filled };
}

export interface LeaveResult {
  view: LobbyView;
  cancelled: boolean;
  /** Set when the host left and someone else now hosts. */
  newHostId?: string;
}

export async function leaveLobby(
  db: Db,
  lobbyId: number,
  userId: string,
  now = new Date(),
): Promise<LeaveResult> {
  const outcome = await db.transaction(async (tx) => {
    const row = await lockLobby(tx, lobbyId);
    if (row.status !== 'open') {
      throw new UserFacingError('This lobby has already closed, so there is nothing to leave.');
    }
    const memberIds = await memberIdsOf(tx, lobbyId);
    if (!memberIds.includes(userId)) throw new UserFacingError("You're not in this lobby.");
    await tx
      .delete(lobbyMember)
      .where(and(eq(lobbyMember.lobbyId, lobbyId), eq(lobbyMember.userId, userId)));
    const next = afterLeave(
      row.hostId,
      userId,
      memberIds.filter((id) => id !== userId),
    );
    if (next.cancelled) {
      await tx
        .update(lobby)
        .set({ status: 'cancelled', closedAt: now })
        .where(eq(lobby.id, lobbyId));
      return { cancelled: true as const };
    }
    if (next.hostId !== row.hostId) {
      await tx.update(lobby).set({ hostId: next.hostId }).where(eq(lobby.id, lobbyId));
      return { cancelled: false as const, newHostId: next.hostId };
    }
    return { cancelled: false as const };
  });
  return { view: await requireView(db, lobbyId), ...outcome };
}

export interface ActorRights {
  actorId: string;
  /** Manage Server: may cancel any lobby on the server. */
  isAdmin: boolean;
}

/** The host starts with whoever has joined. Returns the view; channels are now owed. */
export async function startNow(
  db: Db,
  lobbyId: number,
  { actorId }: ActorRights,
  now = new Date(),
): Promise<LobbyView> {
  await db.transaction(async (tx) => {
    const row = await lockLobby(tx, lobbyId);
    if (row.hostId !== actorId) throw new UserFacingError('Only the host can start this lobby.');
    const memberIds = await memberIdsOf(tx, lobbyId);
    if (!canStartNow(row.status, memberIds.length)) {
      throw new UserFacingError(
        row.status !== 'open'
          ? 'This lobby has already closed.'
          : 'Wait for at least one more player before starting.',
      );
    }
    await tx.update(lobby).set({ status: 'started', closedAt: now }).where(eq(lobby.id, lobbyId));
  });
  return requireView(db, lobbyId);
}

export async function cancelLobby(
  db: Db,
  lobbyId: number,
  { actorId, isAdmin }: ActorRights,
  now = new Date(),
): Promise<LobbyView> {
  await db.transaction(async (tx) => {
    const row = await lockLobby(tx, lobbyId);
    if (row.hostId !== actorId && !isAdmin) {
      throw new UserFacingError('Only the host (or a server admin) can cancel this lobby.');
    }
    if (row.status !== 'open') throw new UserFacingError('This lobby has already closed.');
    await tx.update(lobby).set({ status: 'cancelled', closedAt: now }).where(eq(lobby.id, lobbyId));
  });
  return requireView(db, lobbyId);
}

/** Expires the lobby if it's still open and past its time. Returns the view only if it changed. */
export async function expireLobby(
  db: Db,
  lobbyId: number,
  now = new Date(),
): Promise<LobbyView | undefined> {
  const changed = await db
    .update(lobby)
    .set({ status: 'expired', closedAt: now })
    .where(and(eq(lobby.id, lobbyId), eq(lobby.status, 'open'), lte(lobby.expiresAt, now)))
    .returning({ id: lobby.id });
  return changed.length > 0 ? requireView(db, lobbyId) : undefined;
}

export async function failLobby(
  db: Db,
  lobbyId: number,
  reason: string,
  now = new Date(),
): Promise<LobbyView> {
  await db
    .update(lobby)
    .set({ status: 'failed', failureReason: reason, closedAt: now })
    .where(eq(lobby.id, lobbyId));
  return requireView(db, lobbyId);
}

export async function markDelivered(db: Db, lobbyId: number, now = new Date()): Promise<void> {
  await db.update(lobby).set({ deliveredAt: now }).where(eq(lobby.id, lobbyId));
}

export interface OpenLobbyRow {
  id: number;
  gameName: string;
  hostId: string;
  size: number;
  members: number;
  postChannelId: string;
  postMessageId: string | null;
  expiresAt: Date;
}

export async function listOpenLobbies(db: Db, guildId: string): Promise<OpenLobbyRow[]> {
  return db
    .select({
      id: lobby.id,
      gameName: game.name,
      hostId: lobby.hostId,
      size: lobby.size,
      members: sql<number>`(SELECT count(*)::int FROM ${lobbyMember} WHERE ${lobbyMember.lobbyId} = ${lobby.id})`,
      postChannelId: lobby.postChannelId,
      postMessageId: lobby.postMessageId,
      expiresAt: lobby.expiresAt,
    })
    .from(lobby)
    .innerJoin(game, eq(game.id, lobby.gameId))
    .where(and(eq(lobby.guildId, guildId), eq(lobby.status, 'open')))
    .orderBy(desc(lobby.createdAt))
    .limit(50);
}

/** The open lobby this person hosts on this server. */
export async function hostedOpenLobby(
  db: Db,
  guildId: string,
  hostId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ id: lobby.id })
    .from(lobby)
    .where(and(eq(lobby.guildId, guildId), eq(lobby.hostId, hostId), eq(lobby.status, 'open')));
  return row?.id;
}

/** Someone left the server: take them out of its open lobbies. Returns the lobbies changed. */
export async function removeFromOpenLobbies(
  db: Db,
  guildId: string,
  userId: string,
  now = new Date(),
): Promise<LeaveResult[]> {
  const rows = await db
    .select({ id: lobby.id })
    .from(lobbyMember)
    .innerJoin(lobby, eq(lobby.id, lobbyMember.lobbyId))
    .where(
      and(eq(lobbyMember.userId, userId), eq(lobby.guildId, guildId), eq(lobby.status, 'open')),
    );
  const results: LeaveResult[] = [];
  for (const { id } of rows) {
    try {
      results.push(await leaveLobby(db, id, userId, now));
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
    }
  }
  return results;
}

/** Open lobbies past their expiry time, for the sweep. */
export async function overdueLobbies(db: Db, now = new Date()): Promise<number[]> {
  const rows = await db
    .select({ id: lobby.id })
    .from(lobby)
    .where(and(eq(lobby.status, 'open'), lte(lobby.expiresAt, now)))
    .limit(200);
  return rows.map((r) => r.id);
}

/** Filled or started lobbies whose channels and links are still owed after a while. */
export async function lobbiesOwedChannels(db: Db, before: Date): Promise<number[]> {
  const rows = await db
    .select({ id: lobby.id })
    .from(lobby)
    .where(
      and(
        inArray(lobby.status, ['filled', 'started'] satisfies LobbyStatus[]),
        isNull(lobby.deliveredAt),
        lt(lobby.closedAt, before),
      ),
    )
    .limit(100);
  return rows.map((r) => r.id);
}

/** Closed lobbies are history only; they are removed after this long. */
export const LOBBY_RETENTION_DAYS = 30;

export async function pruneClosedLobbies(db: Db, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - LOBBY_RETENTION_DAYS * 86_400_000);
  const removed = await db
    .delete(lobby)
    .where(and(sql`${lobby.status} <> 'open'`, lt(lobby.closedAt, before)))
    .returning({ id: lobby.id });
  return removed.length;
}
