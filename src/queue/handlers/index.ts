import { DiscordAPIError, RESTJSONErrorCodes, Routes, type REST } from 'discord.js';
import { UnrecoverableError } from 'bullmq';
import type { Logger } from '../../logger.js';
import { ImportAlreadyRunningError } from '../../integrations/igdb/importer.js';
import type { JobHandlers } from '../jobs.js';
import {
  addLobbyVoice,
  openLobbyChannels,
  type LobbyJobDeps,
} from '../../discord/lobbies/channels.js';
import { checkChannel, expireLobbyJob, sweepLobbies } from '../../discord/lobbies/jobs.js';

/** 4xx responses won't change on retry (bad channel, no access). 429 and 5xx may, so they retry. */
function failForGoodOnClientError(error: unknown): never {
  if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500) {
    if (error.status !== 429) {
      throw new UnrecoverableError(`Discord rejected the request: ${error.code} ${error.message}`);
    }
  }
  throw error;
}

export interface HandlerDeps {
  rest: REST;
  logger: Logger;
  /** Absent when IGDB isn't configured. */
  catalogImport?: ((kind: 'full' | 'incremental') => Promise<void>) | undefined;
  /** Database, queue and Redis for lobby work. Absent only in tests of other jobs. */
  lobbies?: Omit<LobbyJobDeps, 'rest' | 'logger'> | undefined;
}

export function createJobHandlers({
  rest,
  logger,
  catalogImport,
  lobbies,
}: HandlerDeps): JobHandlers {
  const lobbyDeps = (): LobbyJobDeps => {
    if (!lobbies) throw new UnrecoverableError('Lobby jobs need a database and queue');
    return { ...lobbies, rest, logger };
  };
  return {
    'catalog.import': async ({ kind }) => {
      if (!catalogImport) {
        logger.warn('Catalog import skipped: IGDB_CLIENT_ID and IGDB_CLIENT_SECRET are not set');
        return;
      }
      try {
        await catalogImport(kind);
      } catch (error) {
        // Another run is in progress; retrying would only collide with it again.
        if (error instanceof ImportAlreadyRunningError) throw new UnrecoverableError(error.message);
        throw error;
      }
    },

    'system.sweep': async () => {
      // Catches what lost or late timers missed: overdue lobbies and channels, owed channels.
      if (!lobbies) return;
      const report = await sweepLobbies(lobbyDeps());
      if (report.expired + report.retried + report.deleted + report.pruned > 0) {
        logger.info(report, 'Sweep caught up');
      }
    },

    'lobby.open-channels': async ({ lobbyId }) => {
      await openLobbyChannels(lobbyDeps(), lobbyId);
    },

    'lobby.add-voice': async ({ lobbyId }) => {
      await addLobbyVoice(lobbyDeps(), lobbyId);
    },

    'lobby.expire': async ({ lobbyId }) => {
      await expireLobbyJob(lobbyDeps(), lobbyId);
    },

    'channel.check': async ({ channelId }) => {
      await checkChannel(lobbyDeps(), channelId);
    },

    'system.test-message': async ({ channelId, requestedBy, delaySeconds }) => {
      try {
        await rest.post(Routes.channelMessages(channelId), {
          body: {
            content: `Test job from <@${requestedBy}> ran after ${delaySeconds}s.`,
            allowed_mentions: { parse: [] },
          },
        });
      } catch (error) {
        failForGoodOnClientError(error);
      }
    },

    'system.delete-probe-channel': async ({ channelId }) => {
      try {
        await rest.delete(Routes.channel(channelId));
        logger.info({ channelId }, 'Probe channel deleted');
      } catch (error) {
        // Already gone is the outcome we wanted, so a retry after a crash stays harmless.
        if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel) {
          return;
        }
        failForGoodOnClientError(error);
      }
    },
  };
}
