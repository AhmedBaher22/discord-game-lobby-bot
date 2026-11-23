import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { NotifyScope, RelationKind, UserProfile } from '../../db/schema/index.js';
import { truncate } from '../../domain/catalog/normalize.js';
import type { SearchHit } from '../../domain/catalog/search.js';
import { MAX_LIST_GAMES, type GamePage } from '../../domain/players/game-list.js';
import { isPaused, PAUSE_HOURS } from '../../domain/players/profile.js';
import { MAX_RELATIONS } from '../../domain/players/relations.js';
import { buildCustomId } from '../router.js';

/** Discord's limits for messages built from layout components. */
export const PANEL_LIMITS = { components: 40, text: 4_000 } as const;
const ACCENT = 0x5865f2;

export interface Panel {
  components: ContainerBuilder[];
  flags: MessageFlags.IsComponentsV2;
}

const panel = (container: ContainerBuilder): Panel => ({
  components: [container],
  flags: MessageFlags.IsComponentsV2,
});

const text = (content: string) => new TextDisplayBuilder().setContent(content);
const id = (feature: string, action: string, value?: string | number) =>
  buildCustomId(feature, action, value === undefined ? undefined : String(value));

function buttons(...list: ButtonBuilder[]) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(list);
}

function button(customId: string, label: string, style = ButtonStyle.Secondary, disabled = false) {
  return new ButtonBuilder()
    .setCustomId(customId)
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);
}

const yearOf = (year: number | null) => (year ? ` (${year})` : '');

// ---------------------------------------------------------------------------------------------
// Game list

export interface GameListOptions {
  inGuild: boolean;
  /** A catalog game the person is playing right now that isn't on their list. */
  playing?: { id: number; name: string } | undefined;
  /** One line about what just happened, such as "Added: Valorant". */
  notice?: string | undefined;
  /** Names of servers, for marking a server's own games. */
  guildNames?: ReadonlyMap<string, string> | undefined;
}

export function buildGameListPanel(page: GamePage, options: GameListOptions): Panel {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const position = page.total > 0 ? ` · page ${page.page + 1} of ${page.pages}` : '';
  container.addTextDisplayComponents(
    text(`## Your games\n${page.total} of ${MAX_LIST_GAMES}${position}`),
  );
  if (options.notice) container.addTextDisplayComponents(text(truncate(options.notice, 600)));

  const lines = page.games.map((game) => {
    const server = game.guildId
      ? ` · ${options.guildNames?.get(game.guildId) ?? 'server game'} only`
      : '';
    const found = game.source === 'presence' ? ' · added from what you played' : '';
    return `- ${truncate(game.name, 90)}${yearOf(game.releaseYear)}${server}${found}`;
  });
  container.addTextDisplayComponents(
    text(
      lines.length > 0
        ? lines.join('\n')
        : "Your list is empty. Press **Add games** to find the games you play. You'll only hear about lobbies for games on this list.",
    ),
  );

  if (options.playing) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      text(`You're playing **${truncate(options.playing.name, 90)}** right now.`),
    );
    container.addActionRowComponents(
      buttons(
        button(
          id('games', 'addplaying', options.playing.id),
          truncate(`Add ${options.playing.name}`, 80),
          ButtonStyle.Success,
        ),
      ),
    );
  }

  container.addSeparatorComponents(new SeparatorBuilder());
  // Lobbies live on a server, so the start control only appears in one.
  if (options.inGuild && page.games.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id('games', 'lobby'))
          .setPlaceholder('Start a lobby for…')
          .addOptions(
            page.games.map((game) => ({
              label: truncate(`${game.name}${yearOf(game.releaseYear)}`, 100),
              value: String(game.id),
            })),
          ),
      ),
    );
  }
  if (page.games.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id('games', 'remove', page.page))
          .setPlaceholder('Remove games from your list')
          .setMinValues(1)
          .setMaxValues(page.games.length)
          .addOptions(
            page.games.map((game) => ({
              label: truncate(`${game.name}${yearOf(game.releaseYear)}`, 100),
              value: String(game.id),
            })),
          ),
      ),
    );
  }

  const row = [
    button(id('games', 'add'), 'Add games', ButtonStyle.Primary),
    button(id('games', 'prev', page.page), '◀ Previous', ButtonStyle.Secondary, page.page === 0),
    button(
      id('games', 'next', page.page),
      'Next ▶',
      ButtonStyle.Secondary,
      page.page >= page.pages - 1,
    ),
    button(id('notify', 'open'), 'Notification settings'),
  ];
  if (options.inGuild) row.push(button(id('games', 'dm'), 'Open in DMs'));
  container.addActionRowComponents(buttons(...row));
  return panel(container);
}

