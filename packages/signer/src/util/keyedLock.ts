/**
 * One in-process lock per key, as a promise chain (like Lodestar's `checkAndInsert*`).
 * Calls for the same key run one at a time in call order; different keys run concurrently.
 * The lock is released when `fn` settles, whether it resolves or rejects.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key);
    let release: () => void = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(key, current);

    try {
      if (previous !== undefined) {
        await previous;
      }
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === current) {
        this.tails.delete(key);
      }
    }
  }

  /** Number of keys with a held or queued lock. For tests and diagnostics. */
  get size(): number {
    return this.tails.size;
  }
}
