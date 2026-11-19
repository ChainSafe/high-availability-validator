import {describe, expect, it} from "vitest";
import {combineTimeIntervals, timeSampleFromExchange} from "../../src/interval.js";
import {TimeInterval} from "../../src/types.js";

const BASE = 1_700_000_000_000;

describe("authenticated exchange interval", () => {
  it("contains receipt time for asymmetric paths, processing delays, server error and counter drift", () => {
    for (const forward of [0, 20, 400]) {
      for (const processing of [0, 100]) {
        for (const reverse of [0, 20, 400]) {
          for (const serverError of [-10, 0, 10]) {
            for (const rate of [0.9995, 1, 1.0005]) {
              const elapsed = forward + processing + reverse;
              const result = timeSampleFromExchange(
                {
                  serverTimeMs: BASE + forward + processing + serverError,
                  serverErrorMs: 10,
                  sentMonotonicMs: 1000,
                  receivedMonotonicMs: 1000 + elapsed * rate,
                },
                500
              );
              expect(result.earliestMs).toBeLessThanOrEqual(BASE + elapsed);
              expect(result.latestMs).toBeGreaterThanOrEqual(BASE + elapsed);
            }
          }
        }
      }
    }
  });

  it("rejects latency that exhausts the one-second error budget", () => {
    expect(() =>
      timeSampleFromExchange(
        {
          serverTimeMs: BASE,
          serverErrorMs: 10,
          sentMonotonicMs: 0,
          receivedMonotonicMs: 2000,
        },
        500
      )
    ).toThrow("invalid time interval");
  });
});

describe("interval quorum proof checks", () => {
  const interval = (earliestMs: number, latestMs: number): TimeInterval => ({earliestMs, latestMs});

  it("preserves all disconnected feasible regions, not a convenient narrow cluster", () => {
    const result = combineTimeIntervals([interval(0, 10), interval(0, 10), interval(0, 2), interval(8, 10)], 1);
    expect(result).toEqual(interval(0, 10));
  });

  it("counts shared endpoints as closed intervals", () => {
    expect(combineTimeIntervals([interval(0, 1), interval(1, 2), interval(1, 3), interval(8, 9)], 1)).toEqual(
      interval(1, 1)
    );
  });

  it("exhaustively contains truth for three honest intervals and any one faulty interval", () => {
    // Independent oracle: choose true time first, then all bounded intervals consistent with it.
    const all: TimeInterval[] = [];
    for (let low = 0; low <= 6; low++) {
      for (let high = low; high <= 6; high++) all.push(interval(low, high));
    }
    let checked = 0;
    for (let truth = 0; truth <= 6; truth++) {
      const honest = all.filter((value) => value.earliestMs <= truth && truth <= value.latestMs);
      for (const a of honest) {
        for (const b of honest) {
          for (const c of honest) {
            for (const faulty of all) {
              const bound = combineTimeIntervals([a, faulty, b, c], 1);
              if (bound.earliestMs > truth || bound.latestMs < truth) throw new Error(`Excluded truth ${truth}`);
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100_000);
  });
});
