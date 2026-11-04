import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Logger } from '../../logger.js';
import { RateLimiter } from './limiter.js';

export const IGDB_API = 'https://api.igdb.com/v4';
export const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const TOKEN_KEY = 'igdb:token';
/** Get a new token a day before the old one expires. */
const TOKEN_MARGIN_SECONDS = 86_400;
const MAX_RETRIES = 4;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

export class IgdbError extends Error {
  override name = 'IgdbError';
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface IgdbClientOptions {
  clientId: string;
  clientSecret: string;
  redis: Redis;
  logger: Logger;
  fetch?: typeof fetch;
  limiter?: RateLimiter;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * IGDB over Twitch app credentials. The token is cached in Redis until shortly before it expires,
 * and replaced once if IGDB rejects it. Requests are rate limited, and 429s, 5xx and network
 * errors are retried with growing delays.
 */
export class IgdbClient {
  private readonly fetch: typeof fetch;
  private readonly limiter: RateLimiter;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: IgdbClientOptions) {
    this.fetch = options.fetch ?? fetch;
    this.limiter = options.limiter ?? new RateLimiter({ perSecond: 4, maxInFlight: 8 });
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Runs an Apicalypse query and validates every result. */
  async query<T extends z.ZodType>(
    endpoint: string,
    body: string,
    schema: T,
  ): Promise<z.infer<T>[]> {
    const raw = await this.post(endpoint, body);
    const parsed = z.array(schema).safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new IgdbError(
        `IGDB ${endpoint} returned data in an unexpected shape at ${issue?.path.join('.')}: ${issue?.message}`,
      );
    }
    return parsed.data;
  }

  private async post(endpoint: string, body: string): Promise<unknown> {
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.token();
      let response: Response;
      try {
        response = await this.limiter.run(() =>
          this.fetch(`${IGDB_API}/${endpoint}`, {
            method: 'POST',
            headers: {
              'Client-ID': this.options.clientId,
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
            },
            body,
          }),
        );
      } catch (error) {
        if (attempt >= MAX_RETRIES)
          throw new IgdbError(`IGDB ${endpoint} unreachable: ${String(error)}`);
        await this.backoff(attempt, endpoint, 'network error');
        continue;
      }

      if (response.ok) return response.json();
      if (response.status === 401 && !refreshed) {
        // The cached token was revoked or expired early. Get a new one, once.
        await this.options.redis.del(TOKEN_KEY);
        refreshed = true;
        continue;
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < MAX_RETRIES) {
        await this.backoff(attempt, endpoint, `HTTP ${response.status}`);
        continue;
      }
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      throw new IgdbError(
        `IGDB ${endpoint} failed with HTTP ${response.status}: ${detail}`,
        response.status,
      );
    }
  }

  private async backoff(attempt: number, endpoint: string, reason: string): Promise<void> {
    const delay = 500 * 2 ** attempt;
    this.options.logger.warn({ endpoint, attempt, delay, reason }, 'IGDB request retrying');
    await this.sleep(delay);
  }

  private async token(): Promise<string> {
    const cached = await this.options.redis.get(TOKEN_KEY);
    if (cached) return cached;
    const params = new URLSearchParams({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      grant_type: 'client_credentials',
    });
    const response = await this.fetch(`${TWITCH_TOKEN_URL}?${params.toString()}`, {
      method: 'POST',
    });
    if (!response.ok) {
      throw new IgdbError(
        `Twitch refused the IGDB credentials (HTTP ${response.status}). Check IGDB_CLIENT_ID and IGDB_CLIENT_SECRET.`,
        response.status,
      );
    }
    const parsed = tokenSchema.safeParse(await response.json());
    if (!parsed.success)
      throw new IgdbError('Twitch returned a token response in an unexpected shape.');
    const ttl = Math.max(60, Math.floor(parsed.data.expires_in - TOKEN_MARGIN_SECONDS));
    await this.options.redis.set(TOKEN_KEY, parsed.data.access_token, 'EX', ttl);
    return parsed.data.access_token;
  }
}
