import {describe, expect, it} from "vitest";
import {randomInstanceId} from "../../../src/util/instanceId.js";

describe("util / instanceId", () => {
  it("is 16 lowercase hex chars and differs between calls", () => {
    const a = randomInstanceId();
    const b = randomInstanceId();
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(b).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toBe(b);
  });
});
