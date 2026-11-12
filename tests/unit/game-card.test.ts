import { describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import type { REST } from 'discord.js';
import { pino } from 'pino';
import type { Game } from '../../src/db/schema/index.js';
import { buildGameCard } from '../../src/discord/catalog/card.js';
import type { GameView, ModeView } from '../../src/domain/catalog/games.js';
import { pickMode } from '../../src/domain/catalog/games.js';
import { resolvePartySize } from '../../src/domain/catalog/party-size.js';
import { UserFacingError } from '../../src/errors.js';
import { ImportAlreadyRunningError } from '../../src/integrations/igdb/importer.js';
import { createJobHandlers } from '../../src/queue/handlers/index.js';
import { appEnvSchema, parseEnv } from '../../src/config/env.js';

const baseGame: Game = {
  id: 1,
  igdbId: 115,
  guildId: null,
  name: 'League of Legends',
  slug: 'league-of-legends',
  searchName: 'league of legends',
  coverImageId: 'co49wj',
  releaseYear: 2009,
  popularity: 1,
  steamAppId: null,
  igdbOnlineMax: 10,
  igdbCoopMax: null,
  hasIngameVoice: false,
  curated: true,
  igdbUpdatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function view(
  modes: Array<[number, string, number | null, boolean]>,
  cap: number | null = 7,
  game = baseGame,
): GameView {
  return {
    game,
    cap,
    modes: modes.map(([id, name, partySize, isDefault], position): ModeView => {
      const mode = { partySize, sizeSource: 'curated' as const, capExempt: false };
      return {
        id,
        gameId: game.id,
        name,
        partySize,
        sizeSource: 'curated',
        capExempt: false,
        isDefault,
        position,
        override: null,
        resolved: resolvePartySize(mode, null, cap),
      };
    }),
  };
}

const json = (card: ReturnType<typeof buildGameCard>) => ({
  embed: (card.embeds?.[0] as { toJSON(): Record<string, unknown> }).toJSON(),
  components: (card.components ?? []).map((row) => (row as { toJSON(): unknown }).toJSON()),
});

describe('buildGameCard', () => {
  it('shows every mode, the cover, the IGDB link and credit', () => {
    const { embed } = json(
      buildGameCard(
        view([
          [1, 'Normal', 5, true],
          [2, 'Clash', 16, false],
        ]),
      ),
    );
    expect(embed.title).toBe('League of Legends (2009)');
    expect(embed.url).toBe('https://www.igdb.com/games/league-of-legends');
    expect(embed.thumbnail).toEqual({
      url: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co49wj.jpg',
    });
    expect(embed.description).toContain('**Normal**: 5 players');
    expect(embed.description).toContain('**Clash**: 7 players (capped from 16)');
    expect(embed.description).toContain('This server caps squads at 7.');
    expect(embed.footer).toEqual({ text: 'Party sizes: hand-checked list · Game data: IGDB.com' });
  });

  it('adds a mode dropdown with the default mode selected', () => {
    const { components, embed } = json(
      buildGameCard(
        view([
          [1, 'Normal', 5, true],
          [2, 'ARAM', 5, false],
        ]),
      ),
    );
    const menu = (components[0] as { components: Array<Record<string, unknown>> }).components[0];
    expect(menu?.custom_id).toBe('game:mode:1');
    expect(menu?.options).toEqual([
      expect.objectContaining({
        label: 'Normal',
        value: '1',
        default: true,
        description: '5 players',
      }),
      expect.objectContaining({ label: 'ARAM', value: '2', default: false }),
    ]);
    expect(embed.description).toContain('▶ **Normal**');
  });

  it('moves the selection when a mode is picked', () => {
    const { components, embed } = json(
      buildGameCard(
        view([
          [1, 'Normal', 5, true],
          [2, 'ARAM', 5, false],
        ]),
        2,
      ),
    );
    expect(embed.description).toContain('▶ **ARAM**');
    const menu = (components[0] as { components: Array<{ options: Array<{ default: boolean }> }> })
      .components[0];
    expect(menu?.options.map((o) => o.default)).toEqual([false, true]);
  });

  it('has no dropdown for a single-mode game, and explains DM sizes', () => {
    const { components, embed } = json(buildGameCard(view([[1, 'Standard', 16, true]], null)));
    expect(components).toEqual([]);
    expect(embed.description).toContain('16 players');
    expect(embed.description).toContain("Sizes before any server's squad cap or overrides.");
  });

  it("marks a server's own game and its in-game voice", () => {
    const own = {
      ...baseGame,
      igdbId: null,
      guildId: '123456789012345678',
      curated: false,
      coverImageId: null,
      hasIngameVoice: true,
    };
    const { embed } = json(buildGameCard(view([[1, 'Standard', 7, true]], 7, own)));
    expect(embed.description).toContain("This server's own game.");
    expect(embed.description).toContain('lobbies will get a text channel');
    expect(embed.footer).toBeUndefined();
    expect(embed.url).toBeUndefined();
  });

  it('stays within Discord limits with 25 long modes', () => {
    const modes = Array.from({ length: 25 }, (_, i): [number, string, number, boolean] => [
      i + 1,
      `Mode ${i} ${'x'.repeat(120)}`,
      5,
      i === 0,
    ]);
    const { embed, components } = json(buildGameCard(view(modes)));
    expect(String(embed.description).length).toBeLessThanOrEqual(4096);
    const menu = (components[0] as { components: Array<{ options: Array<{ label: string }> }> })
      .components[0];
    expect(menu?.options).toHaveLength(25);
    expect(Math.max(...(menu?.options ?? []).map((o) => o.label.length))).toBeLessThanOrEqual(100);
  });
});

describe('pickMode', () => {
  const v = view([
    [1, 'Normal', 5, true],
    [2, 'Ranked Flex', 5, false],
  ]);

  it('finds a mode by ID or by name in any casing', () => {
    expect(pickMode(v, 'mode:2').name).toBe('Ranked Flex');
    expect(pickMode(v, 'ranked flex').id).toBe(2);
  });

  it('asks which mode when a game has several and none was given', () => {
    expect(() => pickMode(v, null)).toThrow(/several modes. Choose one: Normal, Ranked Flex/);
    expect(pickMode(view([[9, 'Standard', 4, true]]), null).id).toBe(9);
  });

  it('refuses an unknown mode', () => {
    expect(() => pickMode(v, 'Blitz')).toThrow(UserFacingError);
  });
});

describe('catalog.import job', () => {
  const rest = {} as REST;
  const logger = pino({ level: 'silent' });

  it('is skipped, not failed, when IGDB is not configured', async () => {
    const handlers = createJobHandlers({ rest, logger });
    await expect(handlers['catalog.import']({ kind: 'incremental' })).resolves.toBeUndefined();
  });

  it('passes the kind to the importer', async () => {
    const catalogImport = vi.fn(async () => undefined);
    await createJobHandlers({ rest, logger, catalogImport })['catalog.import']({ kind: 'full' });
    expect(catalogImport).toHaveBeenCalledWith('full');
  });

  it('does not retry when another import is already running', async () => {
    const catalogImport = vi.fn(async () => Promise.reject(new ImportAlreadyRunningError('busy')));
    await expect(
      createJobHandlers({ rest, logger, catalogImport })['catalog.import']({ kind: 'full' }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});

describe('IGDB settings', () => {
  const base = {
    DISCORD_TOKEN: 't',
    DISCORD_APP_ID: '123456789012345678',
    DATABASE_URL: 'postgres://u:p@h/d',
    REDIS_URL: 'redis://h',
  };

  it('are optional', () => {
    expect(parseEnv(appEnvSchema, base).IGDB_CLIENT_ID).toBeUndefined();
  });

  it('must be set together', () => {
    expect(() => parseEnv(appEnvSchema, { ...base, IGDB_CLIENT_ID: 'x' })).toThrow(
      /IGDB_CLIENT_SECRET/,
    );
    expect(
      parseEnv(appEnvSchema, { ...base, IGDB_CLIENT_ID: 'x', IGDB_CLIENT_SECRET: 'y' })
        .IGDB_CLIENT_ID,
    ).toBe('x');
  });
});
