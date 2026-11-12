import { z } from 'zod';
import { normalizeName } from '../../domain/catalog/normalize.js';
import { estimateFromIgdb } from '../../domain/catalog/party-size.js';
import type { SizeSource } from '../../db/schema/index.js';
import { IgdbError, type IgdbClient } from './client.js';

export const PAGE_SIZE = 500;
/** How deep each popularity list is read: enough to rank every game people search for. */
const POPULARITY_DEPTH = 5_000;

interface Wanted {
  label: string;
  /** Matched against IGDB's name after normalizing. */
  pattern: RegExp;
  required: boolean;
}

/** IGDB game modes that mean people play together. */
const MULTIPLAYER_MODES: Wanted[] = [
  { label: 'Multiplayer', pattern: /^multiplayer$/, required: true },
  { label: 'Co-operative', pattern: /^co ?operative$/, required: true },
  { label: 'MMO', pattern: /\bmmo\b|massively multiplayer/, required: false },
  { label: 'Battle Royale', pattern: /^battle royale$/, required: false },
];
/** Whole games, not editions, DLC, bundles, ports or mods. */
const GAME_TYPES: Wanted[] = [
  { label: 'Main game', pattern: /^main game$/, required: true },
  { label: 'Standalone expansion', pattern: /^standalone expansion$/, required: false },
  { label: 'Remake', pattern: /^remake$/, required: false },
  { label: 'Remaster', pattern: /^remaster$/, required: false },
  { label: 'Expanded game', pattern: /^expanded game$/, required: false },
];

const named = z.object({ id: z.number().int(), name: z.string() });
const gameTypeSchema = z.object({ id: z.number().int(), type: z.string() });
const popularityTypeSchema = z.object({ id: z.number().int(), name: z.string() });
const primitiveSchema = z.object({ game_id: z.number().int(), value: z.coerce.number() });

export const igdbGameSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  slug: z.string().optional(),
  updated_at: z.number().optional(),
  first_release_date: z.number().optional(),
  cover: z.object({ image_id: z.string().optional() }).optional(),
  alternative_names: z.array(z.object({ name: z.string().optional() })).optional(),
  multiplayer_modes: z
    .array(
      z.object({
        onlinemax: z.number().int().optional(),
        onlinecoopmax: z.number().int().optional(),
      }),
    )
    .optional(),
  external_games: z
    .array(
      z.object({ uid: z.string().optional(), external_game_source: z.number().int().optional() }),
    )
    .optional(),
});
export type IgdbGame = z.infer<typeof igdbGameSchema>;

/** A game ready to store: IGDB's data plus the party size estimate. */
export interface ImportedGame {
  igdbId: number;
  name: string;
  slug: string | null;
  searchName: string;
  coverImageId: string | null;
  releaseYear: number | null;
  steamAppId: number | null;
  onlineMax: number | null;
  coopMax: number | null;
  aliases: string[];
  updatedAt: Date | null;
  estimate: { partySize: number | null; sizeSource: SizeSource };
}

const largest = (values: Array<number | undefined>): number | null => {
  const known = values.filter((v): v is number => typeof v === 'number' && v > 0);
  return known.length === 0 ? null : Math.max(...known);
};

/** IGDB's multiplayer records are per platform; the largest figure across platforms is used. */
export function mapIgdbGame(raw: IgdbGame, steamSourceId: number | null): ImportedGame {
  const onlineMax = largest(raw.multiplayer_modes?.map((m) => m.onlinemax) ?? []);
  const coopMax = largest(raw.multiplayer_modes?.map((m) => m.onlinecoopmax) ?? []);
  const steam = raw.external_games?.find(
    (external) => steamSourceId !== null && external.external_game_source === steamSourceId,
  );
  const steamAppId = steam?.uid && /^\d{1,9}$/.test(steam.uid) ? Number(steam.uid) : null;
  const searchName = normalizeName(raw.name);
  const aliases = [
    ...new Map(
      (raw.alternative_names ?? [])
        .map((alt) => alt.name?.trim() ?? '')
        .filter((alias) => normalizeName(alias) !== '' && normalizeName(alias) !== searchName)
        .map((alias) => [normalizeName(alias), alias] as const),
    ).values(),
  ];
  return {
    igdbId: raw.id,
    name: raw.name.trim(),
    slug: raw.slug ?? null,
    searchName,
    coverImageId: raw.cover?.image_id ?? null,
    releaseYear: raw.first_release_date
      ? new Date(raw.first_release_date * 1000).getUTCFullYear()
      : null,
    steamAppId,
    onlineMax,
    coopMax,
    aliases,
    updatedAt: raw.updated_at ? new Date(raw.updated_at * 1000) : null,
    estimate: estimateFromIgdb({ onlineMax, coopMax }),
  };
}

