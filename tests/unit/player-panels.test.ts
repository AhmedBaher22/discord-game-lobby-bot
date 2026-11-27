import { describe, expect, it } from 'vitest';
import type { SearchHit } from '../../src/domain/catalog/search.js';
import {
  LIST_PAGE_SIZE,
  type GamePage,
  type ListedGame,
} from '../../src/domain/players/game-list.js';
import { DEFAULT_PREFERENCES, profilePatchSchema } from '../../src/domain/players/profile.js';
import {
  buildGameListPanel,
  buildRelationPanel,
  buildSearchModal,
  buildSearchResults,
  buildSettingsPanel,
  buildSetupPanel,
  countComponents,
  describeSettings,
  PANEL_LIMITS,
  RELATION_PAGE_SIZE,
  type Panel,
} from '../../src/discord/players/panels.js';
import { parseCustomId } from '../../src/discord/router.js';

const json = (panel: Panel) => panel.components.map((c) => c.toJSON());

/** The panel's visible text, unescaped. */
function textOf(panel: Panel): string {
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.content === 'string') parts.push(record.content);
    visit(record.components);
  };
  visit(json(panel));
  return parts.join(' ');
}

function withinLimits(panel: Panel) {
  const { components, text } = countComponents(json(panel));
  expect(components).toBeLessThanOrEqual(PANEL_LIMITS.components);
  expect(text).toBeLessThanOrEqual(PANEL_LIMITS.text);
}

/** Every custom ID in a panel, which must parse and be unique. */
function customIds(panel: Panel): string[] {
  const ids: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.custom_id === 'string') ids.push(record.custom_id);
    visit(record.components);
  };
  visit(json(panel));
  return ids;
}

function checkIds(panel: Panel) {
  const ids = customIds(panel);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) {
    expect(parseCustomId(id)).toBeDefined();
    expect(id.length).toBeLessThanOrEqual(100);
  }
  return ids;
}

const longName = 'A Very Long Game Name That Goes On '.repeat(4);

function page(total: number, pageIndex = 0): GamePage {
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const start = pageIndex * LIST_PAGE_SIZE;
  const games: ListedGame[] = Array.from(
    { length: Math.max(0, Math.min(LIST_PAGE_SIZE, total - start)) },
    (_, i) => ({
      id: start + i + 1,
      name: `${longName}${start + i}`,
      releaseYear: 2020,
      guildId: i % 5 === 0 ? '123456789012345678' : null,
      source: i % 2 === 0 ? 'manual' : 'presence',
    }),
  );
  return { games, total, page: pageIndex, pages };
}

describe('game list panel', () => {
  it.each([0, 1, 25, 26, 200])('stays within Discord limits with %i games', (total) => {
    for (const inGuild of [true, false]) {
      const panel = buildGameListPanel(page(total, total > 25 ? 1 : 0), {
        inGuild,
        playing: { id: 999, name: longName },
        notice: `**Added:** ${'x'.repeat(2_000)}`,
      });
      withinLimits(panel);
      checkIds(panel);
    }
  });

  it('explains an empty list and offers Add', () => {
    const panel = buildGameListPanel(page(0), { inGuild: false });
    const text = JSON.stringify(json(panel));
    expect(text).toContain('Your list is empty');
    expect(checkIds(panel)).toEqual(
      expect.arrayContaining(['games:add', 'games:prev:0', 'games:next:0', 'notify:open']),
    );
    expect(checkIds(panel)).not.toContain('games:dm');
  });

  it('offers removal of the page, paging, DMs in a server, and the game being played', () => {
    const panel = buildGameListPanel(page(30, 1), {
      inGuild: true,
      playing: { id: 42, name: 'Valorant' },
      guildNames: new Map([['123456789012345678', 'Raid Club']]),
    });
    const ids = checkIds(panel);
    expect(ids).toEqual(
      expect.arrayContaining(['games:remove:1', 'games:dm', 'games:addplaying:42', 'games:prev:1']),
    );
    const text = JSON.stringify(json(panel));
    expect(text).toContain('30 of 200 · page 2 of 2');
    expect(text).toContain('Raid Club only');
    expect(text).toContain("You're playing **Valorant** right now.");
  });
});