export function buildSearchModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(id('games', 'search'))
    .setTitle('Add games')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Game name')
        .setDescription('Part of the name is enough, such as "valo" or "cs"')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('query')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMinLength(1)
            .setMaxLength(100),
        ),
    );
}

export function buildSearchResults(
  query: string,
  hits: readonly SearchHit[],
  listed: ReadonlySet<number>,
  guildNames?: ReadonlyMap<string, string>,
): Panel {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const fresh = hits.filter((hit) => !listed.has(hit.id)).slice(0, 25);
  const already = hits.length - hits.filter((hit) => !listed.has(hit.id)).length;
  const shown = truncate(query.trim(), 80);
  const summary =
    hits.length === 0
      ? `Nothing matched "${shown}". Try another spelling or a shorter part of the name.`
      : fresh.length === 0
        ? `Every match for "${shown}" is already on your list.`
        : `Pick the games to add. Matches for "${shown}":`;
  const note = already > 0 && fresh.length > 0 ? `\n-# ${already} already on your list.` : '';
  container.addTextDisplayComponents(text(`## Add games\n${summary}${note}`));

  if (fresh.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id('games', 'pick'))
          .setPlaceholder('Choose one or more games')
          .setMinValues(1)
          .setMaxValues(fresh.length)
          .addOptions(
            fresh.map((hit) => {
              const server = hit.guildId
                ? ` · ${guildNames?.get(hit.guildId) ?? 'server game'} only`
                : '';
              return {
                label: truncate(`${hit.name}${yearOf(hit.releaseYear)}`, 100),
                value: String(hit.id),
                ...(server ? { description: truncate(server.slice(3), 100) } : {}),
              };
            }),
          ),
      ),
    );
  }
  container.addActionRowComponents(
    buttons(
      button(id('games', 'add'), 'Search again', ButtonStyle.Primary),
      button(id('games', 'page', 0), 'Back to my list'),
    ),
  );
  return panel(container);
}

// ---------------------------------------------------------------------------------------------
// Notification settings

const SCOPE_LABELS: Record<NotifyScope, string> = {
  everyone: 'Everyone',
  friends: 'Friends only',
  nobody: 'Nobody',
};

export interface SettingsOptions {
  now: Date;
  /** Present in a server: whether this person muted it, and whether they have its role. */
  guild?: { muted: boolean; hasNotPlayingRole: boolean } | undefined;
  /** In a DM: servers this person muted, by name. */
  mutedGuilds?: ReadonlyArray<{ id: string; name: string }> | undefined;
  notice?: string | undefined;
}

type SettingsProfile = Pick<
  UserProfile,
  'onlineScope' | 'idleScope' | 'whilePlaying' | 'delivery' | 'autoAddPlayed' | 'pausedUntil'
>;

const unix = (date: Date) => Math.floor(date.getTime() / 1_000);

export function describeSettings(profile: SettingsProfile, now: Date): string[] {
  const playing =
    profile.whilePlaying === 'never' ? 'no notices' : 'only lobbies for the game you are playing';
  const delivery = {
    server_default: "the server's choice",
    dm: 'direct message',
    channel: 'a mention in the lobby channel',
  }[profile.delivery];
  const paused =
    profile.pausedUntil && isPaused(profile, now)
      ? `until <t:${unix(profile.pausedUntil)}:t> (<t:${unix(profile.pausedUntil)}:R>)`
      : 'no';
  return [
    `**When you're online:** ${SCOPE_LABELS[profile.onlineScope].toLowerCase()}`,
    `**When you're idle:** ${SCOPE_LABELS[profile.idleScope].toLowerCase()}`,
    `**While you're playing something:** ${playing}`,
    `**Delivery:** ${delivery}`,
    `**Add games you play to your list:** ${profile.autoAddPlayed ? 'on' : 'off'}`,
    `**Paused:** ${paused}`,
  ];
}

