import { and, asc, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import {
  game,
  gameMode,
  guildModeOverride,
  type Game,
  type GameMode,
} from '../../db/schema/index.js';
import { UserFacingError } from '../../errors.js';
import { getGuildSettings } from '../guild-settings/service.js';
import { normalizeName } from './normalize.js';
import {
  MAX_PARTY_SIZE,
  MIN_PARTY_SIZE,
  resolvePartySize,
  type ResolvedSize,
} from './party-size.js';
import { searchGames, type GameScope } from './search.js';

/** Discord select menus hold 25 options, and each mode is one option. */
export const MAX_MODES_PER_GAME = 25;
export const MAX_SERVER_GAMES = 250;

export interface ModeView extends GameMode {
  override: number | null;
  resolved: ResolvedSize;
}

export interface GameView {
  game: Game;
  modes: ModeView[];
  /** The server's squad cap, or null outside a server. */
  cap: number | null;
}

/** Visible means shared, or owned by this server. */
function visibleTo(guildId: string | null) {
  return guildId === null
    ? isNull(game.guildId)
    : or(isNull(game.guildId), eq(game.guildId, guildId));
}

/** A game with every mode's size worked out for this server. Undefined if it isn't visible here. */
export async function getGameView(
  db: Db,
  gameId: number,
  guildId: string | null,
): Promise<GameView | undefined> {
  const [row] = await db
    .select()
    .from(game)
    .where(and(eq(game.id, gameId), visibleTo(guildId)));
  if (!row) return undefined;

  const modes = await db
    .select()
    .from(gameMode)
    .where(eq(gameMode.gameId, gameId))
    .orderBy(desc(gameMode.isDefault), asc(gameMode.position), asc(gameMode.name));

  let cap: number | null = null;
  const overrides = new Map<number, number>();
  if (guildId !== null) {
    cap = (await getGuildSettings(db, guildId)).maxSquadCap;
    if (modes.length > 0) {
      const rows = await db
        .select()
        .from(guildModeOverride)
        .where(
          and(
            eq(guildModeOverride.guildId, guildId),
            inArray(
              guildModeOverride.gameModeId,
              modes.map((mode) => mode.id),
            ),
          ),
        );
      for (const override of rows) overrides.set(override.gameModeId, override.partySize);
    }
  }

  return {
    game: row,
    cap,
    modes: modes.map((mode) => {
      const override = overrides.get(mode.id) ?? null;
      return { ...mode, override, resolved: resolvePartySize(mode, override, cap) };
    }),
  };
}

const GAME_REF = /^game:(\d{1,9})$/;

/** The value autocomplete puts in a game option. */
export const gameRef = (id: number) => `game:${id}`;

/**
 * Turns a game option into a visible game. Picking from autocomplete gives `game:<id>`; typing
 * and pressing Enter without picking gives plain text, which falls back to the best search match.
 */
export async function resolveGameRef(
  db: Db,
  value: string,
  guildId: string | null,
): Promise<GameView> {
  const match = GAME_REF.exec(value.trim());
  const id = match ? Number(match[1]) : (await searchGames(db, value, guildId, 1))[0]?.id;
  const view = id === undefined ? undefined : await getGameView(db, id, guildId);
  if (!view) {
    throw new UserFacingError(`No game found for "${value}". Pick one from the list as you type.`);
  }
  return view;
}

/**
 * The game ID an option names, for checks that happen elsewhere (a game list checks visibility
 * itself). Typed text falls back to the best search match within the scope.
 */
export async function resolveGameId(db: Db, value: string, scope: GameScope): Promise<number> {
  const match = GAME_REF.exec(value.trim());
  const id = match ? Number(match[1]) : (await searchGames(db, value, scope, 1))[0]?.id;
  if (id === undefined) {
    throw new UserFacingError(`No game found for "${value}". Pick one from the list as you type.`);
  }
  return id;
}

/** Picks a mode by ID or name; a game with one mode needs no choice. */
export function pickMode(view: GameView, value: string | null): ModeView {
  if (value === null || value.trim() === '') {
    if (view.modes.length === 1 && view.modes[0]) return view.modes[0];
    throw new UserFacingError(
      `${view.game.name} has several modes. Choose one: ${view.modes.map((m) => m.name).join(', ')}.`,
    );
  }
  const id = /^mode:(\d{1,9})$/.exec(value.trim())?.[1];
  const wanted = normalizeName(value);
  const mode = view.modes.find((m) =>
    id ? m.id === Number(id) : normalizeName(m.name) === wanted,
  );
  if (!mode) throw new UserFacingError(`${view.game.name} has no mode called "${value}".`);
  return mode;
}

export const modeRef = (id: number) => `mode:${id}`;

const partySizeSchema = z
  .number()
  .int()
  .min(MIN_PARTY_SIZE, `Party size must be between ${MIN_PARTY_SIZE} and ${MAX_PARTY_SIZE}.`)
  .max(MAX_PARTY_SIZE, `Party size must be between ${MIN_PARTY_SIZE} and ${MAX_PARTY_SIZE}.`);

function checkSize(size: number): number {
  const parsed = partySizeSchema.safeParse(size);
  if (!parsed.success)
    throw new UserFacingError(parsed.error.issues[0]?.message ?? 'Invalid size.');
  return parsed.data;
}

/** A deliberate admin choice, so it is not capped by the squad cap. */
export async function setOverride(
  db: Db,
  guildId: string,
  mode: Pick<GameMode, 'id'>,
  size: number,
  userId: string,
): Promise<void> {
  const partySize = checkSize(size);
  await getGuildSettings(db, guildId);
  await db
    .insert(guildModeOverride)
    .values({ guildId, gameModeId: mode.id, partySize, updatedBy: userId })
    .onConflictDoUpdate({
      target: [guildModeOverride.guildId, guildModeOverride.gameModeId],
      set: { partySize, updatedBy: userId, updatedAt: sql`now()` },
    });
}

/** Removes this server's overrides for one mode or the whole game. Returns how many. */
export async function resetOverrides(
  db: Db,
  guildId: string,
  view: GameView,
  mode?: ModeView,
): Promise<number> {
  const ids = mode ? [mode.id] : view.modes.map((m) => m.id);
  if (ids.length === 0) return 0;
  const removed = await db
    .delete(guildModeOverride)
    .where(and(eq(guildModeOverride.guildId, guildId), inArray(guildModeOverride.gameModeId, ids)))
    .returning({ id: guildModeOverride.gameModeId });
  return removed.length;
}

export interface OverrideRow {
  gameId: number;
  gameName: string;
  modeName: string;
  partySize: number;
}

export async function listOverrides(db: Db, guildId: string): Promise<OverrideRow[]> {
  return db
    .select({
      gameId: game.id,
      gameName: game.name,
      modeName: gameMode.name,
      partySize: guildModeOverride.partySize,
    })
    .from(guildModeOverride)
    .innerJoin(gameMode, eq(gameMode.id, guildModeOverride.gameModeId))
    .innerJoin(game, eq(game.id, gameMode.gameId))
    .where(eq(guildModeOverride.guildId, guildId))
    .orderBy(asc(game.name), asc(gameMode.name));
}

const nameSchema = (what: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${what} must not be empty.`)
    .max(max, `${what} must be ${max} characters or fewer.`)
    .refine(
      (value) => normalizeName(value).length > 0,
      `${what} needs at least one letter or digit.`,
    );

const gameNameSchema = nameSchema('Game name', 90);
const modeNameSchema = nameSchema('Mode name', 50);

function parseName(schema: z.ZodType<string>, value: string): string {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new UserFacingError(parsed.error.issues[0]?.message ?? 'Invalid name.');
  return parsed.data;
}

export interface NewServerGame {
  name: string;
  size: number;
  modeName?: string | undefined;
  ingameVoice?: boolean | undefined;
}

/** A game only this server can see, such as a private server no public database lists. */
export async function addServerGame(db: Db, guildId: string, input: NewServerGame): Promise<Game> {
  const name = parseName(gameNameSchema, input.name);
  const modeName = parseName(modeNameSchema, input.modeName ?? 'Standard');
  const partySize = checkSize(input.size);
  await getGuildSettings(db, guildId);

  return db.transaction(async (tx) => {
    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(game)
      .where(eq(game.guildId, guildId));
    if (total >= MAX_SERVER_GAMES) {
      throw new UserFacingError(`This server already has ${MAX_SERVER_GAMES} games of its own.`);
    }
    const [created] = await tx
      .insert(game)
      .values({
        guildId,
        name,
        searchName: normalizeName(name),
        hasIngameVoice: input.ingameVoice ?? false,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) throw new UserFacingError(`This server already has a game called "${name}".`);
    await tx.insert(gameMode).values({
      gameId: created.id,
      name: modeName,
      partySize,
      sizeSource: 'custom',
      isDefault: true,
    });
    return created;
  });
}

function requireOwnGame(view: GameView, guildId: string): void {
  if (view.game.guildId !== guildId) {
    throw new UserFacingError(
      `${view.game.name} is a shared catalog game. Use \`/admin game set-size\` to change its size here.`,
    );
  }
}

export async function addServerGameMode(
  db: Db,
  guildId: string,
  view: GameView,
  modeNameInput: string,
  size: number,
): Promise<void> {
  requireOwnGame(view, guildId);
  const name = parseName(modeNameSchema, modeNameInput);
  const partySize = checkSize(size);
  if (view.modes.length >= MAX_MODES_PER_GAME) {
    throw new UserFacingError(`A game can have at most ${MAX_MODES_PER_GAME} modes.`);
  }
  const [created] = await db
    .insert(gameMode)
    .values({
      gameId: view.game.id,
      name,
      partySize,
      sizeSource: 'custom',
      position: view.modes.length,
    })
    .onConflictDoNothing()
    .returning({ id: gameMode.id });
  if (!created) throw new UserFacingError(`${view.game.name} already has a mode called "${name}".`);
}

export async function removeServerGame(db: Db, guildId: string, view: GameView): Promise<void> {
  requireOwnGame(view, guildId);
  await db.delete(game).where(and(eq(game.id, view.game.id), eq(game.guildId, guildId)));
}
