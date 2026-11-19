import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { userProfile } from '../../db/schema/index.js';
import { ActivityMatcher, UnmatchedNames } from '../../domain/catalog/activity-match.js';

const MAX_SIGNATURES = 200_000;

/**
 * What the bot process keeps in memory for players. Nothing here is written anywhere: presence is
 * used live, as the privacy rules require.
 */
export class PlayerRuntime {
  readonly matcher: ActivityMatcher;
  readonly unmatched = new UnmatchedNames();
  /** People who turned on "add games I play". */
  readonly autoAdd = new Set<string>();
  /** Servers whose full member list has loaded, so roles and membership can be trusted. */
  readonly membersLoaded = new Set<string>();
  /** The last activity seen per person, because each shared server repeats the same update. */
  private readonly signatures = new Map<string, string>();

  constructor(private readonly db: Db) {
    this.matcher = new ActivityMatcher(db);
  }

  async loadAutoAdd(): Promise<number> {
    const rows = await this.db
      .select({ userId: userProfile.userId })
      .from(userProfile)
      .where(eq(userProfile.autoAddPlayed, true));
    this.autoAdd.clear();
    for (const row of rows) this.autoAdd.add(row.userId);
    return rows.length;
  }

  setAutoAdd(userId: string, on: boolean): void {
    if (on) this.autoAdd.add(userId);
    else this.autoAdd.delete(userId);
  }

  /** True when this is a change worth looking at; false for a repeat from another server. */
  noteSignature(userId: string, signature: string | null): boolean {
    if (signature === null) return this.signatures.delete(userId);
    if (this.signatures.get(userId) === signature) return false;
    if (this.signatures.size >= MAX_SIGNATURES) this.signatures.clear();
    this.signatures.set(userId, signature);
    return true;
  }

  /** After a data deletion: forget the person entirely. */
  forget(userId: string): void {
    this.autoAdd.delete(userId);
    this.signatures.delete(userId);
  }

  async flushUnmatched(): Promise<number> {
    return this.unmatched.flush(this.db);
  }
}
