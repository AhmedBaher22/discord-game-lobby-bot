import { and, asc, count, eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { anySnowflake } from '../../db/sql.js';
import { userRelation, type RelationKind } from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';

export const MAX_RELATIONS = 1_000;

/**
 * Ignore and block work in both directions, whoever set them:
 * - both: no notices either way, never matched or sorted together, skipped by targeted invites;
 * - block also: can't share a lobby, party or group, or invite each other.
 * The other person is never told. Every feature asks this module, never the table.
 */
export type Relation = RelationKind | 'none';

/** Sets or replaces the entry. Returns false if it was already exactly this. */
export async function setRelation(
  db: Db,
  userId: string,
  targetId: string,
  kind: RelationKind,
): Promise<boolean> {
  if (userId === targetId) throw new UserFacingError(`You can't ${kind} yourself.`);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ kind: userRelation.kind })
      .from(userRelation)
      .where(and(eq(userRelation.userId, userId), eq(userRelation.targetId, targetId)))
      .for('update');
    if (existing?.kind === kind) return false;
    if (!existing) {
      const [{ total } = { total: 0 }] = await tx
        .select({ total: count() })
        .from(userRelation)
        .where(eq(userRelation.userId, userId));
      if (total >= MAX_RELATIONS) {
        throw new UserFacingError(
          `You already have ${MAX_RELATIONS} ignored or blocked people. Remove some first.`,
        );
      }
    }
    await tx
      .insert(userRelation)
      .values({ userId, targetId, kind })
      .onConflictDoUpdate({
        target: [userRelation.userId, userRelation.targetId],
        set: { kind, createdAt: new Date() },
      });
    return true;
  });
}

/** Removes your entries for these people, of one kind or any. Returns how many were removed. */
export async function removeRelations(
  db: Db,
  userId: string,
  targetIds: readonly string[],
  kind?: RelationKind,
): Promise<number> {
  if (targetIds.length === 0) return 0;
  const removed = await db
    .delete(userRelation)
    .where(
      and(
        eq(userRelation.userId, userId),
        inArray(userRelation.targetId, [...targetIds]),
        kind ? eq(userRelation.kind, kind) : undefined,
      ),
    )
    .returning({ targetId: userRelation.targetId });
  return removed.length;
}

export interface RelationEntry {
  targetId: string;
  kind: RelationKind;
  createdAt: Date;
}

/** Only the entries this person set. Who set one against them is never revealed. */
export async function listRelations(
  db: Db,
  userId: string,
  kind?: RelationKind,
): Promise<RelationEntry[]> {
  return db
    .select({
      targetId: userRelation.targetId,
      kind: userRelation.kind,
      createdAt: userRelation.createdAt,
    })
    .from(userRelation)
    .where(and(eq(userRelation.userId, userId), kind ? eq(userRelation.kind, kind) : undefined))
    .orderBy(asc(userRelation.createdAt), asc(userRelation.targetId));
}

const stronger = (a: Relation, b: Relation): Relation =>
  a === 'block' || b === 'block' ? 'block' : a === 'ignore' || b === 'ignore' ? 'ignore' : 'none';

/** The strongest entry between two people, in either direction. */
export async function relationBetween(db: Db, a: string, b: string): Promise<Relation> {
  if (a === b) return 'none';
  const rows = await db
    .select({ kind: userRelation.kind })
    .from(userRelation)
    .where(
      or(
        and(eq(userRelation.userId, a), eq(userRelation.targetId, b)),
        and(eq(userRelation.userId, b), eq(userRelation.targetId, a)),
      ),
    );
  return rows.reduce<Relation>((best, row) => stronger(best, row.kind), 'none');
}

/** Everyone among the candidates with any entry with this person, either direction. */
export async function excludedAmong(
  db: Db,
  userId: string,
  candidateIds: readonly string[],
): Promise<Map<string, RelationKind>> {
  const result = new Map<string, RelationKind>();
  if (candidateIds.length === 0) return result;
  const ids = [...new Set(candidateIds)];
  const rows = await db
    .select({
      userId: userRelation.userId,
      targetId: userRelation.targetId,
      kind: userRelation.kind,
    })
    .from(userRelation)
    .where(
      or(
        and(eq(userRelation.userId, userId), anySnowflake(userRelation.targetId, ids)),
        and(eq(userRelation.targetId, userId), anySnowflake(userRelation.userId, ids)),
      ),
    );
  for (const row of rows) {
    const other = row.userId === userId ? row.targetId : row.userId;
    result.set(other, stronger(result.get(other) ?? 'none', row.kind) as RelationKind);
  }
  return result;
}

/** Every pair with an entry inside a group of people, for sorting players into channels. */
export class RelationGraph {
  private readonly pairs = new Map<string, RelationKind>();

  add(a: string, b: string, kind: RelationKind): void {
    const key = RelationGraph.key(a, b);
    this.pairs.set(key, stronger(this.pairs.get(key) ?? 'none', kind) as RelationKind);
  }

  between(a: string, b: string): Relation {
    return this.pairs.get(RelationGraph.key(a, b)) ?? 'none';
  }

  /** True if the two must not be matched or notified about each other. */
  conflict(a: string, b: string): boolean {
    return this.between(a, b) !== 'none';
  }

  get size(): number {
    return this.pairs.size;
  }

  private static key(a: string, b: string): string {
    return a < b ? `${a}:${b}` : `${b}:${a}`;
  }
}

export async function relationGraph(db: Db, userIds: readonly string[]): Promise<RelationGraph> {
  const graph = new RelationGraph();
  const ids = [...new Set(userIds)];
  if (ids.length < 2) return graph;
  const rows = await db
    .select({
      userId: userRelation.userId,
      targetId: userRelation.targetId,
      kind: userRelation.kind,
    })
    .from(userRelation)
    .where(and(anySnowflake(userRelation.userId, ids), anySnowflake(userRelation.targetId, ids)));
  for (const row of rows) graph.add(row.userId, row.targetId, row.kind);
  return graph;
}
