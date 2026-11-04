import type { ApplicationCommandOptionChoiceData } from 'discord.js';
import type { Db } from '../../db/client.js';
import { gameRef, modeRef, resolveGameRef } from '../../domain/catalog/games.js';
import { normalizeName, truncate } from '../../domain/catalog/normalize.js';
import { describeSize } from '../../domain/catalog/party-size.js';
import { searchGames } from '../../domain/catalog/search.js';
import { UserFacingError } from '../../errors.js';

type Choices = ApplicationCommandOptionChoiceData<string>[];

/** Game suggestions as the user types. `ownOnly` limits them to this server's own games. */
export async function gameChoices(
  db: Db,
  query: string,
  guildId: string | null,
  ownOnly = false,
): Promise<Choices> {
  const hits = await searchGames(db, query, guildId, ownOnly ? 100 : 25);
  return hits
    .filter((hit) => !ownOnly || (guildId !== null && hit.guildId === guildId))
    .slice(0, 25)
    .map((hit) => ({
      name: truncate(
        `${hit.name}${hit.releaseYear ? ` (${hit.releaseYear})` : ''}${hit.guildId ? ' · this server' : ''}`,
        100,
      ),
      value: gameRef(hit.id),
    }));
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
