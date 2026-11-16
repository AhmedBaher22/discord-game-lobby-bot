import {
  MessageFlags,
  type Guild,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  type RepliableInteraction,
} from 'discord.js';
import { eq, inArray } from 'drizzle-orm';
import { game, type RelationKind } from '../../db/schema/index.js';
import { getGuildSettings } from '../../domain/guild-settings/service.js';
import { listGameIds, listGames } from '../../domain/players/game-list.js';
import { getProfile, isGuildMuted, listMutedGuilds } from '../../domain/players/profile.js';
import { listRelations } from '../../domain/players/relations.js';
import type { AppContext } from '../types.js';
import { guildNames, mutualGuilds, readLive } from './live.js';
import {
  buildGameListPanel,
  buildRelationPanel,
  buildSettingsPanel,
  RELATION_PAGE_SIZE,
  type Panel,
} from './panels.js';

/** Who is asking and where: enough to build anyone's own panels. */
export interface Viewer {
  userId: string;
  guild: Guild | null;
}

export const viewerOf = (interaction: RepliableInteraction): Viewer => ({
  userId: interaction.user.id,
  guild: interaction.guild,
});

/**
 * Panels are private: in a server only the person sees them; in a DM the message is theirs anyway
 * and stays, so it isn't made ephemeral (ephemeral messages vanish when Discord restarts).
 */
export function panelReply(panel: Panel, inGuild: boolean): InteractionReplyOptions {
  return {
    components: panel.components,
    flags: inGuild ? panel.flags | MessageFlags.Ephemeral : panel.flags,
    allowedMentions: { parse: [] },
  };
}

/** Replaces a panel in place. The layout flag is repeated so Discord never reads it as removed. */
export function panelUpdate(panel: Panel): InteractionUpdateOptions {
  return { components: panel.components, flags: panel.flags, allowedMentions: { parse: [] } };
}

export function privateText(content: string, inGuild: boolean): InteractionReplyOptions {
  return {
    content,
    ...(inGuild ? { flags: MessageFlags.Ephemeral } : {}),
    allowedMentions: { parse: [] },
  };
}

/** The catalog game someone is playing right now that isn't on their list yet. */
async function playingSuggestion(ctx: AppContext, viewer: Viewer, listed: ReadonlySet<number>) {
  const live = readLive(ctx.client, viewer.userId, viewer.guild);
  const { matched } = await ctx.players.matcher.matchAll(live.summary.gameNames);
  const fresh = matched.find((id) => !listed.has(id));
  if (fresh === undefined) return undefined;
  const [row] = await ctx.db
    .select({ id: game.id, name: game.name })
    .from(game)
    .where(eq(game.id, fresh));
  return row;
}

export async function gameListView(
  ctx: AppContext,
  viewer: Viewer,
  page = 0,
  notice?: string,
): Promise<Panel> {
  const [list, listed] = await Promise.all([
    listGames(ctx.db, viewer.userId, page),
    listGameIds(ctx.db, viewer.userId),
  ]);
  const profile = await getProfile(ctx.db, viewer.userId);
  // With "add games I play" on, the game is added by itself, so the button would only repeat it.
  const playing = profile.autoAddPlayed ? undefined : await playingSuggestion(ctx, viewer, listed);
  return buildGameListPanel(list, {
    inGuild: viewer.guild !== null,
    playing,
    notice,
    guildNames: guildNames(mutualGuilds(ctx.client, viewer.userId)),
  });
}

export async function settingsView(
  ctx: AppContext,
  viewer: Viewer,
  notice?: string,
): Promise<Panel> {
  const profile = await getProfile(ctx.db, viewer.userId);
  const now = new Date();
  if (viewer.guild) {
    const settings = await getGuildSettings(ctx.db, viewer.guild.id);
    const member = viewer.guild.members.cache.get(viewer.userId);
    const hasNotPlayingRole =
      settings.notPlayingRoleId !== null &&
      member?.roles.cache.has(settings.notPlayingRoleId) === true;
    return buildSettingsPanel(profile, {
      now,
      notice,
      guild: {
        muted: await isGuildMuted(ctx.db, viewer.userId, viewer.guild.id),
        hasNotPlayingRole,
      },
    });
  }
  const muted = await listMutedGuilds(ctx.db, viewer.userId);
  const names = guildNames([...ctx.client.guilds.cache.values()]);
  return buildSettingsPanel(profile, {
    now,
    notice,
    mutedGuilds: muted.map((id) => ({ id, name: names.get(id) ?? `Server ${id}` })),
  });
}

/** A display name for each person, from the member cache, or Discord when it isn't cached. */
async function namesOf(ctx: AppContext, ids: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  await Promise.all(
    ids.map(async (id) => {
      const user =
        ctx.client.users.cache.get(id) ?? (await ctx.client.users.fetch(id).catch(() => undefined));
      if (user) names.set(id, user.globalName ?? user.username);
    }),
  );
  return names;
}

export async function relationView(
  ctx: AppContext,
  userId: string,
  kind: RelationKind,
  page = 0,
  notice?: string,
): Promise<Panel> {
  const all = await listRelations(ctx.db, userId, kind);
  const pages = Math.max(1, Math.ceil(all.length / RELATION_PAGE_SIZE));
  const current = Math.min(Math.max(0, Math.trunc(page) || 0), pages - 1);
  const rows = all.slice(current * RELATION_PAGE_SIZE, (current + 1) * RELATION_PAGE_SIZE);
  const names = await namesOf(
    ctx,
    rows.map((row) => row.targetId),
  );
  return buildRelationPanel(
    kind,
    rows.map((row) => ({ targetId: row.targetId, name: names.get(row.targetId) })),
    all.length,
    current,
    notice,
  );
}

/** Names of games by ID, for confirmation messages. */
export async function gameNamesOf(ctx: AppContext, ids: readonly number[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await ctx.db
    .select({ name: game.name })
    .from(game)
    .where(inArray(game.id, [...ids]));
  return rows.map((row) => row.name).sort((a, b) => a.localeCompare(b));
}
