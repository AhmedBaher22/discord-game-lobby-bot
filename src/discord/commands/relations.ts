import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type User,
} from 'discord.js';
import type { RelationKind } from '../../db/schema/index.js';
import { removeRelations, setRelation } from '../../domain/players/relations.js';
import { UserFacingError } from '../../errors.js';
import { panelReply, privateText, relationView, panelUpdate } from '../players/views.js';
import type { AppContext, Command, ComponentHandler, UserMenuCommand } from '../types.js';

const VERB: Record<RelationKind, { done: string; explain: string }> = {
  ignore: {
    done: 'Ignored',
    explain: "You won't get each other's lobby notices or be matched together. They are not told.",
  },
  block: {
    done: 'Blocked',
    explain:
      "You won't get each other's notices, be matched, or share a lobby, group or party. They are not told.",
  },
};

/** Refuses what can't be set, then sets it. Returns the private confirmation. */
async function apply(
  ctx: AppContext,
  userId: string,
  target: User,
  kind: RelationKind,
): Promise<string> {
  if (target.id === userId) throw new UserFacingError(`You can't ${kind} yourself.`);
  if (target.bot)
    throw new UserFacingError(`Bots never send lobby notices, so there's nothing to ${kind}.`);
  const changed = await setRelation(ctx.db, userId, target.id, kind);
  const name = target.globalName ?? target.username;
  if (!changed) return `${name} is already on your ${kind} list.`;
  return `${VERB[kind].done} ${name}. ${VERB[kind].explain} Undo with \`/${kind} remove\`.`;
}

function relationCommand(kind: RelationKind, description: string): Command {
  return {
    data: new SlashCommandBuilder()
      .setName(kind)
      .setDescription(description)
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
      .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
      .addSubcommand((sub) =>
        sub
          .setName('add')
          .setDescription(`${kind === 'block' ? 'Block' : 'Ignore'} someone. They are not told.`)
          .addUserOption((option) =>
            option.setName('user').setDescription('The person').setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('remove')
          .setDescription(`Take someone off your ${kind} list`)
          .addUserOption((option) =>
            option.setName('user').setDescription('The person').setRequired(true),
          ),
      )
      .addSubcommand((sub) => sub.setName('list').setDescription(`Show your ${kind} list`))
      .toJSON(),
    deploy: 'global',
    defer: 'none',
    async execute(interaction: ChatInputCommandInteraction, ctx) {
      const inGuild = interaction.guildId !== null;
      const sub = interaction.options.getSubcommand();
      if (sub === 'list') {
        await interaction.reply(
          panelReply(await relationView(ctx, interaction.user.id, kind), inGuild),
        );
        return;
      }
      const target = interaction.options.getUser('user', true);
      if (sub === 'add') {
        await interaction.reply(
          privateText(await apply(ctx, interaction.user.id, target, kind), inGuild),
        );
        return;
      }
      const removed = await removeRelations(ctx.db, interaction.user.id, [target.id], kind);
      const name = target.globalName ?? target.username;
      await interaction.reply(
        privateText(
          removed > 0
            ? `Removed ${name} from your ${kind} list.`
            : `${name} isn't on your ${kind} list.`,
          inGuild,
        ),
      );
    },
  };
}

export const blockCommand = relationCommand(
  'block',
  'Keep away from someone: no notices, no matching, no shared lobbies',
);
export const ignoreCommand = relationCommand(
  'ignore',
  "Stop someone's lobby notices both ways, without blocking them",
);

function relationMenu(kind: RelationKind, name: string): UserMenuCommand {
  return {
    data: new ContextMenuCommandBuilder()
      .setName(name)
      .setType(ApplicationCommandType.User)
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
      .setContexts(InteractionContextType.Guild)
      .toJSON(),
    deploy: 'guild',
    async execute(interaction, ctx) {
      await interaction.editReply({
        content: await apply(ctx, interaction.user.id, interaction.targetUser, kind),
        allowedMentions: { parse: [] },
      });
    },
  };
}

export const blockMenu = relationMenu('block', 'Block in lobbies');
export const ignoreMenu = relationMenu('ignore', 'Ignore in lobbies');

/** `kind.page`, as the list panel writes it. */
function parseListId(id: string | undefined): { kind: RelationKind; page: number } {
  const [kind, page] = (id ?? '').split('.');
  if ((kind !== 'ignore' && kind !== 'block') || !/^\d{1,4}$/.test(page ?? '')) {
    throw new UserFacingError('This control is no longer available.');
  }
  return { kind, page: Number(page) };
}

const pageButton: ComponentHandler = {
  feature: 'rel',
  action: 'page',
  async execute(interaction, id, ctx) {
    const { kind, page } = parseListId(id);
    if (!interaction.isMessageComponent())
      throw new UserFacingError('This control is no longer available.');
    const panel = await relationView(ctx, interaction.user.id, kind, page);
    await interaction.update(panelUpdate(panel));
  },
};

const removeSelect: ComponentHandler = {
  feature: 'rel',
  action: 'remove',
  async execute(interaction, id, ctx) {
    const { kind, page } = parseListId(id);
    if (!interaction.isStringSelectMenu())
      throw new UserFacingError('This control is no longer available.');
    const removed = await removeRelations(
      ctx.db,
      interaction.user.id,
      interaction.values.filter((value) => /^\d{17,20}$/.test(value)),
      kind,
    );
    const panel = await relationView(
      ctx,
      interaction.user.id,
      kind,
      page,
      removed > 0 ? `Removed ${removed} from your ${kind} list.` : 'Nothing changed.',
    );
    await interaction.update(panelUpdate(panel));
  },
};

export const relationComponents: readonly ComponentHandler[] = [pageButton, removeSelect];
