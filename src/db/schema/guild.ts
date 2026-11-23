import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { snowflake } from '../columns.js';

export const notifyViaEnum = pgEnum('notify_via', ['dm', 'channel']);
export const categoryKindEnum = pgEnum('category_kind', ['lobby', 'gamenight', 'hangout', 'watch']);

const now = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const guildSettings = pgTable(
  'guild_settings',
  {
    guildId: snowflake('guild_id').primaryKey(),
    lobbyChannelId: snowflake('lobby_channel_id'),
    notPlayingRoleId: snowflake('not_playing_role_id'),
    emptyVcTtlMin: integer('empty_vc_ttl_min').notNull().default(10),
    escalationMin: integer('escalation_min').notNull().default(6),
    // Minutes an unfilled lobby stays open before it expires.
    lobbyExpiryMin: integer('lobby_expiry_min').notNull().default(30),
    hangoutCap: integer('hangout_cap').notNull().default(7),
    maxSquadCap: integer('max_squad_cap').notNull().default(7),
    notifyVia: notifyViaEnum('notify_via').notNull().default('dm'),
    timezone: text('timezone').notNull().default('UTC'),
    joinedAt: now('joined_at'),
    // Set when the bot leaves. The row stays so settings return if the bot is re-added.
    leftAt: timestamp('left_at', { withTimezone: true }),
    createdAt: now('created_at'),
    updatedAt: now('updated_at').$onUpdate(() => new Date()),
  },
  (t) => [
    check('empty_vc_ttl_min_range', sql`${t.emptyVcTtlMin} BETWEEN 1 AND 60`),
    check('escalation_min_range', sql`${t.escalationMin} BETWEEN 1 AND 60`),
    check('lobby_expiry_min_range', sql`${t.lobbyExpiryMin} BETWEEN 5 AND 240`),
    check('hangout_cap_range', sql`${t.hangoutCap} BETWEEN 2 AND 99`),
    check('max_squad_cap_range', sql`${t.maxSquadCap} BETWEEN 2 AND 99`),
  ],
);

export const guildCategory = pgTable(
  'guild_category',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: snowflake('guild_id')
      .notNull()
      .references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    kind: categoryKindEnum('kind').notNull(),
    label: text('label').notNull(),
    categoryId: snowflake('category_id').notNull(),
    // Fill order when temporary channels overflow into the next category.
    position: integer('position').notNull().default(0),
  },
  (t) => [
    uniqueIndex('guild_category_guild_category_kind_uq').on(t.guildId, t.categoryId, t.kind),
    index('guild_category_guild_kind_idx').on(t.guildId, t.kind, t.position),
  ],
);

export type GuildSettings = typeof guildSettings.$inferSelect;
export type GuildCategory = typeof guildCategory.$inferSelect;
export type CategoryKind = (typeof categoryKindEnum.enumValues)[number];
export type NotifyVia = (typeof notifyViaEnum.enumValues)[number];
