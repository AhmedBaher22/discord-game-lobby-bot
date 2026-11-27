import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { tempChannel, type TempChannel, type TempChannelKind } from '../../db/schema/index.js';

export interface NewTempChannel {
  channelId: string;
  guildId: string;
  lobbyId: number | null;
  kind: TempChannelKind;
  name: string;
  now?: Date;
}

export async function recordTempChannel(db: Db, input: NewTempChannel): Promise<TempChannel> {
  const [row] = await db
    .insert(tempChannel)
    .values({
      channelId: input.channelId,
      guildId: input.guildId,
      lobbyId: input.lobbyId,
      kind: input.kind,
      name: input.name,
      createdAt: input.now ?? new Date(),
    })
    .onConflictDoUpdate({ target: tempChannel.channelId, set: { lobbyId: input.lobbyId } })
    .returning();
  if (!row) throw new Error('Temp channel insert returned nothing');
  return row;
}

export async function getTempChannel(db: Db, channelId: string): Promise<TempChannel | undefined> {
  const [row] = await db.select().from(tempChannel).where(eq(tempChannel.channelId, channelId));
  return row;
}

export async function listTempChannels(db: Db, guildId?: string): Promise<TempChannel[]> {
  return db
    .select()
    .from(tempChannel)
    .where(guildId === undefined ? undefined : eq(tempChannel.guildId, guildId));
}

export interface OccupancyChange {
  channel: TempChannel;
  /** The last person just left: a deletion check is due after the grace period. */
  becameEmpty: boolean;
}

/**
 * Records how many people are in a voice channel now. Anyone inside marks it used; dropping to
 * nobody stamps the time of the last leave.
 */
export async function setOccupants(
  db: Db,
  channelId: string,
  occupants: number,
  now = new Date(),
): Promise<OccupancyChange | undefined> {
  const before = await getTempChannel(db, channelId);
  if (!before || before.kind !== 'voice') return undefined;
  const becameEmpty = before.occupants > 0 && occupants === 0;
  const [row] = await db
    .update(tempChannel)
    .set({
      occupants,
      ...(occupants > 0 ? { hadMember: true } : {}),
      ...(becameEmpty ? { lastActivityAt: now } : {}),
    })
    .where(eq(tempChannel.channelId, channelId))
    .returning();
  return row ? { channel: row, becameEmpty } : undefined;
}

/** A message in a temporary text channel keeps it alive. */
export async function touchTempChannel(db: Db, channelId: string, now = new Date()): Promise<void> {
  await db
    .update(tempChannel)
    .set({ lastActivityAt: now })
    .where(and(eq(tempChannel.channelId, channelId), eq(tempChannel.kind, 'text')));
}

export async function forgetTempChannel(
  db: Db,
  channelId: string,
): Promise<TempChannel | undefined> {
  const [row] = await db
    .delete(tempChannel)
    .where(eq(tempChannel.channelId, channelId))
    .returning();
  return row;
}

export async function isTempChannel(db: Db, channelId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: sql<number>`1` })
    .from(tempChannel)
    .where(eq(tempChannel.channelId, channelId));
  return row !== undefined;
}
