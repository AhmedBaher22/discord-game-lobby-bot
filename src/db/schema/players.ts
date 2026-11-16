import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { snowflake } from '../columns.js';
import { game } from './catalog.js';
import { guildSettings } from './guild.js';

/** Who may reach someone: anyone, only their friends (M6), or nobody. */
export const notifyScopeEnum = pgEnum('notify_scope', ['everyone', 'friends', 'nobody']);
/** While someone is playing: never notify, or only about lobbies for the game they're playing. */
export const whilePlayingEnum = pgEnum('while_playing', ['never', 'same_game']);
export const deliveryEnum = pgEnum('delivery', ['server_default', 'dm', 'channel']);
export const userGameSourceEnum = pgEnum('user_game_source', ['manual', 'presence', 'steam']);
export const relationKindEnum = pgEnum('relation_kind', ['ignore', 'block']);

const now = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

/** Created on first use with the defaults below. Global: the same settings on every server. */
export const userProfile = pgTable('user_profile', {
  userId: snowflake('user_id').primaryKey(),
  onlineScope: notifyScopeEnum('online_scope').notNull().default('everyone'),
  idleScope: notifyScopeEnum('idle_scope').notNull().default('friends'),
  whilePlaying: whilePlayingEnum('while_playing').notNull().default('never'),
  delivery: deliveryEnum('delivery').notNull().default('server_default'),
  autoAddPlayed: boolean('auto_add_played').notNull().default(false),
  pausedUntil: timestamp('paused_until', { withTimezone: true }),
  // Set by M5 when a DM bounces, so delivery can switch to a channel mention.
  dmFailedAt: timestamp('dm_failed_at', { withTimezone: true }),
  createdAt: now('created_at'),
  updatedAt: now('updated_at').$onUpdate(() => new Date()),
});

export const userGame = pgTable(
  'user_game',
  {
    userId: snowflake('user_id').notNull(),
    // A removed server game leaves every list with it.
    gameId: integer('game_id')
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    source: userGameSourceEnum('source').notNull().default('manual'),
    addedAt: now('added_at'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.gameId] }),
    // "Who plays this game", the first step of every notification.
    index('user_game_game_user_idx').on(t.gameId, t.userId),
  ],
);

/** Ignore and block. Private, global, and checked in both directions. */
export const userRelation = pgTable(
  'user_relation',
  {
    userId: snowflake('user_id').notNull(),
    targetId: snowflake('target_id').notNull(),
    kind: relationKindEnum('kind').notNull(),
    createdAt: now('created_at'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.targetId] }),
    index('user_relation_target_user_idx').on(t.targetId, t.userId),
    check('user_relation_not_self', sql`${t.userId} <> ${t.targetId}`),
  ],
);

/** Servers someone doesn't want notices from. Works without the server's "not playing" role. */
export const userGuildMute = pgTable(
  'user_guild_mute',
  {
    userId: snowflake('user_id').notNull(),
    guildId: snowflake('guild_id')
      .notNull()
      .references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    createdAt: now('created_at'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.guildId] }),
    index('user_guild_mute_guild_idx').on(t.guildId),
  ],
);

/** Game names Discord reported that match no catalog game. Deliberately holds no user IDs. */
export const unmatchedActivityName = pgTable('unmatched_activity_name', {
  searchName: text('search_name').primaryKey(),
  displayName: text('display_name').notNull(),
  seenCount: integer('seen_count').notNull().default(0),
  firstSeenAt: now('first_seen_at'),
  lastSeenAt: now('last_seen_at'),
});

export type UserProfile = typeof userProfile.$inferSelect;
export type NotifyScope = (typeof notifyScopeEnum.enumValues)[number];
export type WhilePlaying = (typeof whilePlayingEnum.enumValues)[number];
export type Delivery = (typeof deliveryEnum.enumValues)[number];
export type UserGameSource = (typeof userGameSourceEnum.enumValues)[number];
export type RelationKind = (typeof relationKindEnum.enumValues)[number];
