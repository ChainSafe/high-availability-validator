import type {NtsTimeSourceOptions} from "@lodestar/clock";
import type {NodeTimeSource} from "../../src/node/clock.js";

/** What a test changes about one operator while the clock runs */
export interface FakeOperator {
  /** The key exchange fails */
  unreachable?: boolean;
  /** No answer to a time request */
  silent?: boolean;
  /** Added to the true time */
  offsetMs?: number;
}

export interface FakeTimeSources {
  create: (options: NtsTimeSourceOptions) => NodeTimeSource;
  /** Options each source was created with, in order */
  created: NtsTimeSourceOptions[];
  /** By operator. Missing: an honest operator that answers. */
  operators: Record<string, FakeOperator>;
  closed: string[];
}

/** Time sources that answer from this machine's clock, in place of NTS over a network */
export function fakeTimeSources(operators: Record<string, FakeOperator> = {}): FakeTimeSources {
  const fake: FakeTimeSources = {
    created: [],
    operators,
    closed: [],
    create: (options) => {
      fake.created.push(options);
      const behaviour = (): FakeOperator => fake.operators[options.operatorId] ?? {};
      return {
        operatorId: options.operatorId,
        establish: async () => {
          if (behaviour().unreachable) throw new Error("no route");
        },
        sample: async () => {
          if (behaviour().unreachable || behaviour().silent) throw new Error("no answer");
          const nowMs = Date.now() + (behaviour().offsetMs ?? 0);
          return {earliestMs: nowMs - 20, latestMs: nowMs + 20, monotonicMs: options.monotonicNowMs()};
        },
        close: () => {
          fake.closed.push(options.operatorId);
        },
      };
    },
  };
  return fake;
}
