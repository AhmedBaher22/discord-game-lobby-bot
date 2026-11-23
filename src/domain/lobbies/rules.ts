import type { LobbyStatus, TempChannelKind } from '../../db/schema/index.js';
import { normalizeName, truncate } from '../catalog/normalize.js';

/** Discord's limit of channels in one category. */
export const CATEGORY_CHANNEL_LIMIT = 50;
/** How long a used voice channel waits after its last person leaves, for quick reconnects. */
export const LAST_LEAVE_GRACE_MS = 30_000;
export const NOTE_MAX = 100;

export const OPEN_STATUSES: readonly LobbyStatus[] = ['open'];
/** Lobbies whose players got (or are owed) a channel. */
export const PLAYING_STATUSES: readonly LobbyStatus[] = ['filled', 'started'];

export type JoinRefusal =
  | 'not_open'
  | 'already_member'
  | 'full'
  | 'in_other_lobby'
  /** Shown to the person only as "You can't join this lobby." A block is never revealed. */
  | 'blocked';

export interface JoinFacts {
  status: LobbyStatus;
  size: number;
  memberIds: readonly string[];
  /** Another open lobby on this server that the person is already in. */
  inOtherOpenLobby: boolean;
  /** A block, either way, between the person and anyone already in the lobby. */
  blockedWithMember: boolean;
}

/** The order matters: a full lobby is reported before anything about the person. */
export function joinRefusal(userId: string, facts: JoinFacts): JoinRefusal | null {
  if (facts.status !== 'open') return 'not_open';
  if (facts.memberIds.includes(userId)) return 'already_member';
  if (facts.memberIds.length >= facts.size) return 'full';
  if (facts.inOtherOpenLobby) return 'in_other_lobby';
  if (facts.blockedWithMember) return 'blocked';
  return null;
}

export const JOIN_REFUSAL_TEXT: Record<JoinRefusal, string> = {
  not_open: 'This lobby is no longer taking players.',
  already_member: "You're already in this lobby.",
  full: 'This lobby is full.',
  in_other_lobby: "You're already in another open lobby on this server. Leave it first.",
  blocked: "You can't join this lobby.",
};

/** After someone leaves: who hosts now, or whether the lobby is over. */
export function afterLeave(
  hostId: string,
  leavingId: string,
  remainingByJoinOrder: readonly string[],
): { hostId: string; cancelled: false } | { cancelled: true } {
  if (remainingByJoinOrder.length === 0) return { cancelled: true };
  if (leavingId !== hostId) return { hostId, cancelled: false };
  return { hostId: remainingByJoinOrder[0] as string, cancelled: false };
}

/** Starting early needs at least two players. */
export const canStartNow = (status: LobbyStatus, memberCount: number) =>
  status === 'open' && memberCount >= 2;

// ---------------------------------------------------------------------------------------------
// Channels

/** Text channel names are lowercase words joined by hyphens; Discord rewrites them that way. */
export function channelBaseName(gameName: string, kind: TempChannelKind): string {
  const base = truncate(gameName.trim(), 90) || 'Lobby';
  if (kind === 'voice') return base;
  return normalizeName(base).replace(/ /g, '-').slice(0, 90) || 'lobby';
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Valorant 1", "Valorant 2": the lowest number no existing channel of that name uses. */
export function nextChannelName(
  gameName: string,
  kind: TempChannelKind,
  existingNames: readonly string[],
): string {
  const base = channelBaseName(gameName, kind);
  const separator = kind === 'voice' ? ' ' : '-';
  const pattern = new RegExp(`^${escapeRegExp(base)}${escapeRegExp(separator)}(\\d+)$`, 'i');
  const used = new Set<number>();
  for (const name of existingNames) {
    const match = pattern.exec(name);
    if (match) used.add(Number(match[1]));
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `${base}${separator}${n}`;
}

export interface CategoryFact {
  categoryId: string;
  exists: boolean;
  childCount: number;
}

/** The admin's lobby categories in their order, skipping missing and full ones. */
export function usableCategories(categories: readonly CategoryFact[]): string[] {
  return categories
    .filter((c) => c.exists && c.childCount < CATEGORY_CHANNEL_LIMIT)
    .map((c) => c.categoryId);
}

// ---------------------------------------------------------------------------------------------
// Deleting temporary channels

export interface ChannelState {
  kind: TempChannelKind;
  occupants: number;
  hadMember: boolean;
  lastActivityAt: Date | null;
  createdAt: Date;
}

export type ChannelDecision = { action: 'delete' } | { action: 'keep'; checkAt: Date | null };

/**
 * When a temporary channel should go:
 * - voice, nobody ever joined: the server's empty-channel timer after creation;
 * - voice, used: 30 seconds after the last person left;
 * - voice, someone inside: never now; the next leave decides;
 * - text: the empty-channel timer after the last message (or creation).
 */
export function channelDecision(
  channel: ChannelState,
  emptyTtlMinutes: number,
  now: Date,
): ChannelDecision {
  const ttl = emptyTtlMinutes * 60_000;
  let due: number;
  if (channel.kind === 'text') {
    due = (channel.lastActivityAt ?? channel.createdAt).getTime() + ttl;
  } else if (channel.occupants > 0) {
    return { action: 'keep', checkAt: null };
  } else if (!channel.hadMember) {
    due = channel.createdAt.getTime() + ttl;
  } else {
    due = (channel.lastActivityAt ?? channel.createdAt).getTime() + LAST_LEAVE_GRACE_MS;
  }
  return due <= now.getTime() ? { action: 'delete' } : { action: 'keep', checkAt: new Date(due) };
}
