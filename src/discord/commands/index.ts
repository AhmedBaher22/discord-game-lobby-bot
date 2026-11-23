import type { Command, ComponentHandler, UserMenuCommand } from '../types.js';
import { adminCommand } from './admin.js';
import { gameCommand, gameModeSelect } from './game.js';
import { gamesCommand, gamesComponents } from './games.js';
import { lobbyCommand, lobbyComponents } from './lobby.js';
import { notificationsCommand, notificationsComponents } from './notifications.js';
import { pingCommand } from './ping.js';
import { privacyCommand, privacyComponents } from './privacy.js';
import {
  blockCommand,
  blockMenu,
  ignoreCommand,
  ignoreMenu,
  relationComponents,
} from './relations.js';
import { setupPanelComponents } from './setup-panel.js';

export const commands: readonly Command[] = [
  pingCommand,
  gameCommand,
  gamesCommand,
  notificationsCommand,
  blockCommand,
  ignoreCommand,
  privacyCommand,
  lobbyCommand,
  adminCommand,
];

export const userMenus: readonly UserMenuCommand[] = [blockMenu, ignoreMenu];

export const components: readonly ComponentHandler[] = [
  gameModeSelect,
  ...gamesComponents,
  ...notificationsComponents,
  ...relationComponents,
  ...privacyComponents,
  ...setupPanelComponents,
  ...lobbyComponents,
];

/** Everything Discord registers: slash commands and right-click menus. */
export const deployables = [...commands, ...userMenus];
