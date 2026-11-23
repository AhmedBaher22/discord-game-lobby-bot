import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { snowflake } from '../columns.js';
import { game, gameMode } from './catalog.js';
import { guildSettings } from './guild.js';

/**
 * open: taking players. filled: every place taken. started: the host started early.
 * expired: nobody filled it in time. cancelled: the host cancelled, or everyone left.
 * failed: its channel couldn't be created (no usable category, server full, no permission).
 */
export const lobbyStatusEnum = pgEnum('lobby_status', [
  'open',
  'filled',
  'started',
  'expired',
  'cancelled',
  'failed',
]);
export const tempChannelKindEnum = pgEnum('temp_channel_kind', ['voice', 'text']);

const now = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const lobby = pgTable(
  'lobby',
  {
    id: serial('id').primaryKey(),
    guildId: snowflake('guild_id')
      .notNull()
      .references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    hostId: snowflake('host_id').notNull(),
    gameId: integer('game_id')
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    modeId: integer('mode_id').references(() => gameMode.id, { onDelete: 'set null' }),
    size: integer('size').notNull(),
    note: text('note'),
    status: lobbyStatusEnum('status').notNull().default('open'),
    postChannelId: snowflake('post_channel_id').notNull(),
    postMessageId: snowflake('post_message_id'),
    /** Why a failed lobby failed, in words an admin can act on. */
    failureReason: text('failure_reason'),
    createdAt: now('created_at'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** When it stopped taking players: filled, started, expired, cancelled or failed. */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** When the channel links went out. Null on a filled lobby means the work is still owed. */
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    // One open lobby per host per server.
    uniqueIndex('lobby_open_host_uq')
      .on(t.guildId, t.hostId)
      .where(sql`${t.status} = 'open'`),
    index('lobby_status_expires_idx').on(t.status, t.expiresAt),
    index('lobby_guild_status_idx').on(t.guildId, t.status),
    check('lobby_size_range', sql`${t.size} BETWEEN 2 AND 99`),
  ],
);

export const lobbyMember = pgTable(
  'lobby_member',
  {
    lobbyId: integer('lobby_id')
      .notNull()
      .references(() => lobby.id, { onDelete: 'cascade' }),
    userId: snowflake('user_id').notNull(),
    joinedAt: now('joined_at'),
  },
  (t) => [
    primaryKey({ columns: [t.lobbyId, t.userId] }),
    index('lobby_member_user_idx').on(t.userId),
  ],
);

/**
 * A channel the bot made and must delete. The head count is kept by the bot process from voice
 * states, because only the gateway knows who is in a channel; deletion jobs read it from here.
 */
export const tempChannel = pgTable(
  'temp_channel',
  {
    channelId: snowflake('channel_id').primaryKey(),
    guildId: snowflake('guild_id')
      .notNull()
      .references(() => guildSettings.guildId, { onDelete: 'cascade' }),
    lobbyId: integer('lobby_id').references(() => lobby.id, { onDelete: 'set null' }),
    kind: tempChannelKindEnum('kind').notNull(),
    name: text('name').notNull(),
    occupants: integer('occupants').notNull().default(0),
    hadMember: boolean('had_member').notNull().default(false),
    /** Text: the last message. Voice: the last time someone left. */
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    createdAt: now('created_at'),
  },
  (t) => [
    index('temp_channel_guild_idx').on(t.guildId),
    index('temp_channel_lobby_idx').on(t.lobbyId),
  ],
);

export type Lobby = typeof lobby.$inferSelect;
export type LobbyStatus = (typeof lobbyStatusEnum.enumValues)[number];
export type TempChannel = typeof tempChannel.$inferSelect;
export type TempChannelKind = (typeof tempChannelKindEnum.enumValues)[number];
