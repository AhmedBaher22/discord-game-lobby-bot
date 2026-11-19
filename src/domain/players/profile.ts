import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import {
  deliveryEnum,
  notifyScopeEnum,
  userGuildMute,
  userProfile,
  whilePlayingEnum,
  type UserProfile,
} from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';
import { getGuildSettings } from '../guild-settings/service.js';

/** The pause lengths the settings panel offers, in hours. */
export const PAUSE_HOURS = [1, 3, 8, 24] as const;
export type PauseHours = (typeof PAUSE_HOURS)[number];

/** What a person who never opened their settings gets. Also what eligibility assumes for them. */
export const DEFAULT_PREFERENCES = {
  onlineScope: 'everyone',
  idleScope: 'friends',
  whilePlaying: 'never',
  delivery: 'server_default',
  autoAddPlayed: false,
  pausedUntil: null,
} as const satisfies Partial<UserProfile>;

/** Creates the profile with defaults on first use. */
export async function getProfile(db: Db, userId: string): Promise<UserProfile> {
  await db.insert(userProfile).values({ userId }).onConflictDoNothing();
  const [row] = await db.select().from(userProfile).where(eq(userProfile.userId, userId));
  if (!row) throw new Error(`Profile missing after insert: ${userId}`);
  return row;
}

export const profilePatchSchema = z
  .object({
    onlineScope: z.enum(notifyScopeEnum.enumValues),
    idleScope: z.enum(notifyScopeEnum.enumValues),
    whilePlaying: z.enum(whilePlayingEnum.enumValues),
    delivery: z.enum(deliveryEnum.enumValues),
    autoAddPlayed: z.boolean(),
  })
  .partial()
  .strict();

export type ProfilePatch = z.infer<typeof profilePatchSchema>;

export async function updateProfile(db: Db, userId: string, patch: unknown): Promise<UserProfile> {
  const parsed = profilePatchSchema.safeParse(patch);
  if (!parsed.success) throw new UserFacingError('That setting is not valid.');
  if (Object.keys(parsed.data).length === 0) return getProfile(db, userId);
  await getProfile(db, userId);
  const [row] = await db
    .update(userProfile)
    .set(parsed.data)
    .where(eq(userProfile.userId, userId))
    .returning();
  if (!row) throw new Error(`Profile missing after update: ${userId}`);
  return row;
}

/** Pauses every notification for some hours, or resumes with null. */
export async function setPause(
  db: Db,
  userId: string,
  hours: number | null,
  now = new Date(),
): Promise<UserProfile> {
  if (hours !== null && !(PAUSE_HOURS as readonly number[]).includes(hours)) {
    throw new UserFacingError(`A pause lasts ${PAUSE_HOURS.join(', ')} hours.`);
  }
  await getProfile(db, userId);
  const pausedUntil = hours === null ? null : new Date(now.getTime() + hours * 3_600_000);
  const [row] = await db
    .update(userProfile)
    .set({ pausedUntil })
    .where(eq(userProfile.userId, userId))
    .returning();
  if (!row) throw new Error(`Profile missing after pause: ${userId}`);
  return row;
}

export function isPaused(profile: Pick<UserProfile, 'pausedUntil'>, now = new Date()): boolean {
  return profile.pausedUntil !== null && profile.pausedUntil.getTime() > now.getTime();
}

export async function muteGuild(db: Db, userId: string, guildId: string): Promise<void> {
  await getGuildSettings(db, guildId);
  await getProfile(db, userId);
  await db.insert(userGuildMute).values({ userId, guildId }).onConflictDoNothing();
}

export async function unmuteGuilds(
  db: Db,
  userId: string,
  guildIds: readonly string[],
): Promise<number> {
  let removed = 0;
  for (const guildId of guildIds) {
    const rows = await db
      .delete(userGuildMute)
      .where(and(eq(userGuildMute.userId, userId), eq(userGuildMute.guildId, guildId)))
      .returning({ guildId: userGuildMute.guildId });
    removed += rows.length;
  }
  return removed;
}

export async function listMutedGuilds(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ guildId: userGuildMute.guildId })
    .from(userGuildMute)
    .where(eq(userGuildMute.userId, userId))
    .orderBy(asc(userGuildMute.createdAt));
  return rows.map((row) => row.guildId);
}

export async function isGuildMuted(db: Db, userId: string, guildId: string): Promise<boolean> {
  const [row] = await db
    .select({ guildId: userGuildMute.guildId })
    .from(userGuildMute)
    .where(and(eq(userGuildMute.userId, userId), eq(userGuildMute.guildId, guildId)));
  return row !== undefined;
}
