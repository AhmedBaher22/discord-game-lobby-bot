import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { snowflake } from '../columns.js';
import { guildSettings } from './guild.js';

/** Where a mode's base party size came from, best first. */
export const sizeSourceEnum = pgEnum('size_source', [
  'curated',
  'igdb_coop',
  'igdb_total',
  'estimated',
  'custom',
]);
export const aliasSourceEnum = pgEnum('alias_source', ['igdb', 'curated']);
export const importKindEnum = pgEnum('catalog_import_kind', ['full', 'incremental', 'curated']);
export const importStatusEnum = pgEnum('catalog_import_status', ['running', 'ok', 'failed']);

const now = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const game = pgTable(
  'game',
  {
    id: serial('id').primaryKey(),
    igdbId: integer('igdb_id'),
    // Set only for a server's own games, which no other server can see.
    guildId: snowflake('guild_id').references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug'),
    searchName: text('search_name').notNull(),
    coverImageId: text('cover_image_id'),
    releaseYear: integer('release_year'),
    popularity: real('popularity').notNull().default(0),
    steamAppId: integer('steam_app_id'),
    // IGDB's raw numbers, kept so a person checking sizes can see what IGDB claims.
    igdbOnlineMax: integer('igdb_online_max'),
    igdbCoopMax: integer('igdb_coop_max'),
    hasIngameVoice: boolean('has_ingame_voice').notNull().default(false),
    curated: boolean('curated').notNull().default(false),
    igdbUpdatedAt: timestamp('igdb_updated_at', { withTimezone: true }),
    createdAt: now('created_at'),
    updatedAt: now('updated_at').$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('game_igdb_id_uq').on(t.igdbId),
    uniqueIndex('game_guild_search_name_uq')
      .on(t.guildId, t.searchName)
      .where(sql`${t.guildId} IS NOT NULL`),
    index('game_search_trgm').using('gin', t.searchName.op('gin_trgm_ops')),
    index('game_search_prefix').on(t.searchName.op('text_pattern_ops')),
    // Hand-checked first, then most played: lets empty and short searches read the top games in order.
    index('game_rank_idx').on(t.curated.desc(), t.popularity.desc()),
    index('game_guild_idx').on(t.guildId),
    index('game_slug_idx').on(t.slug),
    check('game_origin', sql`${t.igdbId} IS NULL OR ${t.guildId} IS NULL`),
  ],
);

export const gameAlias = pgTable(
  'game_alias',
  {
    gameId: integer('game_id')
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    alias: text('alias').notNull(),
    searchAlias: text('search_alias').notNull(),
    source: aliasSourceEnum('source').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.searchAlias] }),
    index('game_alias_search_trgm').using('gin', t.searchAlias.op('gin_trgm_ops')),
    index('game_alias_search_prefix').on(t.searchAlias.op('text_pattern_ops')),
  ],
);

export const gameMode = pgTable(
  'game_mode',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // NULL means nothing is known, so the server's squad cap is used and shown as an estimate.
    partySize: integer('party_size'),
    sizeSource: sizeSourceEnum('size_source').notNull(),
    capExempt: boolean('cap_exempt').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    uniqueIndex('game_mode_game_name_uq').on(t.gameId, sql`lower(${t.name})`),
    check(
      'game_mode_party_size_range',
      sql`${t.partySize} IS NULL OR ${t.partySize} BETWEEN 2 AND 99`,
    ),
  ],
);

export const guildModeOverride = pgTable(
  'guild_mode_override',
  {
    guildId: snowflake('guild_id')
      .notNull()
      .references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    gameModeId: integer('game_mode_id')
      .notNull()
      .references(() => gameMode.id, { onDelete: 'cascade' }),
    partySize: integer('party_size').notNull(),
    updatedBy: snowflake('updated_by').notNull(),
    updatedAt: now('updated_at').$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.guildId, t.gameModeId] }),
    check('guild_mode_override_size_range', sql`${t.partySize} BETWEEN 2 AND 99`),
  ],
);

export const catalogImportRun = pgTable('catalog_import_run', {
  id: serial('id').primaryKey(),
  kind: importKindEnum('kind').notNull(),
  status: importStatusEnum('status').notNull().default('running'),
  startedAt: now('started_at'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  gamesUpserted: integer('games_upserted').notNull().default(0),
  gamesLinked: integer('games_linked').notNull().default(0),
  error: text('error'),
});

export type Game = typeof game.$inferSelect;
export type GameMode = typeof gameMode.$inferSelect;
export type SizeSource = (typeof sizeSourceEnum.enumValues)[number];
export type ImportKind = (typeof importKindEnum.enumValues)[number];
