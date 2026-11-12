/**
 * The form names are searched in: lowercase, accents removed, punctuation turned into spaces.
 * "Pokémon", "Counter-Strike" and "PLAYERUNKNOWN'S" become "pokemon", "counter strike" and
 * "playerunknowns". Letters of any script are kept, so non-Latin titles stay searchable.
 * The result never contains % or _, so it is safe inside a LIKE pattern.
 */
export function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A URL-style name in IGDB's format, used to match hand-checked games to IGDB entries. */
export function slugify(value: string): string {
  return normalizeName(value).replace(/ /g, '-');
}

/** Discord limits autocomplete labels to 100 characters. */
export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}
