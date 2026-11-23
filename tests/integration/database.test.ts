import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guildSettings } from '../../src/db/schema/index.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  addCategory,
  getGuildSettings,
  listCategories,
  markGuildJoined,
  markGuildLeft,
  removeCategory,
  syncGuilds,
  updateGuildSettings,
} from '../../src/domain/guild-settings/service.js';
import { UserFacingError } from '../../src/errors.js';
import { createEmptyDatabase, createTestDatabase, type TestDatabase } from './helpers.js';

const GUILD = '1234567890123456789';
const OTHER = '1234567890123456788';
const CATEGORY_A = '2234567890123456789';
const CATEGORY_B = '2234567890123456788';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.drop());

describe('migrations', () => {
  it('apply to an empty database and re-running changes nothing', async () => {
    const { url, drop } = await createEmptyDatabase();
    try {
      await runMigrations(url);
      const client = new Client({ connectionString: url });
      await client.connect();
      const count = () => client.query('SELECT count(*) FROM drizzle.__drizzle_migrations');
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
      );
      const before = (await count()).rows[0].count;
      await runMigrations(url);
      const after = (await count()).rows[0].count;
      await client.end();

      expect(tables.rows.map((r) => r.table_name)).toEqual([
        'catalog_import_run',
        'game',
        'game_alias',
        'game_mode',
        'guild_category',
        'guild_mode_override',
        'guild_settings',
        'lobby',
        'lobby_member',
        'temp_channel',
        'unmatched_activity_name',
        'user_game',
        'user_guild_mute',
        'user_profile',
        'user_relation',
      ]);
      expect(after).toBe(before);
    } finally {
      await drop();
    }
  });

  it('use bigint columns for Discord IDs', async () => {
    const { rows } = await database.pool.query(
      `SELECT data_type FROM information_schema.columns
       WHERE table_name = 'guild_settings' AND column_name = 'guild_id'`,
    );
    expect(rows[0].data_type).toBe('bigint');
  });
});

describe('Discord IDs', () => {
  it('survive the real pg driver unchanged, beyond JS number precision', async () => {
    const id = '9007199254740993123';
    await database.db.insert(guildSettings).values({ guildId: id }).onConflictDoNothing();
    const row = await getGuildSettings(database.db, id);
    expect(row.guildId).toBe(id);
    expect(typeof row.guildId).toBe('string');
  });
});

describe('database constraints', () => {
  it.each([
    ['empty_vc_ttl_min', 0],
    ['empty_vc_ttl_min', 61],
    ['escalation_min', 61],
    ['hangout_cap', 1],
    ['max_squad_cap', 100],
  ])('rejects %s = %i even if validation is bypassed', async (column, value) => {
    await expect(
      database.db.execute(
        sql`INSERT INTO guild_settings (guild_id, ${sql.identifier(column)}) VALUES (1, ${value})`,
      ),
    ).rejects.toThrow();
  });
});

