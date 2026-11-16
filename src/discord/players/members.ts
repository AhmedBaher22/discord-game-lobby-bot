import type { Client, Guild } from 'discord.js';
import type { Logger } from '../../logger.js';
import type { PlayerRuntime } from './runtime.js';

const MAX_ATTEMPTS = 4;

export interface MemberLoaderOptions {
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Discord answers a too-early request with a "rate limited" event carrying the wait. */
function retryAfterMs(error: unknown): number | undefined {
  const data = (error as { data?: { retry_after?: unknown } } | null)?.data;
  return typeof data?.retry_after === 'number' ? Math.ceil(data.retry_after * 1_000) : undefined;
}

/**
 * Loads each server's full member list, one server at a time. Discord only sends online members
 * of large servers at connect, presence updates carry no roles, and asking for all members is
 * limited to once per server every 30 seconds. Later changes arrive as member events.
 */
export class MemberLoader {
  private readonly pending: string[] = [];
  private running = false;

  constructor(
    private readonly client: Client,
    private readonly runtime: PlayerRuntime,
    private readonly logger: Logger,
    private readonly options: MemberLoaderOptions = {},
  ) {}

  enqueue(guildIds: Iterable<string>): void {
    for (const id of guildIds) if (!this.pending.includes(id)) this.pending.push(id);
    if (!this.running) void this.drain();
  }

  forget(guildId: string): void {
    this.runtime.membersLoaded.delete(guildId);
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      for (let id = this.pending.shift(); id !== undefined; id = this.pending.shift()) {
        const guild = this.client.guilds.cache.get(id);
        if (guild) await this.load(guild);
      }
    } finally {
      this.running = false;
    }
  }

  private async load(guild: Guild): Promise<void> {
    const sleep = this.options.sleep ?? defaultSleep;
    const started = Date.now();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const members = await guild.members.fetch();
        this.runtime.membersLoaded.add(guild.id);
        this.logger.info(
          { guildId: guild.id, members: members.size, ms: Date.now() - started },
          'Member list loaded',
        );
        return;
      } catch (error) {
        const wait = retryAfterMs(error);
        const last = attempt === MAX_ATTEMPTS;
        this.logger.warn(
          { err: error, guildId: guild.id, attempt, waitMs: wait },
          last ? 'Could not load the member list' : 'Member list request delayed',
        );
        if (last) return;
        await sleep(wait ?? 30_000 * attempt);
      }
    }
  }
}
