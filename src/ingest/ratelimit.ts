export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

/** Swappable so a shared store can replace the in-memory one if the service is scaled out. */
export interface RateLimiter {
  hit(key: string, now?: number): RateLimitResult;
}

/**
 * Fixed-window counter per key, held in process memory. Correct only while the
 * service runs as a single instance.
 */
export class MemoryRateLimiter implements RateLimiter {
  private counts = new Map<string, { window: number; count: number }>();
  private lastSweep = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  hit(key: string, now = Date.now()): RateLimitResult {
    const window = Math.floor(now / this.windowMs);
    if (window !== this.lastSweep) this.sweep(window);
    const entry = this.counts.get(key);
    if (!entry || entry.window !== window) {
      this.counts.set(key, { window, count: 1 });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    entry.count += 1;
    if (entry.count <= this.limit) return { allowed: true, retryAfterSeconds: 0 };
    const retryAfterSeconds = Math.max(1, Math.ceil(((window + 1) * this.windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  /** Drops counters from past windows so memory tracks only currently active addresses. */
  private sweep(window: number) {
    for (const [key, entry] of this.counts) {
      if (entry.window !== window) this.counts.delete(key);
    }
    this.lastSweep = window;
  }
}