export interface CatalogLookups {
  modeIds: number[];
  typeIds: number[];
  steamSourceId: number | null;
  /** Optional names IGDB didn't list; the import still runs without them. */
  warnings: string[];
}

export function matchIds(
  rows: Array<{ id: number; name: string }>,
  wanted: readonly Wanted[],
  what: string,
  warnings: string[],
): number[] {
  const ids: number[] = [];
  for (const item of wanted) {
    const found = rows.find((row) => item.pattern.test(normalizeName(row.name)));
    if (found) ids.push(found.id);
    else if (item.required) {
      throw new IgdbError(
        `IGDB no longer lists the ${what} "${item.label}" (found: ${rows.map((r) => r.name).join(', ')}).`,
      );
    } else warnings.push(`IGDB lists no ${what} "${item.label}"; those games are skipped.`);
  }
  return [...new Set(ids)];
}

/** IGDB moved enums into tables, so their IDs are looked up by name rather than hard-coded. */
export async function loadLookups(igdb: IgdbClient): Promise<CatalogLookups> {
  const [modes, types, sources] = await Promise.all([
    igdb.query('game_modes', 'fields id,name; limit 100;', named),
    igdb.query('game_types', 'fields id,type; limit 100;', gameTypeSchema),
    igdb.query('external_game_sources', 'fields id,name; limit 500;', named),
  ]);
  const warnings: string[] = [];
  const steam = sources.find((s) => normalizeName(s.name) === 'steam');
  if (!steam) warnings.push('IGDB lists no "Steam" source; Steam IDs are not stored.');
  return {
    modeIds: matchIds(modes, MULTIPLAYER_MODES, 'game mode', warnings),
    typeIds: matchIds(
      types.map((t) => ({ id: t.id, name: t.type })),
      GAME_TYPES,
      'game type',
      warnings,
    ),
    steamSourceId: steam?.id ?? null,
    warnings,
  };
}

const GAME_FIELDS = [
  'name',
  'slug',
  'updated_at',
  'first_release_date',
  'cover.image_id',
  'alternative_names.name',
  'multiplayer_modes.onlinemax',
  'multiplayer_modes.onlinecoopmax',
  'external_games.uid',
  'external_games.external_game_source',
].join(',');

/**
 * One page of multiplayer games after `afterId`, in ID order. `since` limits it to games IGDB
 * changed after that time. An empty page means the end.
 */
export async function fetchGamePage(
  igdb: IgdbClient,
  lookups: CatalogLookups,
  afterId: number,
  since?: Date,
): Promise<IgdbGame[]> {
  const filters = [
    `id > ${afterId}`,
    `game_modes = (${lookups.modeIds.join(',')})`,
    `game_type = (${lookups.typeIds.join(',')})`,
    'version_parent = null',
  ];
  if (since) filters.push(`updated_at > ${Math.floor(since.getTime() / 1000)}`);
  return igdb.query(
    'games',
    `fields ${GAME_FIELDS}; where ${filters.join(' & ')}; sort id asc; limit ${PAGE_SIZE};`,
    igdbGameSchema,
  );
}

/**
 * Popularity from 0 to 1 for the most-played games: Steam's 24-hour peak players and IGDB page
 * visits, each turned into a rank, keeping the better one. Ranks are used because the two
 * measures have very different scales. Fortnite isn't on Steam, so visits keep it ranked.
 */
export async function fetchPopularity(igdb: IgdbClient): Promise<Map<number, number>> {
  const types = await igdb.query(
    'popularity_types',
    'fields id,name; limit 100;',
    popularityTypeSchema,
  );
  const pick = (pattern: RegExp) => types.find((type) => pattern.test(type.name))?.id;
  const chosen = [pick(/peak players/i), pick(/^visits$/i)].filter(
    (id): id is number => id !== undefined,
  );
  if (chosen.length === 0) {
    throw new IgdbError(
      `IGDB lists no "Visits" or "Peak Players" popularity types (found: ${types.map((t) => t.name).join(', ')}).`,
    );
  }

  const scores = new Map<number, number>();
  for (const typeId of chosen) {
    for (let offset = 0; offset < POPULARITY_DEPTH; offset += PAGE_SIZE) {
      const page = await igdb.query(
        'popularity_primitives',
        `fields game_id,value; where popularity_type = ${typeId}; sort value desc; limit ${PAGE_SIZE}; offset ${offset};`,
        primitiveSchema,
      );
      page.forEach((row, index) => {
        const score = 1 - (offset + index) / POPULARITY_DEPTH;
        scores.set(row.game_id, Math.max(scores.get(row.game_id) ?? 0, score));
      });
      if (page.length < PAGE_SIZE) break;
    }
  }
  return scores;
}
