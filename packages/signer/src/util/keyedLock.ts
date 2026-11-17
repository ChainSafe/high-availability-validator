import {LockQueueMetrics} from "../metrics.js";

/**
 * One in-process lock per key (like Lodestar's `checkAndInsert*`).
 * Calls for the same key run one at a time in call order; different keys run concurrently.
 * The lock is released when `fn` settles, whether it resolves or rejects.
 */
export class LockQueue {
  /** A key is present while its lock is held. The array holds the wake functions of queued calls, in call order. */
  private readonly queues = new Map<string, Array<() => void>>();

  constructor(private readonly metrics?: LockQueueMetrics) {}

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const waiters = this.queues.get(key);
    this.metrics?.lockQueueDepth.observe(waiters === undefined ? 0 : waiters.length + 1);

    const waitStart = performance.now();
    if (waiters === undefined) {
      this.queues.set(key, []);
      this.metrics?.lockKeys.set(this.queues.size);
    } else {
      // Woken by the previous holder, which hands the lock over without releasing the key
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    this.metrics?.lockWaitSeconds.observe((performance.now() - waitStart) / 1000);

    try {
      return await fn();
    } finally {
      const next = this.queues.get(key)?.shift();
      if (next !== undefined) {
        next();
      } else {
        this.queues.delete(key);
        this.metrics?.lockKeys.set(this.queues.size);
      }
    }
  }

  /** Number of keys with a held or queued lock */
  get size(): number {
    return this.queues.size;
  }

  /** Calls held or queued for `key`, the running one included */
  depth(key: string): number {
    const waiters = this.queues.get(key);
    return waiters === undefined ? 0 : waiters.length + 1;
  }
}
