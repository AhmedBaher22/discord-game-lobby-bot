import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CURATED_COLUMNS,
  parseCsv,
  toCsvField,
  validateCurated,
} from '../../src/domain/catalog/curated.js';

const header = CURATED_COLUMNS.join(',');
const csv = (...rows: string[]) => [header, ...rows].join('\n');

describe('parseCsv', () => {
  it('handles quotes, commas, escaped quotes and line breaks', () => {
    expect(parseCsv('a,"b,c","say ""hi""","two\nlines"\r\nx,y,z,w')).toEqual([
      ['a', 'b,c', 'say "hi"', 'two\nlines'],
      ['x', 'y', 'z', 'w'],
    ]);
  });

  it('ignores a byte-order mark and keeps empty fields', () => {
    expect(parseCsv('﻿a,,b\n')).toEqual([['a', '', 'b']]);
  });

  it('round-trips through toCsvField', () => {
    const fields = ['plain', 'with,comma', 'with "quote"', 'line\nbreak', 7, null];
    expect(parseCsv(fields.map(toCsvField).join(','))).toEqual([
      ['plain', 'with,comma', 'with "quote"', 'line\nbreak', '7', ''],
    ]);
  });
});

describe('validateCurated', () => {
  it('groups modes under their game and fills game-level columns from the first row', () => {
    const { games, errors } = validateCurated(
      csv(
        'League of Legends,league-of-legends,115,Normal,5,yes,no,no,lol|league,yes,note',
        'League of Legends,,,ARAM,5,no,no,,,,',
        'Valheim,,,Server,10,,no,no,,no,',
      ),
    );
    expect(errors).toEqual([]);
    expect(games).toHaveLength(2);
    expect(games[0]).toMatchObject({
      name: 'League of Legends',
      igdbSlug: 'league-of-legends',
      igdbId: 115,
      aliases: ['lol', 'league'],
      verified: true,
      modes: [
        { name: 'Normal', partySize: 5, isDefault: true, capExempt: false },
        { name: 'ARAM', partySize: 5, isDefault: false, capExempt: false },
      ],
    });
    expect(games[1]?.modes[0]?.isDefault).toBe(true);
  });

  it.each([
    ['Game,,,Mode,1,yes,no,no,,no,', /party_size must be a whole number from 2 to 99/],
    ['Game,,,Mode,100,yes,no,no,,no,', /party_size/],
    ['Game,,,Mode,five,yes,no,no,,no,', /party_size/],
    ['Game,,,Mode,5,maybe,no,no,,no,', /default must be yes or no/],
    ['Game,,abc,Mode,5,yes,no,no,,no,', /igdb_id must be a positive number/],
    ['Game,Bad Slug,,Mode,5,yes,no,no,,no,', /not a valid slug/],
    [',,,Mode,5,yes,no,no,,no,', /game is empty/],
    ['Game,,,,5,yes,no,no,,no,', /mode is empty/],
    ['Game,,,Mode,5,yes,no', /expected 11 columns/],
  ])('rejects %j', (row, message) => {
    const { errors } = validateCurated(csv(row));
    expect(errors.join('\n')).toMatch(message);
    expect(errors[0]).toMatch(/^Line 2:/);
  });

  it('rejects a wrong header', () => {
    expect(validateCurated('name,size\nA,5').errors[0]).toMatch(/header must be exactly/);
  });

  it('requires exactly one default mode for a game with several', () => {
    const none = validateCurated(csv('G,,,A,5,no,no,no,,no,', 'G,,,B,5,no,no,,,,'));
    expect(none.errors.join()).toMatch(/exactly one default mode, found 0/);
    const two = validateCurated(csv('G,,,A,5,yes,no,no,,no,', 'G,,,B,5,yes,no,,,,'));
    expect(two.errors.join()).toMatch(/found 2/);
  });

  it('rejects duplicate modes, conflicting game columns and reused IGDB references', () => {
    expect(
      validateCurated(csv('G,,,Ranked,5,yes,no,no,,no,', 'G,,,ranked,5,no,no,,,,')).errors.join(),
    ).toMatch(/already has a mode/);
    expect(
      validateCurated(csv('G,,,A,5,yes,no,no,,no,', 'G,,,B,5,no,no,yes,,,')).errors.join(),
    ).toMatch(/ingame_voice differs/);
    expect(
      validateCurated(csv('A,,7,M,5,yes,no,no,,no,', 'B,,7,M,5,yes,no,no,,no,')).errors.join(),
    ).toMatch(/igdb_id 7 is also used by A/);
  });

  it('treats differently written names of the same game as one game', () => {
    const { games } = validateCurated(
      csv('Pokémon Unite,,,A,5,yes,no,no,,no,', 'pokemon unite,,,B,5,no,no,,,,'),
    );
    expect(games).toHaveLength(1);
    expect(games[0]?.modes).toHaveLength(2);
  });
});

describe('the shipped curated list', () => {
  const text = readFileSync(new URL('../../data/catalog/curated.csv', import.meta.url), 'utf8');
  const { games, errors } = validateCurated(text);

  it('is valid', () => {
    expect(errors).toEqual([]);
  });

  it('covers the acceptance games with their real party sizes', () => {
    const size = (name: string, mode?: string) => {
      const entry = games.find((g) => g.name === name);
      const picked = mode
        ? entry?.modes.find((m) => m.name === mode)
        : entry?.modes.find((m) => m.isDefault);
      return picked?.partySize;
    };
    expect(size('League of Legends')).toBe(5);
    expect(size('Counter-Strike 2')).toBe(5);
    expect(size('Valorant')).toBe(5);
    expect(size('Fortnite', 'Squads')).toBe(4);
    expect(size('Fortnite', 'Duos')).toBe(2);
    expect(size('World of Warcraft', 'Raid')).toBe(20);
  });

  it('holds roughly the planned number of games', () => {
    expect(games.length).toBeGreaterThanOrEqual(90);
  });
});
