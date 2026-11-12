import { and, desc, eq, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { catalogImportRun, game, gameAlias, type ImportKind } from '../../db/schema/index.js';
import { linkCuratedGames } from '../../domain/catalog/curated.js';
import { normalizeName } from '../../domain/catalog/normalize.js';
import type { Logger } from '../../logger.js';
import type { IgdbClient } from './client.js';
import {
  fetchGamePage,
  fetchPopularity,
  loadLookups,
  mapIgdbGame,
  PAGE_SIZE,
  type ImportedGame,
} from './catalog-source.js';

/** A run still "running" after this long crashed; it no longer blocks new runs. */
const STALE_RUN_MS = 2 * 60 * 60 * 1000;

export interface ImportSummary {
  kind: ImportKind;
  gamesUpserted: number;
  gamesLinked: number;
  unlinkedCurated: string[];
  popularityScored: number;
  durationMs: number;
  warnings: string[];
}

export class ImportAlreadyRunningError extends Error {
  override name = 'ImportAlreadyRunningError';
}

async function storePage(db: Db, page: ImportedGame[]): Promise<void> {
  await db.transaction(async (tx) => {
    // Hand-checked games keep their own name; IGDB only refreshes what it alone knows.
    const keepIfCurated = (column: string) =>
      sql.raw(`CASE WHEN game.curated THEN game.${column} ELSE EXCLUDED.${column} END`);
    const rows = await tx
      .insert(game)
      .values(
        page.map((g) => ({
          igdbId: g.igdbId,
          name: g.name,
          slug: g.slug,
          searchName: g.searchName,
          coverImageId: g.coverImageId,
          releaseYear: g.releaseYear,
          steamAppId: g.steamAppId,
          igdbOnlineMax: g.onlineMax,
          igdbCoopMax: g.coopMax,
          igdbUpdatedAt: g.updatedAt,
        })),
      )
      .onConflictDoUpdate({
        target: game.igdbId,
        set: {
          name: keepIfCurated('name'),
          searchName: keepIfCurated('search_name'),
          slug: sql`EXCLUDED.slug`,
          coverImageId: sql`EXCLUDED.cover_image_id`,
          releaseYear: sql`EXCLUDED.release_year`,
          steamAppId: sql`EXCLUDED.steam_app_id`,
          igdbOnlineMax: sql`EXCLUDED.igdb_online_max`,
          igdbCoopMax: sql`EXCLUDED.igdb_coop_max`,
          igdbUpdatedAt: sql`EXCLUDED.igdb_updated_at`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ id: game.id, igdbId: game.igdbId, curated: game.curated });

    const byIgdb = new Map(page.map((g) => [g.igdbId, g]));
    const uncurated = rows.filter((row) => !row.curated && row.igdbId !== null);

    // One "Standard" mode with IGDB's estimate. The mode's ID is kept across imports, so server
    // overrides on it survive; a curated mode with the same name is never touched.
    if (uncurated.length > 0) {
      await tx.execute(sql`
        INSERT INTO game_mode (game_id, name, party_size, size_source, is_default, position)
        VALUES ${sql.join(
          uncurated.map((row) => {
            const estimate = (byIgdb.get(row.igdbId as number) as ImportedGame).estimate;
            return sql`(${row.id}, 'Standard', ${estimate.partySize}, ${estimate.sizeSource}, true, 0)`;
          }),
          sql`, `,
        )}
        ON CONFLICT (game_id, lower(name)) DO UPDATE SET
          party_size = EXCLUDED.party_size, size_source = EXCLUDED.size_source
        WHERE game_mode.size_source <> 'curated'`);
    }

    const gameIds = rows.map((row) => row.id);
    await tx
      .delete(gameAlias)
      .where(and(inArray(gameAlias.gameId, gameIds), eq(gameAlias.source, 'igdb')));
    const aliases = rows.flatMap((row) =>
      (byIgdb.get(row.igdbId as number)?.aliases ?? []).map((alias) => ({
        gameId: row.id,
        alias,
        searchAlias: normalizeName(alias),
        source: 'igdb' as const,
      })),
    );
    if (aliases.length > 0) await tx.insert(gameAlias).values(aliases).onConflictDoNothing();
  });
}

async function storePopularity(db: Db, scores: Map<number, number>): Promise<void> {
  const entries = [...scores];
  await db.transaction(async (tx) => {
    await tx
      .update(game)
      .set({ popularity: 0 })
      .where(and(isNotNull(game.igdbId), ne(game.popularity, 0)));
    for (let i = 0; i < entries.length; i += 1000) {
      const chunk = entries.slice(i, i + 1000);
      await tx.execute(sql`
        UPDATE game SET popularity = v.score
        FROM (VALUES ${sql.join(
          chunk.map(([igdbId, score]) => sql`(${igdbId}::int, ${score}::real)`),
          sql`, `,
        )}) AS v(igdb_id, score)
        WHERE game.igdb_id = v.igdb_id`);
    }
  });
}

/** Marks crashed runs as failed and refuses to start while a real one is running. */
async function claimRun(db: Db, kind: ImportKind): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('catalog_import'))`);
    await tx
      .update(catalogImportRun)
      .set({
        status: 'failed',
        finishedAt: new Date(),
        error: 'Abandoned: the process stopped mid-run',
      })
      .where(
        and(
          eq(catalogImportRun.status, 'running'),
          lt(catalogImportRun.startedAt, new Date(Date.now() - STALE_RUN_MS)),
        ),
      );
    const [active] = await tx
      .select({ id: catalogImportRun.id })
      .from(catalogImportRun)
      .where(
        and(
          eq(catalogImportRun.status, 'running'),
          inArray(catalogImportRun.kind, ['full', 'incremental']),
        ),
      );
    if (active)
      throw new ImportAlreadyRunningError(`Catalog import ${active.id} is already running.`);
    const [run] = await tx
      .insert(catalogImportRun)
      .values({ kind })
      .returning({ id: catalogImportRun.id });
    if (!run) throw new Error('Could not record the import run');
    return run.id;
  });
}

/** When the last successful IGDB import started; an incremental run fetches changes since then. */
async function lastImportStart(db: Db): Promise<Date | undefined> {
  const [row] = await db
    .select({ startedAt: catalogImportRun.startedAt })
    .from(catalogImportRun)
    .where(
      and(
        eq(catalogImportRun.status, 'ok'),
        inArray(catalogImportRun.kind, ['full', 'incremental']),
      ),
    )
    .orderBy(desc(catalogImportRun.startedAt))
    .limit(1);
  return row?.startedAt;
}

export interface ImportOptions {
  db: Db;
  igdb: IgdbClient;
  logger: Logger;
  /** Incremental becomes full when no earlier import succeeded. */
  kind: 'full' | 'incremental';
}

/**
 * Pulls multiplayer games from IGDB page by page, then refreshes popularity. Safe to repeat:
 * a second run with no IGDB changes changes nothing, and hand-checked sizes are never touched.
 */
export async function runCatalogImport({
  db,
  igdb,
  logger,
  kind,
}: ImportOptions): Promise<ImportSummary> {
  const started = Date.now();
  const since = kind === 'incremental' ? await lastImportStart(db) : undefined;
  const effectiveKind: ImportKind = since ? 'incremental' : 'full';
  const runId = await claimRun(db, effectiveKind);
  const log = logger.child({ runId, kind: effectiveKind });
  let upserted = 0;

  try {
    const lookups = await loadLookups(igdb);
    for (const warning of lookups.warnings) log.warn(warning);
    log.info({ since }, 'Catalog import started');

    for (let afterId = 0; ;) {
      const raw = await fetchGamePage(igdb, lookups, afterId, since);
      if (raw.length === 0) break;
      const page = raw.map((g) => mapIgdbGame(g, lookups.steamSourceId));
      await storePage(db, page);
      upserted += page.length;
      afterId = raw[raw.length - 1]?.id ?? afterId;
      await db
        .update(catalogImportRun)
        .set({ gamesUpserted: upserted })
        .where(eq(catalogImportRun.id, runId));
      log.debug({ upserted, afterId }, 'Catalog page stored');
      if (raw.length < PAGE_SIZE) break;
    }

    const scores = await fetchPopularity(igdb);
    await storePopularity(db, scores);
    const links = await linkCuratedGames(db);
    if (links.unlinked.length > 0) {
      log.warn(
        { unlinked: links.unlinked },
        'Hand-checked games with no IGDB match; pin them with igdb_id or igdb_slug in curated.csv',
      );
    }

    await db
      .update(catalogImportRun)
      .set({
        status: 'ok',
        finishedAt: new Date(),
        gamesUpserted: upserted,
        gamesLinked: links.linked,
      })
      .where(eq(catalogImportRun.id, runId));
    const summary: ImportSummary = {
      kind: effectiveKind,
      gamesUpserted: upserted,
      gamesLinked: links.linked,
      unlinkedCurated: links.unlinked,
      popularityScored: scores.size,
      durationMs: Date.now() - started,
      warnings: lookups.warnings,
    };
    log.info(summary, 'Catalog import finished');
    return summary;
  } catch (error) {
    await db
      .update(catalogImportRun)
      .set({
        status: 'failed',
        finishedAt: new Date(),
        gamesUpserted: upserted,
        error: String(error).slice(0, 1000),
      })
      .where(eq(catalogImportRun.id, runId));
    throw error;
  }
}
