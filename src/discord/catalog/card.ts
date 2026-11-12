import {
  ActionRowBuilder,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
} from 'discord.js';
import type { GameView, ModeView } from '../../domain/catalog/games.js';
import { truncate } from '../../domain/catalog/normalize.js';
import { describeSize } from '../../domain/catalog/party-size.js';
import { buildCustomId } from '../router.js';

export const IGDB_COVER_URL = 'https://images.igdb.com/igdb/image/upload/t_cover_big';
const ACCENT = 0x5865f2;

const modeLine = (mode: ModeView, selected: boolean) =>
  `${selected ? '▶ ' : ''}**${mode.name}**: ${describeSize(mode.resolved, mode)}`;

/**
 * A game's card: every mode with its party size for this server, and where each size came from.
 * Games with several modes get a dropdown; lobbies in M4 reuse it to choose the mode played.
 */
export function buildGameCard(
  view: GameView,
  selectedModeId?: number,
): Pick<InteractionReplyOptions & InteractionUpdateOptions, 'embeds' | 'components' | 'content'> {
  const { game, modes, cap } = view;
  const selected =
    modes.find((m) => m.id === selectedModeId) ?? modes.find((m) => m.isDefault) ?? modes[0];

  const lines = modes.map((mode) => modeLine(mode, modes.length > 1 && mode.id === selected?.id));
  const notes: string[] = [];
  if (game.guildId !== null) notes.push("This server's own game.");
  if (game.hasIngameVoice)
    notes.push('Players usually talk in the game, so lobbies will get a text channel.');
  notes.push(
    cap === null
      ? "Sizes before any server's squad cap or overrides."
      : `This server caps squads at ${cap}.`,
  );

  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(truncate(game.releaseYear ? `${game.name} (${game.releaseYear})` : game.name, 256))
    .setDescription(truncate([...lines, '', ...notes].join('\n'), 4000));
  if (game.igdbId !== null && game.slug) embed.setURL(`https://www.igdb.com/games/${game.slug}`);
  if (game.coverImageId) embed.setThumbnail(`${IGDB_COVER_URL}/${game.coverImageId}.jpg`);
  const credits = [
    game.curated ? 'Party sizes: hand-checked list' : undefined,
    game.igdbId !== null ? 'Game data: IGDB.com' : undefined,
  ].filter(Boolean);
  if (credits.length > 0) embed.setFooter({ text: credits.join(' · ') });

  const components =
    modes.length > 1
      ? [
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(buildCustomId('game', 'mode', String(game.id)))
              .setPlaceholder('Choose a mode')
              .addOptions(
                modes.slice(0, 25).map((mode) => ({
                  label: truncate(mode.name, 100),
                  description: truncate(describeSize(mode.resolved, mode), 100),
                  value: String(mode.id),
                  default: mode.id === selected?.id,
                })),
              ),
          ),
        ]
      : [];

  return { content: '', embeds: [embed], components };
}
