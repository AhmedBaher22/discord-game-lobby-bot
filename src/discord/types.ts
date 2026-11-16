import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
  RESTPostAPIContextMenuApplicationCommandsJSONBody,
  AnySelectMenuInteraction,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db } from '../db/client.js';
import type { Logger } from '../logger.js';
import type { PlayerRuntime } from './players/runtime.js';

export interface AppContext {
  client: Client;
  db: Db;
  redis: Redis;
  queue: Queue;
  logger: Logger;
  players: PlayerRuntime;
}

/**
 * Discord wants an answer within 3 seconds. A command declares how it answers, and the router
 * defers for it, so slow work can't time out.
 */
export type DeferMode = 'ephemeral' | 'public' | 'none';

export interface Command {
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  /** 'global' commands work in DMs. 'guild' commands deploy to the test server during development. */
  deploy: 'global' | 'guild';
  defer: DeferMode;
  execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction, ctx: AppContext): Promise<void>;
}

/** A right-click action on a member, under Apps. Always answered privately. */
export interface UserMenuCommand {
  data: RESTPostAPIContextMenuApplicationCommandsJSONBody;
  deploy: 'global' | 'guild';
  execute(interaction: UserContextMenuCommandInteraction, ctx: AppContext): Promise<void>;
}

export type ComponentInteraction =
  ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

/** Handles custom IDs of the form feature:action:id. The ID only finds records and proves nothing. */
export interface ComponentHandler {
  feature: string;
  action: string;
  execute(
    interaction: ComponentInteraction,
    id: string | undefined,
    ctx: AppContext,
  ): Promise<void>;
}
