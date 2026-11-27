import { DiscordAPIError, RESTJSONErrorCodes, Routes } from 'discord.js';
import { getGuildSettings } from '../../domain/guild-settings/service.js';
import {
  forgetTempChannel,
  getTempChannel,
  listTempChannels,
} from '../../domain/lobbies/channels.js';
import { channelDecision } from '../../domain/lobbies/rules.js';
import {
  expireLobby,
  getLobbyView,
  lobbiesOwedChannels,
  overdueLobbies,
  pruneClosedLobbies,
} from '../../domain/lobbies/service.js';
import { addJob } from '../../queue/queues.js';
import { gatewayAlive, scheduleChannelCheck, type LobbyJobDeps } from './channels.js';
import { editLobbyPost } from './post.js';

/** How long to wait before trying again when the bot process isn't counting voice states. */
const GATEWAY_RETRY_MS = 60_000;

async function deleteChannel(deps: LobbyJobDeps, channelId: string): Promise<void> {
  try {
    await deps.rest.delete(Routes.channel(channelId), { reason: 'Temporary lobby channel' });
  } catch (error) {
    // Already gone (an admin deleted it) is the outcome we wanted.
    if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel)) {
      throw error;
    }
  }
  const row = await forgetTempChannel(deps.db, channelId);
  deps.logger.info({ channelId }, 'Temporary channel deleted');
  // The post's link to a deleted channel would read "#unknown"; say it has closed instead.
  if (row?.lobbyId) {
    const view = await getLobbyView(deps.db, row.lobbyId);
    if (view) await editLobbyPost(deps.rest, view, deps.logger);
  }
}

/**
 * The `channel.check` job. Deletes the channel only if it's still empty (voice) or quiet (text)
 * when the job runs; otherwise it re-arms itself for the right time or waits for the next leave.
 * Nothing is deleted while the bot process isn't counting voice states.
 */
export async function checkChannel(
  deps: LobbyJobDeps,
  channelId: string,
  now = new Date(),
): Promise<'deleted' | 'kept' | 'waiting' | 'gone'> {
  const row = await getTempChannel(deps.db, channelId);
  if (!row) return 'gone';
  const settings = await getGuildSettings(deps.db, row.guildId);
  const decision = channelDecision(row, settings.emptyVcTtlMin, now);
  if (decision.action === 'keep') {
    if (decision.checkAt) {
      await scheduleChannelCheck(
        deps.queue,
        channelId,
        decision.checkAt.getTime() - now.getTime() + 1_000,
        `at-${decision.checkAt.getTime()}`,
      );
    }
    return 'kept';
  }
  if (!(await gatewayAlive(deps.redis))) {
    await scheduleChannelCheck(deps.queue, channelId, GATEWAY_RETRY_MS, `retry-${now.getTime()}`);
    return 'waiting';
  }
  await deleteChannel(deps, channelId);
  return 'deleted';
}

/** The `lobby.expire` job. */
export async function expireLobbyJob(
  deps: LobbyJobDeps,
  lobbyId: number,
  now = new Date(),
): Promise<boolean> {
  const view = await expireLobby(deps.db, lobbyId, now);
  if (!view) return false;
  await editLobbyPost(deps.rest, view, deps.logger);
  deps.logger.info({ lobbyId }, 'Lobby expired');
  return true;
}

export interface SweepReport {
  expired: number;
  retried: number;
  deleted: number;
  pruned: number;
}

/**
 * Every minute: catch whatever a lost or late timer missed. Expires overdue lobbies, retries
 * lobbies still owed a channel, deletes overdue temporary channels, and removes old history.
 */
export async function sweepLobbies(deps: LobbyJobDeps, now = new Date()): Promise<SweepReport> {
  const report: SweepReport = { expired: 0, retried: 0, deleted: 0, pruned: 0 };
  for (const lobbyId of await overdueLobbies(deps.db, now)) {
    if (await expireLobbyJob(deps, lobbyId, now)) report.expired += 1;
  }
  const minute = Math.floor(now.getTime() / 60_000);
  for (const lobbyId of await lobbiesOwedChannels(deps.db, new Date(now.getTime() - 60_000))) {
    await addJob(
      deps.queue,
      'lobby.open-channels',
      { lobbyId },
      { jobId: `lobby-open-${lobbyId}-sweep-${minute}` },
    );
    report.retried += 1;
  }
  if (await gatewayAlive(deps.redis)) {
    const ttlByGuild = new Map<string, number>();
    for (const row of await listTempChannels(deps.db)) {
      let ttl = ttlByGuild.get(row.guildId);
      if (ttl === undefined) {
        ttl = (await getGuildSettings(deps.db, row.guildId)).emptyVcTtlMin;
        ttlByGuild.set(row.guildId, ttl);
      }
      if (channelDecision(row, ttl, now).action === 'delete') {
        await deleteChannel(deps, row.channelId);
        report.deleted += 1;
      }
    }
  }
  report.pruned = await pruneClosedLobbies(deps.db, now);
  return report;
}
