import type { ApplicationCommandOptionChoiceData } from 'discord.js';
import type { Db } from '../../db/client.js';
import { gameRef, modeRef, resolveGameRef } from '../../domain/catalog/games.js';
import { normalizeName, truncate } from '../../domain/catalog/normalize.js';
import { describeSize } from '../../domain/catalog/party-size.js';
import { searchGames, type GameScope } from '../../domain/catalog/search.js';
import { UserFacingError } from '../../errors.js';

type Choices = ApplicationCommandOptionChoiceData<string>[];

/**
 * Game suggestions as the user types. `ownOnly` limits them to this server's own games. A list of
 * servers (a DM) shows each server game with its server's name from `guildNames`.
 */
export async function gameChoices(
  db: Db,
  query: string,
  scope: GameScope,
  ownOnly = false,
  guildNames?: ReadonlyMap<string, string>,
): Promise<Choices> {
  const hits = await searchGames(db, query, scope, ownOnly ? 100 : 25);
  const here = typeof scope === 'string' ? scope : null;
  return hits
    .filter((hit) => !ownOnly || (here !== null && hit.guildId === here))
    .slice(0, 25)
    .map((hit) => ({
      name: truncate(
        `${hit.name}${hit.releaseYear ? ` (${hit.releaseYear})` : ''}${serverLabel(hit.guildId, here, guildNames)}`,
        100,
      ),
      value: gameRef(hit.id),
    }));
}

function serverLabel(
  guildId: string | null,
  here: string | null,
  guildNames: ReadonlyMap<string, string> | undefined,
): string {
  if (guildId === null) return '';
  if (guildId === here) return ' · this server';
  const name = guildNames?.get(guildId);
  return name ? ` · ${name} only` : ' · server game';
}

/** The chosen game's modes and their sizes here. Nothing until a game is chosen. */
export async function modeChoices(
  db: Db,
  gameValue: string | null,
  query: string,
  guildId: string | null,
): Promise<Choices> {
  if (!gameValue) return [];
  let view;
  try {
    view = await resolveGameRef(db, gameValue, guildId);
  } catch (error) {
    if (error instanceof UserFacingError) return [];
    throw error;
  }
  const wanted = normalizeName(query);
  return view.modes
    .filter((mode) => wanted === '' || normalizeName(mode.name).includes(wanted))
    .slice(0, 25)
    .map((mode) => ({
      name: truncate(`${mode.name}: ${describeSize(mode.resolved, mode)}`, 100),
      value: modeRef(mode.id),
    }));
}
