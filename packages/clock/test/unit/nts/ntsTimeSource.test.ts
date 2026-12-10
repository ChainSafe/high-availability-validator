import {describe, expect, it} from "vitest";
import {NtsTimeSource, NtsTimeSourceOptions} from "../../../src/index.js";
import {FakeNetwork} from "../../utils/ntsServer.js";

// The tests that need an NTS server (TLS on loopback) are in test/e2e-mainnet/nts/ntsTimeSource.test.ts

const HOST = "nts.example.test";
const DRIFT_PPM = 500;

const mono = 5_000;
// Never dialled: the options are refused before any connection
const network = new FakeNetwork();

describe("NtsTimeSource", () => {
  it("rejects invalid options", () => {
    const base: NtsTimeSourceOptions = {
      operatorId: "x",
      host: HOST,
      transport: network,
      monotonicNowMs: () => mono,
      maxDriftPpm: DRIFT_PPM,
    };
    expect(() => new NtsTimeSource({...base, operatorId: " "})).toThrow("operator ID");
    expect(() => new NtsTimeSource({...base, host: "bad host"})).toThrow("Invalid NTS-KE host");
    expect(() => new NtsTimeSource({...base, port: 0})).toThrow("Invalid NTS-KE port");
    expect(() => new NtsTimeSource({...base, maxDriftPpm: Number.NaN})).toThrow("maxDriftPpm");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: []})).toThrow("allowedNtpServers");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["host"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["host:99999"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["*"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["*.example.test:123"]})).toThrow("entry");
    expect(() => new NtsTimeSource({...base, minPollIntervalMs: 0})).toThrow("finite and positive");
    expect(() => new NtsTimeSource({...base, minPollIntervalMs: 10, maxPollIntervalMs: 5})).toThrow("polling");
    expect(() => new NtsTimeSource({...base, additionalServerErrorMs: -1})).toThrow("additionalServerErrorMs");
    expect(() => new NtsTimeSource({...base, eraPivotUnixMs: -1})).toThrow("eraPivotUnixMs");
  });
});
