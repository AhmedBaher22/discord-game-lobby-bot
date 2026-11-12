import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { catalogImportRun, game, gameAlias, gameMode } from '../../db/schema/index.js';
import { normalizeName, slugify } from './normalize.js';
import { MAX_PARTY_SIZE, MIN_PARTY_SIZE } from './party-size.js';
import { MAX_MODES_PER_GAME } from './games.js';

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^﻿/, '');
  for (let i = 0; i < input.length; i += 1) {
    const char = input.charAt(i);
    if (quoted) {
      if (char === '"' && input.charAt(i + 1) === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input.charAt(i + 1) === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Quotes a field only when it needs it. */
export function toCsvField(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const CURATED_COLUMNS = [
  'game',
  'igdb_slug',
  'igdb_id',
  'mode',
  'party_size',
  'default',
  'cap_exempt',
  'ingame_voice',
  'aliases',
  'verified',
  'notes',
] as const;

export interface CuratedMode {
  name: string;
  partySize: number;
  isDefault: boolean;
  capExempt: boolean;
}

export interface CuratedGame {
  name: string;
  igdbSlug: string | undefined;
  igdbId: number | undefined;
  ingameVoice: boolean;
  verified: boolean;
  aliases: string[];
  notes: string;
  modes: CuratedMode[];
  /** The CSV line of the game's first row, for error messages. */
  line: number;
}

const yes = new Set(['yes', 'true', 'y', '1']);
const no = new Set(['no', 'false', 'n', '0', '']);

/**
 * Checks the hand-checked list and groups its rows by game. Game-level columns may be left blank
 * on a game's later rows; if filled, they must match. Every problem is reported with its line.
 */
export function validateCurated(text: string): { games: CuratedGame[]; errors: string[] } {
  const errors: string[] = [];
  const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ''));
  const [header, ...body] = rows;
  if (!header || header.map((h) => h.trim()).join(',') !== CURATED_COLUMNS.join(',')) {
    return {
      games: [],
      errors: [`Line 1: the header must be exactly: ${CURATED_COLUMNS.join(',')}`],
    };
  }

  const games = new Map<string, CuratedGame>();
  body.forEach((cells, index) => {
    const line = index + 2;
    const fail = (message: string) => errors.push(`Line ${line}: ${message}`);
    if (cells.length !== CURATED_COLUMNS.length) {
      fail(`expected ${CURATED_COLUMNS.length} columns, found ${cells.length}`);
      return;
    }
    const cell = Object.fromEntries(
      CURATED_COLUMNS.map((name, i) => [name, (cells[i] ?? '').trim()]),
    ) as Record<(typeof CURATED_COLUMNS)[number], string>;
    const flag = (
      name: 'default' | 'cap_exempt' | 'ingame_voice' | 'verified',
    ): boolean | undefined => {
      const value = cell[name].toLowerCase();
      if (yes.has(value)) return true;
      if (no.has(value)) return false;
      fail(`${name} must be yes or no, not "${cell[name]}"`);
      return undefined;
    };

    if (normalizeName(cell.game) === '') return fail('game is empty');
    if (normalizeName(cell.mode) === '') return fail('mode is empty');
    const size = Number(cell.party_size);
    if (!Number.isInteger(size) || size < MIN_PARTY_SIZE || size > MAX_PARTY_SIZE) {
      return fail(`party_size must be a whole number from ${MIN_PARTY_SIZE} to ${MAX_PARTY_SIZE}`);
    }
    let igdbId: number | undefined;
    if (cell.igdb_id !== '') {
      igdbId = Number(cell.igdb_id);
      if (!Number.isInteger(igdbId) || igdbId <= 0)
        return fail('igdb_id must be a positive number');
    }
    if (cell.igdb_slug !== '' && !/^[a-z0-9]+(-[a-z0-9]+)*(--\d+)?$/.test(cell.igdb_slug)) {
      return fail(`igdb_slug "${cell.igdb_slug}" is not a valid slug`);
    }
    const isDefault = flag('default');
    const capExempt = flag('cap_exempt');
    const ingameVoice = flag('ingame_voice');
    const verified = flag('verified');
    if ([isDefault, capExempt, ingameVoice, verified].includes(undefined)) return;

    const key = normalizeName(cell.game);
    const existing = games.get(key);
    const aliases = cell.aliases
      .split('|')
      .map((alias) => alias.trim())
      .filter((alias) => normalizeName(alias) !== '');
    if (!existing) {
      games.set(key, {
        name: cell.game,
        igdbSlug: cell.igdb_slug || undefined,
        igdbId,
        ingameVoice: ingameVoice === true,
        verified: verified === true,
        aliases,
        notes: cell.notes,
        line,
        modes: [],
      });
    } else {
      const conflict = (name: string, a: unknown, b: unknown, filled: boolean) => {
        if (filled && a !== b)
          fail(`${name} differs from line ${existing.line} for ${existing.name}`);
      };
      conflict('igdb_slug', cell.igdb_slug, existing.igdbSlug, cell.igdb_slug !== '');
      conflict('igdb_id', igdbId, existing.igdbId, igdbId !== undefined);
      conflict('ingame_voice', ingameVoice, existing.ingameVoice, cell.ingame_voice !== '');
      conflict('verified', verified, existing.verified, cell.verified !== '');
      if (aliases.length > 0) existing.aliases.push(...aliases);
    }
    const target = games.get(key);
    if (!target) return;
    if (target.modes.some((mode) => normalizeName(mode.name) === normalizeName(cell.mode))) {
      return fail(`${target.name} already has a mode called "${cell.mode}"`);
    }
    target.modes.push({
      name: cell.mode,
      partySize: size,
      isDefault: isDefault === true,
      capExempt: capExempt === true,
    });
  });

  const slugs = new Map<string, string>();
  const ids = new Map<number, string>();
  for (const entry of games.values()) {
    const at = `Line ${entry.line}`;
    if (entry.modes.length > MAX_MODES_PER_GAME) {
      errors.push(`${at}: ${entry.name} has more than ${MAX_MODES_PER_GAME} modes`);
    }
    const defaults = entry.modes.filter((mode) => mode.isDefault).length;
    if (defaults === 0 && entry.modes.length === 1 && entry.modes[0])
      entry.modes[0].isDefault = true;
    else if (defaults !== 1)
      errors.push(`${at}: ${entry.name} needs exactly one default mode, found ${defaults}`);
    if (entry.igdbSlug) {
      const other = slugs.get(entry.igdbSlug);
      if (other) errors.push(`${at}: igdb_slug ${entry.igdbSlug} is also used by ${other}`);
      slugs.set(entry.igdbSlug, entry.name);
    }
    if (entry.igdbId !== undefined) {
      const other = ids.get(entry.igdbId);
      if (other) errors.push(`${at}: igdb_id ${entry.igdbId} is also used by ${other}`);
      ids.set(entry.igdbId, entry.name);
    }
    entry.aliases = [...new Map(entry.aliases.map((a) => [normalizeName(a), a])).values()];
  }
  return { games: [...games.values()], errors };
}

export interface CuratedSummary {
  created: number;
  updated: number;
  uncurated: number;
}

/**
 * Applies the hand-checked list in one transaction. Each game is found by IGDB ID, then IGDB slug,
 * then exact name among shared games, and created if absent, so the catalog works without IGDB.
 * Its modes are replaced by the list's; a server override on a mode the list drops goes with it.
 * Games no longer in the list stop being curated but keep their modes.
 */
export async function applyCurated(db: Db, games: readonly CuratedGame[]): Promise<CuratedSummary> {
  const summary: CuratedSummary = { created: 0, updated: 0, uncurated: 0 };
  await db.transaction(async (tx) => {
    const [run] = await tx.insert(catalogImportRun).values({ kind: 'curated' }).returning();
    const keptIds: number[] = [];

    for (const entry of games) {
      const searchName = normalizeName(entry.name);
      const slug = entry.igdbSlug ?? slugify(entry.name);
      const candidates = await tx
        .select({
          id: game.id,
          igdbId: game.igdbId,
          slug: game.slug,
          searchName: game.searchName,
          popularity: game.popularity,
        })
        .from(game)
        .where(
          and(
            isNull(game.guildId),
            sql`(${entry.igdbId === undefined ? sql`false` : sql`${game.igdbId} = ${entry.igdbId}`}
              OR ${game.slug} = ${slug} OR ${game.searchName} = ${searchName})`,
            keptIds.length > 0 ? notInArray(game.id, keptIds) : undefined,
          ),
        );
      const rank = (c: (typeof candidates)[number]) =>
        (entry.igdbId !== undefined && c.igdbId === entry.igdbId ? 4 : 0) +
        (c.slug === slug ? 2 : 0) +
        (c.searchName === searchName ? 1 : 0);
      const match = candidates.sort((a, b) => rank(b) - rank(a) || b.popularity - a.popularity)[0];

      let gameId: number;
      const values = {
        name: entry.name,
        searchName,
        hasIngameVoice: entry.ingameVoice,
        curated: true,
      };
      if (match) {
        gameId = match.id;
        await tx
          .update(game)
          .set({
            ...values,
            // Pin an IGDB link only when the list states it; never overwrite a link with a guess.
            ...(entry.igdbId !== undefined && { igdbId: entry.igdbId }),
            slug: match.slug ?? slug,
          })
          .where(eq(game.id, gameId));
        summary.updated += 1;
      } else {
        const [created] = await tx
          .insert(game)
          .values({ ...values, slug, igdbId: entry.igdbId })
          .returning({ id: game.id });
        if (!created) throw new Error(`Could not create ${entry.name}`);
        gameId = created.id;
        summary.created += 1;
      }
      keptIds.push(gameId);

      const names = entry.modes.map((mode) => mode.name.toLowerCase());
      await tx
        .delete(gameMode)
        .where(and(eq(gameMode.gameId, gameId), notInArray(sql`lower(${gameMode.name})`, names)));
      for (const [position, mode] of entry.modes.entries()) {
        await tx.execute(sql`
          INSERT INTO game_mode (game_id, name, party_size, size_source, cap_exempt, is_default, position)
          VALUES (${gameId}, ${mode.name}, ${mode.partySize}, 'curated', ${mode.capExempt}, ${mode.isDefault}, ${position})
          ON CONFLICT (game_id, lower(name)) DO UPDATE SET name = EXCLUDED.name,
            party_size = EXCLUDED.party_size, size_source = 'curated', cap_exempt = EXCLUDED.cap_exempt,
            is_default = EXCLUDED.is_default, position = EXCLUDED.position`);
      }

      await tx
        .delete(gameAlias)
        .where(and(eq(gameAlias.gameId, gameId), eq(gameAlias.source, 'curated')));
      if (entry.aliases.length > 0) {
        await tx
          .insert(gameAlias)
          .values(
            entry.aliases.map((alias) => ({
              gameId,
              alias,
              searchAlias: normalizeName(alias),
              source: 'curated' as const,
            })),
          )
          .onConflictDoUpdate({
            target: [gameAlias.gameId, gameAlias.searchAlias],
            set: { alias: sql`EXCLUDED.alias`, source: 'curated' },
          });
      }
    }

    const dropped = await tx
      .update(game)
      .set({ curated: false })
      .where(
        and(eq(game.curated, true), keptIds.length > 0 ? notInArray(game.id, keptIds) : undefined),
      )
      .returning({ id: game.id });
    summary.uncurated = dropped.length;

    if (run) {
      await tx
        .update(catalogImportRun)
        .set({
          status: 'ok',
          finishedAt: new Date(),
          gamesUpserted: summary.created + summary.updated,
        })
        .where(eq(catalogImportRun.id, run.id));
    }
  });
  return summary;
}

export interface LinkSummary {
  linked: number;
  /** Hand-checked games no IGDB game matched; pin them with igdb_id or igdb_slug in the list. */
  unlinked: string[];
}

/**
 * Links hand-checked games added before IGDB knew them. After an import, each unlinked curated game
 * takes the IGDB game with the same slug, or else the same name, preferring the most popular. That
 * imported duplicate is merged in: the curated row gains its IGDB data and the duplicate is deleted.
 * Aliases are not used: "overwatch" is an alias of Overwatch 2 but also the name of the 2016 game.
 */
export async function linkCuratedGames(db: Db): Promise<LinkSummary> {
  return db.transaction(async (tx) => {
    const curated = await tx
      .select({ id: game.id, name: game.name, slug: game.slug, searchName: game.searchName })
      .from(game)
      .where(and(eq(game.curated, true), isNull(game.igdbId), isNull(game.guildId)));
    const summary: LinkSummary = { linked: 0, unlinked: [] };
    for (const target of curated) {
      const [match] = await tx
        .select()
        .from(game)
        .where(
          and(
            eq(game.curated, false),
            isNull(game.guildId),
            sql`${game.igdbId} IS NOT NULL`,
            sql`(${game.slug} = ${target.slug} OR ${game.searchName} = ${target.searchName})`,
          ),
        )
        .orderBy(sql`(${game.slug} = ${target.slug}) DESC`, sql`${game.popularity} DESC`)
        .limit(1);
      if (!match) {
        summary.unlinked.push(target.name);
        continue;
      }
      await tx
        .update(gameAlias)
        .set({ gameId: target.id })
        .where(
          and(
            eq(gameAlias.gameId, match.id),
            eq(gameAlias.source, 'igdb'),
            sql`${gameAlias.searchAlias} NOT IN (SELECT search_alias FROM game_alias WHERE game_id = ${target.id})`,
          ),
        );
      await tx.delete(game).where(eq(game.id, match.id));
      await tx
        .update(game)
        .set({
          igdbId: match.igdbId,
          slug: match.slug,
          coverImageId: match.coverImageId,
          releaseYear: match.releaseYear,
          popularity: match.popularity,
          steamAppId: match.steamAppId,
          igdbOnlineMax: match.igdbOnlineMax,
          igdbCoopMax: match.igdbCoopMax,
          igdbUpdatedAt: match.igdbUpdatedAt,
        })
        .where(eq(game.id, target.id));
      summary.linked += 1;
    }
    return summary;
  });
}
