export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  limitPerWindow?: number;
  writeLimitPerWindow?: number;
  windowMs?: number;
}

interface Bucket {
  windowStart: number;
  count: number;
  writes: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly limitPerWindow: number;
  private readonly writeLimitPerWindow: number;
  private readonly windowMs: number;

  constructor(options: RateLimiterOptions = {}) {
    this.limitPerWindow = options.limitPerWindow ?? 60;
    this.writeLimitPerWindow = options.writeLimitPerWindow ?? 10;
    this.windowMs = options.windowMs ?? 60_000;
  }

  hit(keyId: string, isWrite: boolean, now: number = Date.now()): RateLimitDecision {
    let bucket = this.buckets.get(keyId);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      bucket = { windowStart: now, count: 0, writes: 0 };
      this.buckets.set(keyId, bucket);
    }
    bucket.count += 1;
    if (isWrite) {
      bucket.writes += 1;
    }
    const overLimit = bucket.count > this.limitPerWindow ||
      (isWrite && bucket.writes > this.writeLimitPerWindow);
    if (!overLimit) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((bucket.windowStart + this.windowMs - now) / 1000),
    );
    return { allowed: false, retryAfterSeconds };
  }
}
