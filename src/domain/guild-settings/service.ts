import { and, asc, eq, isNull, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  guildCategory,
  guildSettings,
  type CategoryKind,
  type GuildCategory,
  type GuildSettings,
} from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';
import { categoryLabelSchema, describeIssues, settingsPatchSchema } from './validation.js';

/** Creates the row, or marks a returning server as present again. Existing settings are kept. */
export async function markGuildJoined(db: Db, guildId: string): Promise<void> {
  await db
    .insert(guildSettings)
    .values({ guildId })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { leftAt: null, joinedAt: sql`now()` },
      where: sql`${guildSettings.leftAt} IS NOT NULL`,
    });
}

export async function markGuildLeft(db: Db, guildId: string): Promise<void> {
  await db
    .update(guildSettings)
    .set({ leftAt: new Date() })
    .where(eq(guildSettings.guildId, guildId));
}

/** Catches up on servers joined or left while the bot was offline. */
export async function syncGuilds(db: Db, currentGuildIds: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const guildId of currentGuildIds) await markGuildJoined(tx, guildId);
    const notLeft = isNull(guildSettings.leftAt);
    await tx
      .update(guildSettings)
      .set({ leftAt: new Date() })
      .where(
        currentGuildIds.length > 0
          ? and(notLeft, notInArray(guildSettings.guildId, [...currentGuildIds]))
          : notLeft,
      );
  });
}

export async function getGuildSettings(db: Db, guildId: string): Promise<GuildSettings> {
  await db.insert(guildSettings).values({ guildId }).onConflictDoNothing();
  const [row] = await db.select().from(guildSettings).where(eq(guildSettings.guildId, guildId));
  if (!row) throw new Error(`Guild settings missing after insert: ${guildId}`);
  return row;
}

/** Validates first. Throws UserFacingError with a readable reason for a bad value. */
export async function updateGuildSettings(
  db: Db,
  guildId: string,
  patch: unknown,
): Promise<GuildSettings> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new UserFacingError(describeIssues(parsed.error));
  if (Object.keys(parsed.data).length === 0) {
    throw new UserFacingError('Nothing to change. Provide at least one value.');
  }

  await getGuildSettings(db, guildId);
  const [row] = await db
    .update(guildSettings)
    .set(parsed.data)
    .where(eq(guildSettings.guildId, guildId))
    .returning();
  if (!row) throw new Error(`Guild settings missing after update: ${guildId}`);
  return row;
}

export async function listCategories(db: Db, guildId: string): Promise<GuildCategory[]> {
  return db
    .select()
    .from(guildCategory)
    .where(eq(guildCategory.guildId, guildId))
    .orderBy(asc(guildCategory.kind), asc(guildCategory.position));
}

export interface AddCategoryInput {
  kind: CategoryKind;
  categoryId: string;
  label: string;
}

/** New categories go last in the fill order for their kind. */
export async function addCategory(
  db: Db,
  guildId: string,
  { kind, categoryId, label }: AddCategoryInput,
): Promise<GuildCategory> {
  const parsedLabel = categoryLabelSchema.safeParse(label);
  if (!parsedLabel.success) {
    const reason = parsedLabel.error.issues[0]?.message ?? 'is not valid';
    throw new UserFacingError(`Label ${reason}.`);
  }

  await getGuildSettings(db, guildId);
  const [row] = await db
    .insert(guildCategory)
    .values({
      guildId,
      kind,
      categoryId,
      label: parsedLabel.data,
      position: sql`(SELECT coalesce(max(${guildCategory.position}) + 1, 0) FROM ${guildCategory}
        WHERE ${guildCategory.guildId} = ${guildId} AND ${guildCategory.kind} = ${kind})`,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new UserFacingError(`That category is already set up for ${kind} channels.`);
  return row;
}

/** Removes the category for one kind, or for every kind. Returns how many entries were removed. */
export async function removeCategory(
  db: Db,
  guildId: string,
  categoryId: string,
  kind?: CategoryKind,
): Promise<number> {
  const removed = await db
    .delete(guildCategory)
    .where(
      and(
        eq(guildCategory.guildId, guildId),
        eq(guildCategory.categoryId, categoryId),
        kind ? eq(guildCategory.kind, kind) : undefined,
      ),
    )
    .returning({ id: guildCategory.id });
  return removed.length;
}