function select<T extends string>(
  field: string,
  placeholder: string,
  current: T,
  choices: ReadonlyArray<{ value: T; label: string; description?: string }>,
) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(id('notify', 'set', field))
      .setPlaceholder(placeholder)
      .addOptions(
        choices.map((choice) => ({
          label: choice.label,
          value: choice.value,
          default: choice.value === current,
          ...(choice.description ? { description: choice.description } : {}),
        })),
      ),
  );
}

const scopeChoices = (who: string) =>
  (['everyone', 'friends', 'nobody'] as const).map((value) => ({
    value,
    label: `${who}: ${SCOPE_LABELS[value].toLowerCase()}`,
  }));

export function buildSettingsPanel(profile: SettingsProfile, options: SettingsOptions): Panel {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const lines = describeSettings(profile, options.now);
  if (options.guild) {
    lines.push(`**This server:** ${options.guild.muted ? 'muted' : 'not muted'}`);
    if (options.guild.hasNotPlayingRole) {
      lines.push('You have this server\'s "not playing" role, so you get no notices here.');
    }
  }
  container.addTextDisplayComponents(text(`## Notification settings\n${lines.join('\n')}`));
  if (options.notice) container.addTextDisplayComponents(text(truncate(options.notice, 300)));
  container.addTextDisplayComponents(
    text(
      '-# Friend lists are coming in a later update. Until then, "friends only" means nobody. You never hear about games that are not on your list.',
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());

  container.addActionRowComponents(
    select('online', 'When I am online', profile.onlineScope, scopeChoices('Online')),
    select('idle', 'When I am idle', profile.idleScope, scopeChoices('Idle')),
    select('playing', 'While I am playing something', profile.whilePlaying, [
      { value: 'never', label: 'While playing: no notices' },
      {
        value: 'same_game',
        label: 'While playing: lobbies for that game only',
        description: 'Useful if you wait in a game menu, such as League of Legends',
      },
    ]),
    select('delivery', 'How notices reach me', profile.delivery, [
      { value: 'server_default', label: "Delivery: the server's choice" },
      { value: 'dm', label: 'Delivery: direct message' },
      { value: 'channel', label: 'Delivery: mention in the lobby channel' },
    ]),
  );

  const paused = isPaused(profile, options.now);
  container.addActionRowComponents(
    buttons(
      ...PAUSE_HOURS.map((hours) => button(id('notify', 'pause', hours), `Pause ${hours}h`)),
      button(id('notify', 'pause', 'off'), 'Resume', ButtonStyle.Success, !paused),
    ),
  );

  const extra = [
    button(
      id('notify', 'autoadd', profile.autoAddPlayed ? 'off' : 'on'),
      profile.autoAddPlayed ? 'Stop adding games I play' : 'Add games I play automatically',
    ),
  ];
  if (options.guild) {
    extra.push(
      options.guild.muted
        ? button(id('notify', 'unmute', 'here'), 'Unmute this server', ButtonStyle.Success)
        : button(id('notify', 'mute', 'here'), 'Mute this server', ButtonStyle.Danger),
    );
  }
  extra.push(button(id('games', 'page', 0), 'My games'));
  container.addActionRowComponents(buttons(...extra));

  const muted = options.mutedGuilds ?? [];
  if (!options.guild && muted.length > 0) {
    const shown = muted.slice(0, 25);
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id('notify', 'unmute'))
          .setPlaceholder(`Unmute servers (${muted.length} muted)`)
          .setMinValues(1)
          .setMaxValues(shown.length)
          .addOptions(
            shown.map((guild) => ({ label: truncate(guild.name, 100), value: guild.id })),
          ),
      ),
    );
  }
  return panel(container);
}

