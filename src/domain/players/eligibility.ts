import type { NotifyScope, RelationKind, WhilePlaying } from '../../db/schema/index.js';

/** Discord's statuses. Invisible people are reported as offline. */
export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'offline';

/** What the bot sees of someone right now, from the live gateway cache. Never stored. */
export interface LiveFacts {
  status: PresenceStatus;
  /** Playing, streaming or competing in anything, catalog game or not. */
  busy: boolean;
  /** Catalog games their activities matched. */
  playingGameIds: readonly number[];
  /** Has the server's "not playing" role. */
  hasNotPlayingRole: boolean;
}

export interface Preferences {
  onlineScope: NotifyScope;
  idleScope: NotifyScope;
  whilePlaying: WhilePlaying;
  pausedUntil: Date | null;
}

export interface Candidate {
  userId: string;
  live: LiveFacts;
  prefs: Preferences;
  hasGame: boolean;
  mutedGuild: boolean;
  /** Any ignore or block between this person and the host, in either direction. */
  relation: RelationKind | null;
}

export interface NotifyRequest {
  hostId: string;
  gameId: number;
  /** People already in the lobby, who never need a notice. */
  memberIds: ReadonlySet<string>;
  now: Date;
  /** Friends arrive in M6. Until then nobody is a friend. */
  isFriendOfHost(userId: string): boolean;
  /** A lobby aimed at certain people or a group. Null means anyone may be told. */
  targetIds: ReadonlySet<string> | null;
}

export type SkipReason =
  | 'host_or_member'
  | 'relation'
  | 'game_not_listed'
  | 'not_playing_role'
  | 'server_muted'
  | 'paused'
  | 'offline'
  | 'do_not_disturb'
  | 'in_game'
  | 'idle_scope'
  | 'online_scope'
  | 'not_targeted';

/** Reasons are for tests and logs only. Showing them could reveal a block. */
export type Verdict =
  { notify: true; as: 'online' | 'idle' } | { notify: false; reason: SkipReason };

const skip = (reason: SkipReason): Verdict => ({ notify: false, reason });

function allowedBy(scope: NotifyScope, userId: string, request: NotifyRequest): boolean {
  if (scope === 'everyone') return true;
  if (scope === 'friends') return request.isFriendOfHost(userId);
  return false;
}

/**
 * Whether one person may get one lobby notice. The first rule that says no wins; the order is
 * the plan's (M3 plan, section 6). Pure, so every rule is tested without Discord or a database.
 */
export function checkEligibility(candidate: Candidate, request: NotifyRequest): Verdict {
  const { userId, live, prefs } = candidate;
  if (userId === request.hostId || request.memberIds.has(userId)) return skip('host_or_member');
  if (candidate.relation !== null) return skip('relation');
  if (!candidate.hasGame) return skip('game_not_listed');
  if (live.hasNotPlayingRole) return skip('not_playing_role');
  if (candidate.mutedGuild) return skip('server_muted');
  if (prefs.pausedUntil !== null && prefs.pausedUntil.getTime() > request.now.getTime()) {
    return skip('paused');
  }
  if (live.status === 'offline') return skip('offline');
  if (live.status === 'dnd') return skip('do_not_disturb');
  if (live.busy) {
    const sameGame = live.playingGameIds.includes(request.gameId);
    if (!(prefs.whilePlaying === 'same_game' && sameGame)) return skip('in_game');
  }
  if (live.status === 'idle') {
    if (!allowedBy(prefs.idleScope, userId, request)) return skip('idle_scope');
  } else if (!allowedBy(prefs.onlineScope, userId, request)) {
    return skip('online_scope');
  }
  if (request.targetIds !== null && !request.targetIds.has(userId)) return skip('not_targeted');
  return { notify: true, as: live.status === 'idle' ? 'idle' : 'online' };
}
