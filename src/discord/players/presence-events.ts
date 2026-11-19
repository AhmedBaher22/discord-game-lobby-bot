import type { Presence } from 'discord.js';
import { addGames } from '../../domain/players/game-list.js';
import { activitySignature } from '../../domain/players/presence.js';
import { UserFacingError } from '../../errors.js';
import type { AppContext } from '../types.js';
import { viewPresence } from './live.js';

/**
 * Looks at what people start playing. A game the catalog doesn't know is counted by name only.
 * For someone with "add games I play" on, a known game is added to their list. Nothing about who
 * played what, or when, is stored.
 */
export function createPresenceHandler(ctx: Pick<AppContext, 'db' | 'logger' | 'players'>) {
  return async (presence: Presence): Promise<void> => {
    if (presence.user?.bot) return;
    const userId = presence.userId;
    const view = viewPresence(presence);
    if (view.status === 'offline') {
      ctx.players.noteSignature(userId, null);
      return;
    }
    // Each shared server sends the same update; only a change is worth the work.
    if (!ctx.players.noteSignature(userId, activitySignature(view.summary))) return;
    if (view.summary.gameNames.length === 0) return;

    const { matched, unmatched } = await ctx.players.matcher.matchAll(view.summary.gameNames);
    for (const name of unmatched) ctx.players.unmatched.note(name);
    if (matched.length === 0 || !ctx.players.autoAdd.has(userId)) return;

    try {
      // Shared games only: a presence can't tell which server's own game someone means.
      const result = await addGames(ctx.db, userId, matched, [], 'presence');
      if (result.added.length > 0) {
        ctx.logger.debug({ added: result.added.length }, 'Added played games to a list');
      }
    } catch (error) {
      // A full list simply stops growing; the person sees that when they open it.
      if (!(error instanceof UserFacingError)) throw error;
    }
  };
}
