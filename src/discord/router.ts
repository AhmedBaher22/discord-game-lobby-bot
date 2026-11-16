import { randomBytes } from 'node:crypto';
import { MessageFlags, type Interaction, type RepliableInteraction } from 'discord.js';
import { UserFacingError } from '../errors.js';
import type { AppContext, Command, ComponentHandler, UserMenuCommand } from './types.js';

export interface ParsedCustomId {
  feature: string;
  action: string;
  id: string | undefined;
}

export function parseCustomId(customId: string): ParsedCustomId | undefined {
  const [feature, action, id, ...extra] = customId.split(':');
  if (!feature || !action || extra.length > 0) return undefined;
  return { feature, action, id: id || undefined };
}

export function buildCustomId(feature: string, action: string, id?: string): string {
  return id === undefined ? `${feature}:${action}` : `${feature}:${action}:${id}`;
}

async function sendEphemeral(interaction: RepliableInteraction, content: string): Promise<void> {
  if (interaction.deferred) {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  } else if (interaction.replied) {
    await interaction.followUp({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } else {
    await interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }
}

/** One error boundary for every interaction: log it, tell the user, and keep the bot running. */
export function createRouter(
  commands: readonly Command[],
  components: readonly ComponentHandler[],
  ctx: AppContext,
  userMenus: readonly UserMenuCommand[] = [],
): (interaction: Interaction) => Promise<void> {
  const commandsByName = new Map(commands.map((command) => [command.data.name, command]));
  const menusByName = new Map(userMenus.map((menu) => [menu.data.name, menu]));
  const componentsByKey = new Map(components.map((c) => [`${c.feature}:${c.action}`, c]));

  async function guarded(
    interaction: RepliableInteraction,
    label: string,
    run: () => Promise<void>,
  ): Promise<void> {
    const log = ctx.logger.child({
      interactionId: interaction.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      handler: label,
    });
    try {
      await run();
      log.debug('Interaction handled');
    } catch (error) {
      let message: string;
      if (error instanceof UserFacingError) {
        log.info({ reason: error.message }, 'Interaction rejected');
        message = error.message;
      } else {
        const code = randomBytes(4).toString('hex');
        log.error({ err: error, errorCode: code }, 'Interaction failed');
        message = `Something went wrong (code ${code}). Please try again.`;
      }
      try {
        await sendEphemeral(interaction, message);
      } catch (replyError) {
        // Usually the 3-second window closed. Nothing more can reach this user.
        log.warn({ err: replyError }, 'Could not send the error message');
      }
    }
  }

  return async (interaction) => {
    if (interaction.isAutocomplete()) {
      const command = commandsByName.get(interaction.commandName);
      try {
        await command?.autocomplete?.(interaction, ctx);
      } catch (error) {
        ctx.logger.error({ err: error, command: interaction.commandName }, 'Autocomplete failed');
        await interaction.respond([]).catch(() => undefined);
      }
      return;
    }

    if (interaction.isChatInputCommand()) {
      await guarded(interaction, `command:${interaction.commandName}`, async () => {
        const command = commandsByName.get(interaction.commandName);
        if (!command) throw new UserFacingError('This command is no longer available.');
        if (command.defer !== 'none') {
          await interaction.deferReply(
            command.defer === 'ephemeral' ? { flags: MessageFlags.Ephemeral } : {},
          );
        }
        await command.execute(interaction, ctx);
      });
      return;
    }

    if (interaction.isUserContextMenuCommand()) {
      await guarded(interaction, `menu:${interaction.commandName}`, async () => {
        const menu = menusByName.get(interaction.commandName);
        if (!menu) throw new UserFacingError('This action is no longer available.');
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await menu.execute(interaction, ctx);
      });
      return;
    }

    if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
      await guarded(interaction, `component:${interaction.customId}`, async () => {
        const parsed = parseCustomId(interaction.customId);
        const handler = parsed && componentsByKey.get(`${parsed.feature}:${parsed.action}`);
        if (!handler) throw new UserFacingError('This control is no longer available.');
        await handler.execute(interaction, parsed.id, ctx);
      });
    }
  };
}
