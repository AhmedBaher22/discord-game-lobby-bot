import type { Command } from '../types.js';
import { adminCommand } from './admin.js';
import { pingCommand } from './ping.js';

export const commands: readonly Command[] = [pingCommand, adminCommand];
