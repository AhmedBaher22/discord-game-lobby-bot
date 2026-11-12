import type { Command, ComponentHandler } from '../types.js';
import { adminCommand } from './admin.js';
import { gameCommand, gameModeSelect } from './game.js';
import { pingCommand } from './ping.js';

export const commands: readonly Command[] = [pingCommand, gameCommand, adminCommand];
export const components: readonly ComponentHandler[] = [gameModeSelect];
