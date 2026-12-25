/**
 * Failed sign-ins per key (client address, user name) in a sliding window, in this process. Bounded: when full, the
 * oldest key goes. Behind several replicas each keeps its own count.
 */
export class FailureLimiter {
  #seen = new Map<string, number[]>();

  constructor(readonly limit = 5, readonly windowMs = 60_000, readonly max = 10_000) {}

  #recent(key: string, now: number): number[] {
    return (this.#seen.get(key) ?? []).filter((t) => t > now - this.windowMs);
  }

  /** Attempts in the window; never more than `limit * 2`. */
  count(key: string, now = Date.now()): number {
    return this.#recent(key, now).length;
  }

  /** Seconds until the key may try again; 0 when it may now. */
  retryAfter(key: string, now = Date.now()): number {
    const hits = this.#recent(key, now);
    return hits.length < this.limit
      ? 0
      : Math.max(1, Math.ceil((hits[hits.length - this.limit] + this.windowMs - now) / 1000));
  }

  /** Counts an attempt before its password is checked, so parallel guesses cannot outrun the count. */
  hit(key: string, now = Date.now()): void {
    const hits = [...this.#recent(key, now), now].slice(-this.limit * 2);
    this.#seen.delete(key);
    if (this.#seen.size >= this.max) this.#seen.delete(this.#seen.keys().next().value!);
    this.#seen.set(key, hits);
  }

  clear(key: string): void {
    this.#seen.delete(key);
  }
}
