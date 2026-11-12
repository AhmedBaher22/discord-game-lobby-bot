import { describe, expect, it } from 'vitest';
import { normalizeName, slugify, truncate } from '../../src/domain/catalog/normalize.js';
import {
  describeSize,
  estimateFromIgdb,
  resolvePartySize,
  type ModeSize,
} from '../../src/domain/catalog/party-size.js';

describe('normalizeName', () => {
  it.each([
    ['League of Legends', 'league of legends'],
    ['Pokémon Unite', 'pokemon unite'],
    ['Counter-Strike 2', 'counter strike 2'],
    ["PLAYERUNKNOWN'S BATTLEGROUNDS", 'playerunknowns battlegrounds'],
    ['Warhammer 40,000: Darktide', 'warhammer 40 000 darktide'],
    ['R.E.P.O.', 'r e p o'],
    ['Dungeons & Dragons', 'dungeons and dragons'],
    ['  lots   of   space  ', 'lots of space'],
    ['100%_off', '100 off'],
    ['ファイナルファンタジー', 'ファイナルファンタシー'],
  ])('%j becomes %j', (input, expected) => {
    expect(normalizeName(input)).toBe(expected);
  });

  it('never leaves LIKE wildcards in the result', () => {
    expect(normalizeName('%_%')).toBe('');
  });

  it('slugifies like IGDB', () => {
    expect(slugify('League of Legends')).toBe('league-of-legends');
    expect(slugify("Baldur's Gate 3")).toBe('baldurs-gate-3');
  });

  it('truncates long labels with an ellipsis', () => {
    expect(truncate('abc', 5)).toBe('abc');
    expect(truncate('abcdefgh', 5)).toBe('abcd…');
    expect(truncate('x'.repeat(150), 100)).toHaveLength(100);
  });
});

const mode = (partySize: number | null, extra: Partial<ModeSize> = {}): ModeSize => ({
  partySize,
  sizeSource: 'curated',
  capExempt: false,
  ...extra,
});

describe('resolvePartySize', () => {
  it('uses the catalog size when it is within the cap', () => {
    expect(resolvePartySize(mode(5), null, 7)).toEqual({ size: 5, origin: 'catalog' });
  });

  it('caps a 16-player mode at the server cap of 7', () => {
    expect(resolvePartySize(mode(16), null, 7)).toEqual({
      size: 7,
      origin: 'catalog',
      cappedFrom: 16,
    });
  });

  it('follows a different server cap', () => {
    expect(resolvePartySize(mode(10), null, 4)).toEqual({
      size: 4,
      origin: 'catalog',
      cappedFrom: 10,
    });
  });

  it('lets a cap-exempt mode keep its size', () => {
    expect(resolvePartySize(mode(8, { capExempt: true }), null, 7)).toEqual({
      size: 8,
      origin: 'catalog',
    });
  });

  it('gives a server override priority, even above the cap', () => {
    expect(resolvePartySize(mode(5), 8, 7)).toEqual({ size: 8, origin: 'override' });
    expect(resolvePartySize(mode(null), 3, 7)).toEqual({ size: 3, origin: 'override' });
  });

  it('uses the cap as an estimate when nothing is known', () => {
    expect(resolvePartySize(mode(null, { sizeSource: 'estimated' }), null, 7)).toEqual({
      size: 7,
      origin: 'estimated',
    });
  });

  it('applies no cap outside a server', () => {
    expect(resolvePartySize(mode(16), null, null)).toEqual({ size: 16, origin: 'catalog' });
    expect(resolvePartySize(mode(null), null, null)).toEqual({
      size: undefined,
      origin: 'estimated',
    });
  });

  it('never goes beyond what a Discord voice channel holds', () => {
    expect(resolvePartySize(mode(500, { capExempt: true }), null, 7).size).toBe(99);
    expect(resolvePartySize(mode(1), null, 7).size).toBe(2);
  });
});

describe('estimateFromIgdb', () => {
  it('trusts the online co-op maximum', () => {
    expect(estimateFromIgdb({ onlineMax: 10, coopMax: 4 })).toEqual({
      partySize: 4,
      sizeSource: 'igdb_coop',
    });
  });

  it('trusts a whole-match maximum small enough to be one party', () => {
    expect(estimateFromIgdb({ onlineMax: 4, coopMax: null })).toEqual({
      partySize: 4,
      sizeSource: 'igdb_total',
    });
  });

  it('treats a large match size as unknown, so League of Legends is not 10', () => {
    expect(estimateFromIgdb({ onlineMax: 10, coopMax: null })).toEqual({
      partySize: null,
      sizeSource: 'estimated',
    });
  });

  it('ignores missing and single-player numbers', () => {
    expect(estimateFromIgdb({ onlineMax: null, coopMax: null }).partySize).toBeNull();
    expect(estimateFromIgdb({ onlineMax: 1, coopMax: 1 }).partySize).toBeNull();
  });

  it('keeps huge co-op numbers within Discord limits', () => {
    expect(estimateFromIgdb({ onlineMax: null, coopMax: 500 }).partySize).toBe(99);
  });
});

describe('describeSize', () => {
  it.each([
    [resolvePartySize(mode(5), null, 7), mode(5), '5 players'],
    [resolvePartySize(mode(16), null, 7), mode(16), '7 players (capped from 16)'],
    [resolvePartySize(mode(5), 8, 7), mode(5), '8 players (set by this server)'],
    [resolvePartySize(mode(null), null, 7), mode(null), 'about 7 players (estimated)'],
    [
      resolvePartySize(mode(4, { sizeSource: 'igdb_coop' }), null, 7),
      mode(4, { sizeSource: 'igdb_coop' }),
      '4 players (from IGDB data)',
    ],
    [
      resolvePartySize(mode(null), null, null),
      mode(null),
      "unknown (each server's squad cap applies)",
    ],
  ])('describes %j as %j', (resolved, m, expected) => {
    expect(describeSize(resolved, m)).toBe(expected);
  });
});
