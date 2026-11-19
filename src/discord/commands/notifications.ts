import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import {
  muteGuild,
  setPause,
  unmuteGuilds,
  updateProfile,
  type ProfilePatch,
} from '../../domain/players/profile.js';
import { UserFacingError } from '../../errors.js';
import { panelReply, settingsView, viewerOf, panelUpdate } from '../players/views.js';
import type { AppContext, Command, ComponentHandler, ComponentInteraction } from '../types.js';

export const notificationsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('notifications')
    .setDescription('Choose who may notify you, pause notices, or mute a server')
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .toJSON(),
  deploy: 'global',
  defer: 'none',
  async execute(interaction, ctx) {
    await interaction.reply(
      panelReply(await settingsView(ctx, viewerOf(interaction)), interaction.guildId !== null),
    );
  },
};

async function refresh(
  interaction: ComponentInteraction,
  ctx: AppContext,
  notice?: string,
): Promise<void> {
  const panel = await settingsView(ctx, viewerOf(interaction), notice);
  if (interaction.isMessageComponent()) {
    await interaction.update(panelUpdate(panel));
  } else {
    await interaction.reply(panelReply(panel, interaction.guildId !== null));
  }
}

/** Which profile field each dropdown sets. The value is checked by the profile's schema. */
const FIELDS: Record<string, keyof ProfilePatch> = {
  online: 'onlineScope',
  idle: 'idleScope',
  playing: 'whilePlaying',
  delivery: 'delivery',
};

const openButton: ComponentHandler = {
  feature: 'notify',
  action: 'open',
  async execute(interaction, _id, ctx) {
    await refresh(interaction, ctx);
  },
};

const setSelect: ComponentHandler = {
  feature: 'notify',
  action: 'set',
  async execute(interaction, id, ctx) {
    const field = id ? FIELDS[id] : undefined;
    if (!interaction.isStringSelectMenu() || !field)
      throw new UserFacingError('This control is no longer available.');
    await updateProfile(ctx.db, interaction.user.id, { [field]: interaction.values[0] });
    await refresh(interaction, ctx, 'Saved.');
  },
};

const pauseButton: ComponentHandler = {
  feature: 'notify',
  action: 'pause',
  async execute(interaction, id, ctx) {
    const hours = id === 'off' ? null : Number(id);
    if (hours !== null && !Number.isInteger(hours))
      throw new UserFacingError('This control is no longer available.');
    await setPause(ctx.db, interaction.user.id, hours);
    await refresh(
      interaction,
      ctx,
      hours === null
        ? 'Notifications are back on.'
        : `Paused for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`,
    );
  },
};

const autoAddButton: ComponentHandler = {
  feature: 'notify',
  action: 'autoadd',
  async execute(interaction, id, ctx) {
    if (id !== 'on' && id !== 'off')
      throw new UserFacingError('This control is no longer available.');
    const on = id === 'on';
    await updateProfile(ctx.db, interaction.user.id, { autoAddPlayed: on });
    ctx.players.setAutoAdd(interaction.user.id, on);
    await refresh(
      interaction,
      ctx,
      on
        ? "When you play a game the bot knows, it's added to your list. Only the game is kept, never when you played."
        : 'Games you play are no longer added automatically.',
    );
  },
};

const muteButton: ComponentHandler = {
  feature: 'notify',
  action: 'mute',
  async execute(interaction, _id, ctx) {
    if (!interaction.guildId) throw new UserFacingError('Mute a server from inside that server.');
    await muteGuild(ctx.db, interaction.user.id, interaction.guildId);
    await refresh(interaction, ctx, 'You get no notices from this server now.');
  },
};

const unmuteControl: ComponentHandler = {
  feature: 'notify',
  action: 'unmute',
  async execute(interaction, id, ctx) {
    let guildIds: string[];
    if (id === 'here') {
      if (!interaction.guildId) throw new UserFacingError('This control is no longer available.');
      guildIds = [interaction.guildId];
    } else if (interaction.isStringSelectMenu()) {
      guildIds = interaction.values.filter((value) => /^\d{17,20}$/.test(value));
    } else {
      throw new UserFacingError('This control is no longer available.');
    }
    const removed = await unmuteGuilds(ctx.db, interaction.user.id, guildIds);
    await refresh(interaction, ctx, removed > 0 ? 'Unmuted.' : 'That server was not muted.');
  },
};

export const notificationsComponents: readonly ComponentHandler[] = [
  openButton,
  setSelect,
  pauseButton,
  autoAddButton,
  muteButton,
  unmuteControl,
];
