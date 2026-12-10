import {afterEach, describe, expect, it} from "vitest";
import {DEFAULT_TIME_SOURCES, NodeClock, createClock} from "../../../src/node/clock.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {fakeTimeSources} from "../../utils/clock.js";
import {testLogger} from "../../utils/node.js";

/** What a TEE's platform says of itself: its host is not trusted */
const enclave = Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false});
const OPERATORS = DEFAULT_TIME_SOURCES.map((source) => source.operator);

describe("createClock", () => {
  let clock: NodeClock | undefined;

  afterEach(async () => {
    await clock?.close();
    clock = undefined;
  });

  it("tries again when the first round has no quorum", async () => {
    const fake = fakeTimeSources(
      Object.fromEntries(OPERATORS.slice(0, 3).map((operator) => [operator, {silent: true}]))
    );
    const starting = createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: fake.create,
      startRetryMs: 50,
    });
    setTimeout(() => {
      fake.operators = {};
    }, 20);
    clock = await starting;
    expect(() => clock?.clock.nowIntervalMs()).not.toThrow();
  });
});
