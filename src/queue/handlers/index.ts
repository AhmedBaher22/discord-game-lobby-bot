import { DiscordAPIError, RESTJSONErrorCodes, Routes, type REST } from 'discord.js';
import { UnrecoverableError } from 'bullmq';
import type { Logger } from '../../logger.js';
import type { JobHandlers } from '../jobs.js';

/** 4xx responses won't change on retry (bad channel, no access). 429 and 5xx may, so they retry. */
function failForGoodOnClientError(error: unknown): never {
  if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500) {
    if (error.status !== 429) {
      throw new UnrecoverableError(`Discord rejected the request: ${error.code} ${error.message}`);
    }
  }
  throw error;
}

export function createJobHandlers({ rest, logger }: { rest: REST; logger: Logger }): JobHandlers {
  return {
    'system.sweep': async () => {
      // M4 attaches orphan-channel cleanup here. It also recovers timers lost from Redis.
      logger.debug('Sweep ran');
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
