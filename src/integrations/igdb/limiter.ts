export interface LimiterOptions {
  perSecond: number;
  maxInFlight: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts at most `perSecond` calls per second, evenly spaced, with at most `maxInFlight` running.
 * IGDB allows 4 per second and 8 open requests, and answers 429 beyond that.
 */
export class RateLimiter {
  private readonly spacing: number;
  private nextStart = 0;
  private inFlight = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: LimiterOptions) {
    this.spacing = 1000 / options.perSecond;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? realSleep;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.options.maxInFlight) {
      // A finishing call hands its slot straight to us, so the count never overshoots.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.inFlight += 1;
    }
    try {
      // Reserve a start slot before sleeping, so concurrent callers queue behind each other.
      const start = Math.max(this.now(), this.nextStart);
      this.nextStart = start + this.spacing;
      const delay = start - this.now();
      if (delay > 0) await this.sleep(delay);
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.inFlight -= 1;
    }
  }
}
