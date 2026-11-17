import {LockQueueMetrics} from "../metrics.js";

type QueueItem = {
  /** Resolves when this item is at the head of its queue, i.e. it holds the lock */
  ready: Promise<void>;
  /** Resolves `ready`. Called once: at enqueue if the queue was empty, else by the item ahead when it settles. */
  wake: () => void;
};

/**
 * One in-process lock per key (like Lodestar's `checkAndInsert*`).
 * Calls for the same key run one at a time in call order; different keys run concurrently.
 * The lock is released when `fn` settles, whether it resolves or rejects.
 */
export class LockQueue {
  /** Per key: every call not yet settled, in call order. Index 0 holds the lock, the rest wait. */
  private readonly queues = new Map<string, QueueItem[]>();

  constructor(private readonly metrics?: LockQueueMetrics) {}

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let wake: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      wake = resolve;
    });

    // Add at the tail; woken at once if nothing is ahead
    let queue = this.queues.get(key);
    this.metrics?.lockQueueDepth.observe(queue?.length ?? 0);
    if (queue === undefined) {
      queue = [];
      this.queues.set(key, queue);
      this.metrics?.lockKeys.set(this.queues.size);
      wake();
    }
    queue.push({ready, wake});

    const waitStart = performance.now();
    await ready;
    this.metrics?.lockWaitSeconds.observe((performance.now() - waitStart) / 1000);

    try {
      return await fn();
    } finally {
      // Remove this item (the head) and wake the next one, or drop the key
      queue.shift();
      const next = queue[0];
      if (next !== undefined) {
        next.wake();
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
    return this.queues.get(key)?.length ?? 0;
  }
}