// ---------------------------------------------------------------------------------------------
// Ignore and block lists

export const RELATION_PAGE_SIZE = 25;

const RELATION_TEXT: Record<RelationKind, { title: string; explain: string }> = {
  ignore: {
    title: 'Ignored',
    explain:
      "You and these people don't get each other's lobby notices and are never matched together. You can still join the same lobby yourselves.",
  },
  block: {
    title: 'Blocked',
    explain:
      "You and these people don't get each other's notices, are never matched, and can't join the same lobby, group or party.",
  },
};

export interface RelationRow {
  targetId: string;
  name: string | undefined;
}

export function buildRelationPanel(
  kind: RelationKind,
  rows: readonly RelationRow[],
  total: number,
  page: number,
  notice?: string,
): Panel {
  const pages = Math.max(1, Math.ceil(total / RELATION_PAGE_SIZE));
  const { title, explain } = RELATION_TEXT[kind];
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const position = total > RELATION_PAGE_SIZE ? ` · page ${page + 1} of ${pages}` : '';
  container.addTextDisplayComponents(
    text(
      `## ${title}\n${total} of ${MAX_RELATIONS}${position}\n-# ${explain} Only you can see this list.`,
    ),
  );
  if (notice) container.addTextDisplayComponents(text(truncate(notice, 300)));
  container.addTextDisplayComponents(
    text(
      rows.length > 0
        ? rows
            .map((row) => `- <@${row.targetId}>${row.name ? ` (${truncate(row.name, 40)})` : ''}`)
            .join('\n')
        : `Nobody yet. Use \`/${kind} add\`, or right-click a member and choose Apps, then ${kind === 'block' ? 'Block' : 'Ignore'} in lobbies.`,
    ),
  );
  if (rows.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id('rel', 'remove', `${kind}.${page}`))
          .setPlaceholder(`Remove from ${title.toLowerCase()}`)
          .setMinValues(1)
          .setMaxValues(rows.length)
          .addOptions(
            rows.map((row) => ({
              label: truncate(row.name ?? row.targetId, 100),
              value: row.targetId,
            })),
          ),
      ),
    );
  }
  if (pages > 1) {
    container.addActionRowComponents(
      buttons(
        button(id('rel', 'page', `${kind}.${page - 1}`), '◀', ButtonStyle.Secondary, page === 0),
        button(
          id('rel', 'page', `${kind}.${page + 1}`),
          '▶',
          ButtonStyle.Secondary,
          page >= pages - 1,
        ),
      ),
    );
  }
  return panel(container);
}

// ---------------------------------------------------------------------------------------------
// The setup panel admins post in a channel

export function buildSetupPanel(): Panel {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  container.addTextDisplayComponents(
    text(
      [
        '## Find people to play with',
        'Add the games you play, and you will hear when someone here opens a lobby for one of them.',
        '',
        '- **Start a lobby:** pick one of your games; when the lobby fills, everyone gets a private voice channel.',
        '- **My games:** search and add your games. You can also do this in a DM with the bot.',
        '- **Notification settings:** choose who may notify you, and pause any time.',
        '- **Mute this server:** stop notices from this server only.',
        '',
        '-# Only you see your list and settings. You never hear about games you did not add.',
      ].join('\n'),
    ),
  );
  container.addActionRowComponents(
    buttons(
      button(id('panel', 'lobby'), 'Start a lobby', ButtonStyle.Success),
      button(id('panel', 'games'), 'My games', ButtonStyle.Primary),
      button(id('panel', 'notify'), 'Notification settings'),
      button(id('panel', 'mute'), 'Mute or unmute this server'),
    ),
  );
  return panel(container);
}

/** Every component in a panel, nested ones included, for checking against Discord's limits. */
export function countComponents(json: unknown): { components: number; text: number } {
  let components = 0;
  let textLength = 0;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.type === 'number') {
      components += 1;
      if (record.type === 10 && typeof record.content === 'string') {
        textLength += record.content.length;
      }
    }
    visit(record.components);
    if (record.accessory) visit(record.accessory);
  };
  visit(json);
  return { components, text: textLength };
}