describe('search results', () => {
  const hits: SearchHit[] = Array.from({ length: 25 }, (_, i) => ({
    id: i + 1,
    name: `${longName}${i}`,
    releaseYear: null,
    guildId: i === 0 ? '123456789012345678' : null,
  }));

  it('offers only games not already listed, within limits', () => {
    const panel = buildSearchResults('valo', hits, new Set([2, 3]));
    withinLimits(panel);
    const menu = (
      json(panel)[0] as unknown as { components: Array<Record<string, unknown>> }
    ).components.find((c) => c.type === 1) as {
      components: Array<{ options: unknown[]; max_values: number }>;
    };
    expect(menu.components[0]?.options).toHaveLength(23);
    expect(menu.components[0]?.max_values).toBe(23);
    expect(JSON.stringify(json(panel))).toContain('2 already on your list');
  });

  it('says when nothing matched or everything is listed', () => {
    expect(textOf(buildSearchResults('zzz', [], new Set()))).toContain('Nothing matched "zzz"');
    const all = new Set(hits.map((h) => h.id));
    expect(JSON.stringify(json(buildSearchResults('a', hits, all)))).toContain(
      'already on your list',
    );
  });

  it('asks for a game name in a modal', () => {
    const modal = buildSearchModal().toJSON();
    expect(modal.custom_id).toBe('games:search');
    expect(JSON.stringify(modal)).toContain('"custom_id":"query"');
  });
});

describe('settings panel', () => {
  const now = new Date('2026-11-16T12:00:00Z');
  const paused = { ...DEFAULT_PREFERENCES, pausedUntil: new Date(now.getTime() + 3_600_000) };

  it('describes the defaults in plain words', () => {
    expect(describeSettings(DEFAULT_PREFERENCES, now)).toEqual([
      "**When you're online:** everyone",
      "**When you're idle:** friends only",
      "**While you're playing something:** no notices",
      "**Delivery:** the server's choice",
      '**Add games you play to your list:** off',
      '**Paused:** no',
    ]);
  });

  it('shows a pause in Discord time and enables Resume', () => {
    const panel = buildSettingsPanel(paused, { now });
    const text = JSON.stringify(json(panel));
    expect(text).toContain(`<t:${Math.floor(paused.pausedUntil.getTime() / 1000)}:t>`);
    const resume = /"custom_id":"notify:pause:off"[^}]*/.exec(text)?.[0] ?? '';
    expect(resume).not.toContain('"disabled":true');
  });

  it('marks current choices, and offers mute in a server', () => {
    const panel = buildSettingsPanel(DEFAULT_PREFERENCES, {
      now,
      guild: { muted: false, hasNotPlayingRole: true },
    });
    withinLimits(panel);
    const ids = checkIds(panel);
    expect(ids).toEqual(
      expect.arrayContaining([
        'notify:set:online',
        'notify:set:idle',
        'notify:set:playing',
        'notify:set:delivery',
        'notify:pause:1',
        'notify:pause:24',
        'notify:autoadd:on',
        'notify:mute:here',
      ]),
    );
    expect(textOf(panel)).toContain('"not playing" role');
  });

  it('lists muted servers in a DM, within limits even with many', () => {
    const mutedGuilds = Array.from({ length: 40 }, (_, i) => ({
      id: String(300000000000000000n + BigInt(i)),
      name: longName,
    }));
    const panel = buildSettingsPanel(
      { ...paused, autoAddPlayed: true },
      { now, mutedGuilds, notice: 'Saved.' },
    );
    withinLimits(panel);
    const ids = checkIds(panel);
    expect(ids).toContain('notify:unmute');
    expect(ids).toContain('notify:autoadd:off');
    expect(ids).not.toContain('notify:mute:here');
  });
});

describe('relation panel', () => {
  const rows = Array.from({ length: RELATION_PAGE_SIZE }, (_, i) => ({
    targetId: String(400000000000000000n + BigInt(i)),
    name: i % 3 === 0 ? undefined : longName,
  }));

  it('stays within limits on a full page, with paging', () => {
    for (const kind of ['ignore', 'block'] as const) {
      const panel = buildRelationPanel(kind, rows, 1_000, 3, 'Removed 2.');
      withinLimits(panel);
      expect(checkIds(panel)).toEqual([
        `rel:remove:${kind}.3`,
        `rel:page:${kind}.2`,
        `rel:page:${kind}.4`,
      ]);
    }
  });

  it('explains an empty list', () => {
    const panel = buildRelationPanel('block', [], 0, 0);
    expect(checkIds(panel)).toEqual([]);
    expect(JSON.stringify(json(panel))).toContain('Nobody yet');
  });
});

describe('setup panel', () => {
  it('has the three member buttons', () => {
    const panel = buildSetupPanel();
    withinLimits(panel);
    expect(checkIds(panel)).toEqual(['panel:lobby', 'panel:games', 'panel:notify', 'panel:mute']);
  });
});

describe('profile settings', () => {
  it('accepts known values only', () => {
    expect(profilePatchSchema.safeParse({ onlineScope: 'friends' }).success).toBe(true);
    expect(profilePatchSchema.safeParse({ onlineScope: 'all' }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ pausedUntil: null }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ autoAddPlayed: 'yes' }).success).toBe(false);
  });
});
