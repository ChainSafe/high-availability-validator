import fs from "node:fs";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {ForwardedPlatform} from "../../../src/platform/forwarded.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {makeChannelDir} from "../../utils/forwarder.js";
import {MOCK_EVIDENCE_FORMAT, createMockPlatform} from "../../utils/mock/platform.js";
import {UnixChannel} from "../../utils/mock/unixChannel.js";

// The tests that go through a forwarder or a socket are in test/e2e-mainnet/platform/forwarded.test.ts

describe("ForwardedPlatform (mock)", () => {
  let dir: string;
  let platform: ForwardedPlatform;

  beforeEach(() => {
    dir = makeChannelDir();
    platform = createMockPlatform(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it("returns an unsigned mock document that echoes what it was asked to bind", async () => {
    const evidence = await platform.attest({publicKey: new Uint8Array([1, 2]), nonce: new Uint8Array([3])});
    expect(evidence.format).toBe(MOCK_EVIDENCE_FORMAT);
    expect(JSON.parse(new TextDecoder().decode(evidence.data))).toEqual({
      mock: true,
      publicKey: "AQI=",
      nonce: "Aw==",
    });
  });

  it("does not trust its host unless it is told to, as only the test platform is", () => {
    const behindForwarder = new ForwardedPlatform("nitro", new UnixChannel(dir, "signer"), platform.attest);
    expect(behindForwarder.hostTrusted).toBe(false);
    expect(platform.hostTrusted).toBe(true);
    expect(new NonePlatform().hostTrusted).toBe(true);
  });
});
