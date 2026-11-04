import type { SizeSource } from '../../db/schema/index.js';

/** Discord's largest voice channel limit, and so the largest party a lobby can hold. */
export const MAX_PARTY_SIZE = 99;
export const MIN_PARTY_SIZE = 2;
/** Used where no server cap applies yet, such as an estimate made at import time. */
export const DEFAULT_SQUAD_CAP = 7;

export interface ModeSize {
  partySize: number | null;
  sizeSource: SizeSource;
  capExempt: boolean;
}

export interface ResolvedSize {
  /** Undefined only outside a server, when nothing is known about the game. */
  size: number | undefined;
  origin: 'override' | 'catalog' | 'estimated';
  /** The catalog size before the server cap lowered it. */
  cappedFrom?: number;
}

/**
 * The one rule for a party size, shared by lobbies, game nights and watch parties:
 * a server override wins; otherwise the catalog size, capped at the server's squad cap unless
 * the mode is exempt; with no known size, the cap itself, marked as an estimate.
 * `cap` is null outside a server (in DMs), where no cap applies.
 */
export function resolvePartySize(
  mode: ModeSize,
  override: number | null,
  cap: number | null,
): ResolvedSize {
  if (override !== null) return { size: clamp(override), origin: 'override' };
  if (mode.partySize === null) {
    return { size: cap === null ? undefined : clamp(cap), origin: 'estimated' };
  }
  const base = clamp(mode.partySize);
  if (cap !== null && !mode.capExempt && base > cap) {
    return { size: clamp(cap), origin: 'catalog', cappedFrom: base };
  }
  return { size: base, origin: 'catalog' };
}

function clamp(size: number): number {
  return Math.min(MAX_PARTY_SIZE, Math.max(MIN_PARTY_SIZE, Math.round(size)));
}

export interface IgdbPlayerCounts {
  onlineMax: number | null;
  coopMax: number | null;
}

/**
 * IGDB records players per match, not per party, so only two numbers are trusted: the online
 * co-op maximum, and a whole-match maximum small enough to be one party. Anything else is unknown.
 */
export function estimateFromIgdb({ onlineMax, coopMax }: IgdbPlayerCounts): {
  partySize: number | null;
  sizeSource: SizeSource;
} {
  if (coopMax !== null && coopMax >= MIN_PARTY_SIZE) {
    return { partySize: Math.min(coopMax, MAX_PARTY_SIZE), sizeSource: 'igdb_coop' };
  }
  if (onlineMax !== null && onlineMax >= MIN_PARTY_SIZE && onlineMax <= DEFAULT_SQUAD_CAP) {
    return { partySize: onlineMax, sizeSource: 'igdb_total' };
  }
  return { partySize: null, sizeSource: 'estimated' };
}

/** How a size reads on a game card. */
export function describeSize(resolved: ResolvedSize, mode: ModeSize): string {
  if (resolved.size === undefined) return "unknown (each server's squad cap applies)";
  const players = `${resolved.size} players`;
  if (resolved.origin === 'override') return `${players} (set by this server)`;
  if (resolved.origin === 'estimated') return `about ${players} (estimated)`;
  if (resolved.cappedFrom !== undefined) {
    return `${players} (capped from ${resolved.cappedFrom})`;
  }
  if (mode.sizeSource === 'igdb_coop' || mode.sizeSource === 'igdb_total') {
    return `${players} (from IGDB data)`;
  }
  return players;
}
