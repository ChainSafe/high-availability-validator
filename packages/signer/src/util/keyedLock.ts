import {KeyedLockMetrics} from "../metrics.js";

interface LockQueue {
  /** Settles when the last call in the queue settles */
  tail: Promise<void>;
  /** Calls held or queued, the running one included */
  depth: number;
}

/**
 * One in-process lock per key, as a promise chain (like Lodestar's `checkAndInsert*`).
 * Calls for the same key run one at a time in call order; different keys run concurrently.
 * The lock is released when `fn` settles, whether it resolves or rejects.
 */
export class KeyedLock {
  private readonly queues = new Map<string, LockQueue>();

  constructor(private readonly metrics?: KeyedLockMetrics) {}

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let release: () => void = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    let queue = this.queues.get(key);
    const previous = queue?.tail;
    const ahead = queue?.depth ?? 0;
    if (queue === undefined) {
      queue = {tail: current, depth: 1};
      this.queues.set(key, queue);
    } else {
      queue.tail = current;
      queue.depth++;
    }
    this.metrics?.lockQueueDepth.observe(ahead);
    this.metrics?.lockKeys.set(this.queues.size);

    const waitStart = performance.now();
    try {
      await previous;
      this.metrics?.lockWaitSeconds.observe((performance.now() - waitStart) / 1000);
      return await fn();
    } finally {
      release();
      queue.depth--;
      if (queue.depth === 0) {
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
    return this.queues.get(key)?.depth ?? 0;
  }
}