describe('guild settings', () => {
  it('creates a row with the planned defaults', async () => {
    const row = await getGuildSettings(database.db, GUILD);
    expect(row).toMatchObject({
      emptyVcTtlMin: 10,
      escalationMin: 6,
      hangoutCap: 7,
      maxSquadCap: 7,
      notifyVia: 'dm',
      timezone: 'UTC',
      lobbyChannelId: null,
      leftAt: null,
    });
  });

  it('saves and reads changes, leaving other fields alone', async () => {
    await updateGuildSettings(database.db, GUILD, { emptyVcTtlMin: 20 });
    await updateGuildSettings(database.db, GUILD, { lobbyChannelId: CATEGORY_A });
    const row = await getGuildSettings(database.db, GUILD);
    expect(row.emptyVcTtlMin).toBe(20);
    expect(row.lobbyChannelId).toBe(CATEGORY_A);
    expect(row.hangoutCap).toBe(7);

    await updateGuildSettings(database.db, GUILD, { lobbyChannelId: null });
    expect((await getGuildSettings(database.db, GUILD)).lobbyChannelId).toBeNull();
  });

  it('updates updated_at on change', async () => {
    const before = await getGuildSettings(database.db, GUILD);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = await updateGuildSettings(database.db, GUILD, { hangoutCap: 5 });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    await updateGuildSettings(database.db, GUILD, { hangoutCap: 7 });
  });

  it('rejects bad values with a readable message and saves nothing', async () => {
    await expect(updateGuildSettings(database.db, GUILD, { hangoutCap: 500 })).rejects.toThrow(
      new UserFacingError('Hangout cap must be between 2 and 99'),
    );
    expect((await getGuildSettings(database.db, GUILD)).hangoutCap).toBe(7);
  });

  it('rejects an empty change', async () => {
    await expect(updateGuildSettings(database.db, GUILD, {})).rejects.toBeInstanceOf(
      UserFacingError,
    );
  });

  it('keeps settings when the bot leaves and returns', async () => {
    await updateGuildSettings(database.db, OTHER, { maxSquadCap: 8 });
    await markGuildLeft(database.db, OTHER);
    expect((await getGuildSettings(database.db, OTHER)).leftAt).toBeInstanceOf(Date);

    await markGuildJoined(database.db, OTHER);
    const row = await getGuildSettings(database.db, OTHER);
    expect(row.leftAt).toBeNull();
    expect(row.maxSquadCap).toBe(8);
  });

  it('syncs servers joined and left while offline', async () => {
    const joinedOffline = '3234567890123456789';
    const leftOffline = '3234567890123456788';
    await markGuildJoined(database.db, leftOffline);

    await syncGuilds(database.db, [GUILD, OTHER, joinedOffline]);

    expect((await getGuildSettings(database.db, joinedOffline)).leftAt).toBeNull();
    expect((await getGuildSettings(database.db, leftOffline)).leftAt).toBeInstanceOf(Date);
    expect((await getGuildSettings(database.db, GUILD)).leftAt).toBeNull();

    await syncGuilds(database.db, []);
    expect((await getGuildSettings(database.db, GUILD)).leftAt).toBeInstanceOf(Date);
    await syncGuilds(database.db, [GUILD, OTHER]);
  });
});

describe('categories', () => {
  const guild = '4234567890123456789';

  it('adds several categories per kind in fill order', async () => {
    await addCategory(database.db, guild, {
      kind: 'lobby',
      categoryId: CATEGORY_A,
      label: 'Games',
    });
    await addCategory(database.db, guild, {
      kind: 'lobby',
      categoryId: CATEGORY_B,
      label: 'Hobbies',
    });
    await addCategory(database.db, guild, {
      kind: 'watch',
      categoryId: CATEGORY_A,
      label: 'Movies',
    });

    const rows = await listCategories(database.db, guild);
    expect(rows.map((r) => [r.kind, r.label, r.position])).toEqual([
      ['lobby', 'Games', 0],
      ['lobby', 'Hobbies', 1],
      ['watch', 'Movies', 0],
    ]);
    expect(rows[0]?.categoryId).toBe(CATEGORY_A);
  });

  it('refuses a duplicate', async () => {
    await expect(
      addCategory(database.db, guild, { kind: 'lobby', categoryId: CATEGORY_A, label: 'Again' }),
    ).rejects.toThrow(/already set up/);
  });

  it('refuses a bad label', async () => {
    await expect(
      addCategory(database.db, guild, { kind: 'hangout', categoryId: CATEGORY_A, label: '  ' }),
    ).rejects.toThrow(/Label must not be empty/);
  });

  it('removes one kind or all kinds', async () => {
    expect(await removeCategory(database.db, guild, CATEGORY_A, 'watch')).toBe(1);
    expect((await listCategories(database.db, guild)).length).toBe(2);
    expect(await removeCategory(database.db, guild, CATEGORY_A)).toBe(1);
    expect(await removeCategory(database.db, guild, CATEGORY_A)).toBe(0);
  });

  it('are removed with the server row', async () => {
    await database.db.execute(sql`DELETE FROM guild_settings WHERE guild_id = ${guild}`);
    expect(await listCategories(database.db, guild)).toEqual([]);
  });
});
