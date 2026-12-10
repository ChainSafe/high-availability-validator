import {afterEach, describe, expect, it, vi} from "vitest";
import {SecretKey} from "@chainsafe/blst";
import {ClockUnavailableError, QuorumClock, SystemClock} from "@lodestar/clock";
import {createChainConfig} from "@lodestar/config";
import {
  DOMAIN_AGGREGATE_AND_PROOF,
  DOMAIN_SELECTION_PROOF,
  DOMAIN_VOLUNTARY_EXIT,
  ForkName,
  SLOTS_PER_EPOCH,
} from "@lodestar/params";
import {gloas, phase0, ssz} from "@lodestar/types";
import {StoreClock} from "../../../src/clock.js";
import {FUTURE_TOLERANCE_MS, META_KEY, TIME_SAMPLE_MAX_AGE_MS} from "../../../src/constants.js";
import {IHistoryStore} from "../../../src/historyStore/interface.js";
import {InterchangeV5} from "../../../src/historyStore/segment.js";
import {MemoryHistoryStore} from "../../../src/historyStore/stores/memory.js";
import {blockKey, encodeMetaRecord} from "../../../src/slashingProtection/records.js";
import {KeyScheme} from "../../../src/types.js";
import {SignerError, SignerErrorCode} from "../../../src/util/errors.js";
import {deferred, flushMicrotasks} from "../../utils/defer.js";
import {
  beaconConfig,
  forkInfoAt,
  forkInfoWithVersion,
  refComputeDomain,
  refSigningRoot,
  verifySignature,
} from "../../utils/lodestar.js";
import {fromUtf8, root} from "../../utils/roots.js";
import {
  ALL_FORKS_CONFIG,
  GENESIS_TIME,
  GVR,
  TestSignerOptions,
  createTestSigner,
  secretKeyBytes,
} from "../../utils/signer.js";

const SLOT = 1000;
const config = beaconConfig(ALL_FORKS_CONFIG);
const SLOT_MS = ALL_FORKS_CONFIG.SLOT_DURATION_MS;

function header(slot: number, n = 1): phase0.BeaconBlockHeader {
  return {slot, proposerIndex: 1, parentRoot: root(n), stateRoot: root(2), bodyRoot: root(3)};
}

function attData(source: number, target: number, n = 1): phase0.AttestationData {
  return {
    slot: target * SLOTS_PER_EPOCH,
    index: 0,
    beaconBlockRoot: root(n),
    source: {epoch: source, root: root(5)},
    target: {epoch: target, root: root(6)},
  };
}

function payloadAtt(slot: number): gloas.PayloadAttestationData {
  return {...ssz.gloas.PayloadAttestationData.defaultValue(), slot};
}

async function setup(opts: TestSignerOptions = {}) {
  const ctx = await createTestSigner({atSlot: SLOT, ...opts});
  const {pubkey} = ctx.signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
  return {...ctx, pubkey};
}

async function readSegments(store: IHistoryStore): Promise<InterchangeV5[]> {
  const out: InterchangeV5[] = [];
  for await (const name of store.list()) out.push(JSON.parse(fromUtf8(await store.read(name))));
  return out;
}

describe("Signer / flows", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("Slashable", () => {
    it("identical re-sign returns the same signature without a second write", async () => {
      const {signer, pubkey, stub} = await setup();
      const fi = forkInfoAt(config, SLOT);
      const s1 = await signer.signBlock(pubkey, header(SLOT), fi);
      const s2 = await signer.signBlock(pubkey, header(SLOT), fi);
      expect(s2).toEqual(s1);
      expect(stub.count("put")).toBe(1);
    });

    it("nothing is signed when slashing protection refuses or the store fails", async () => {
      const {signer, pubkey, stub} = await setup();
      const fi = forkInfoAt(config, SLOT);
      await signer.signBlock(pubkey, header(SLOT, 1), fi);
      const sign = vi.spyOn(SecretKey.prototype, "sign");
      try {
        await expect(signer.signBlock(pubkey, header(SLOT, 2), fi)).rejects.toMatchObject({
          code: SignerErrorCode.SIGNING_REFUSED,
        });
        stub.putHook = async () => {
          throw Error("down");
        };
        await expect(signer.signBlock(pubkey, header(SLOT - 1), fi)).rejects.toMatchObject({
          code: SignerErrorCode.STORE_UNAVAILABLE,
        });
        await expect(
          signer.signAttestation(pubkey, attData(1, 2), forkInfoAt(config, 2 * SLOTS_PER_EPOCH))
        ).rejects.toMatchObject({
          code: SignerErrorCode.STORE_UNAVAILABLE,
        });
        expect(sign).not.toHaveBeenCalled();
      } finally {
        sign.mockRestore();
      }
    });

    it("double proposal → SIGNING_REFUSED", async () => {
      const {signer, pubkey} = await setup();
      const fi = forkInfoAt(config, SLOT);
      await signer.signBlock(pubkey, header(SLOT, 1), fi);
      await expect(signer.signBlock(pubkey, header(SLOT, 9), fi)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
    });

    it("double vote and surround → SIGNING_REFUSED", async () => {
      const {signer, pubkey} = await setup();
      const fi = forkInfoAt(config, SLOT);
      await signer.signAttestation(pubkey, attData(10, 12), fi);
      await expect(signer.signAttestation(pubkey, attData(10, 12, 9), fi)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      await expect(signer.signAttestation(pubkey, attData(9, 13), fi)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      await expect(signer.signAttestation(pubkey, attData(12, 13), fi)).resolves.toHaveLength(96);
    });

    it("future block beyond the time bound → EARLY_SIGNING_ATTEMPT", async () => {
      const {signer, pubkey} = await setup();
      const far = SLOT + 10;
      await expect(signer.signBlock(pubkey, header(far), forkInfoAt(config, far))).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
    });

    it("store failure → STORE_UNAVAILABLE, nothing signed", async () => {
      const {signer, pubkey, stub} = await setup();
      stub.putHook = async () => {
        throw Error("down");
      };
      await expect(signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT))).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
    });

    it("forkInfo or signingRoot mismatch → BAD_REQUEST before any store write", async () => {
      const {signer, pubkey, stub} = await setup();
      const before = stub.calls.length;
      await expect(
        signer.signBlock(pubkey, header(SLOT), forkInfoWithVersion(Uint8Array.from([1, 2, 3, 4])))
      ).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
      await expect(
        signer.signAttestation(pubkey, attData(1, 2), forkInfoAt(config, SLOT), root(1))
      ).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
      expect(stub.calls.slice(before).filter((c) => c.op === "put")).toHaveLength(0);
    });

    it("source epoch must be a valid epoch", async () => {
      const {signer, pubkey} = await setup();
      await expect(signer.signAttestation(pubkey, attData(-1, 2), forkInfoAt(config, SLOT))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("removeKey during an in-flight sign: the call completes", async () => {
      const {signer, pubkey, stub} = await setup();
      const gate = deferred<void>();
      stub.getHook = async (_k, next) => {
        await gate.promise;
        return next();
      };
      const p = signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT));
      await flushMicrotasks();
      expect(signer.removeKey(pubkey)).toBe(true);
      gate.resolve();
      await expect(p).resolves.toHaveLength(96);
      await expect(signer.signBlock(pubkey, header(SLOT + 1), forkInfoAt(config, SLOT))).rejects.toMatchObject({
        code: SignerErrorCode.KEY_NOT_FOUND,
      });
    });

    it("the secret is copied: zeroing the caller's buffer does not affect signing", async () => {
      const ctx = await createTestSigner({atSlot: SLOT});
      const sk = secretKeyBytes(5);
      const {pubkey} = ctx.signer.addKey({scheme: KeyScheme.bls12381, secretKey: sk});
      sk.fill(0);
      const fi = forkInfoAt(config, SLOT);
      const sig = await ctx.signer.signAggregationSlot(pubkey, SLOT, fi);
      const domain = config.getDomain(SLOT, DOMAIN_SELECTION_PROOF);
      expect(verifySignature(pubkey, refSigningRoot(ssz.Slot, SLOT, domain), sig)).toBe(true);
    });

    it("close waits for an in-flight sign", async () => {
      const {signer, pubkey, stub} = await setup();
      const gate = deferred<void>();
      stub.putHook = async (_k, _v, _e, next) => {
        await gate.promise;
        return next();
      };
      const p = signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT));
      let closed = false;
      const closing = signer.close().then(() => {
        closed = true;
      });
      await flushMicrotasks();
      expect(closed).toBe(false);
      await expect(signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT))).rejects.toMatchObject({
        code: SignerErrorCode.INTERNAL,
      });
      gate.resolve();
      await expect(p).resolves.toHaveLength(96);
      await closing;
    });
  });

  describe("history", () => {
    it("appends only entries that wrote; final flush on close", async () => {
      const history = new MemoryHistoryStore();
      const {signer, pubkey} = await setup({history: {store: history, retentionDays: 0}});
      const fi = forkInfoAt(config, SLOT);
      await signer.signBlock(pubkey, header(SLOT), fi);
      await signer.signBlock(pubkey, header(SLOT), fi); // identical, no write
      await signer.signAttestation(pubkey, attData(30, 31), fi);
      await expect(signer.signBlock(pubkey, header(SLOT, 9), fi)).rejects.toThrow(); // refused
      await signer.signAggregationSlot(pubkey, SLOT, fi); // not slashable
      await signer.close();
      const segments = await readSegments(history);
      expect(segments).toHaveLength(1);
      expect(segments[0].metadata.genesis_validators_root).toBe("0x" + "42".repeat(32));
      expect(segments[0].data).toEqual([
        {
          pubkey,
          signed_blocks: [{slot: String(SLOT), signing_root: expect.stringMatching(/^0x[0-9a-f]{64}$/)}],
          signed_attestations: [
            {source_epoch: "30", target_epoch: "31", signing_root: expect.stringMatching(/^0x[0-9a-f]{64}$/)},
          ],
        },
      ]);
    });

    it("segment epoch comes from store time", async () => {
      const history = new MemoryHistoryStore();
      const {signer, pubkey} = await setup({history: {store: history, retentionDays: 0}});
      await signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT));
      await signer.close();
      const names = await Array.fromAsync(history.list());
      expect(names[0]).toMatch(new RegExp(`^history/${String(Math.floor(SLOT / SLOTS_PER_EPOCH)).padStart(10, "0")}/`));
    });

    it("a failing or hanging history store never fails or delays a sign call", async () => {
      vi.useFakeTimers();
      const broken: IHistoryStore = {
        append: () => new Promise(() => {}),
        list: async function* () {},
        read: async () => {
          throw Error("down");
        },
        remove: async () => {
          throw Error("down");
        },
      };
      const {signer, pubkey} = await setup({history: {store: broken, retentionDays: 1}});
      const fi = forkInfoAt(config, SLOT);
      await signer.signBlock(pubkey, header(SLOT), fi);
      await vi.advanceTimersByTimeAsync(12_000); // flush starts and hangs
      // sign calls still complete immediately
      await expect(signer.signBlock(pubkey, header(SLOT - 1), fi)).resolves.toHaveLength(96);
      const closing = signer.close();
      await vi.advanceTimersByTimeAsync(5000);
      await closing;
    });
  });

  describe("slot guards", () => {
    const tolerance = FUTURE_TOLERANCE_MS / SLOT_MS;

    function prefs(slot: number): gloas.ProposerPreferences {
      return {...ssz.gloas.ProposerPreferences.defaultValue(), proposalSlot: slot};
    }
    function envelope(slot: number): gloas.ExecutionPayloadEnvelope {
      const e = ssz.gloas.ExecutionPayloadEnvelope.defaultValue();
      e.payload.slotNumber = slot;
      return e;
    }

    it("not future: allowed at exactly now + tolerance, refused 1 ms later", async () => {
      // Start one millisecond before the acceptance boundary, then advance normally.
      const {signer, pubkey, advanceMonotonic} = await setup({atSlot: SLOT + 1 - tolerance - 1 / SLOT_MS});
      const fi = forkInfoAt(config, SLOT + 1);
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT + 2), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT + 1), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signExecutionPayloadEnvelope(pubkey, envelope(SLOT + 1), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      advanceMonotonic(1);
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT + 1), fi)).resolves.toHaveLength(96);
      await expect(signer.signExecutionPayloadEnvelope(pubkey, envelope(SLOT + 1), fi)).resolves.toHaveLength(96);
    });

    it("not future: past slots are allowed", async () => {
      const {signer, pubkey} = await setup();
      await expect(
        signer.signPayloadAttestation(pubkey, payloadAtt(SLOT - 5), forkInfoAt(config, SLOT))
      ).resolves.toHaveLength(96);
    });

    it("future only: current slot refused, next slot allowed until it starts", async () => {
      const {signer, pubkey, advanceMonotonic} = await setup({atSlot: SLOT});
      const fi = forkInfoAt(config, SLOT);
      await expect(signer.signProposerPreferences(pubkey, prefs(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signProposerPreferences(pubkey, prefs(SLOT - 1), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signProposerPreferences(pubkey, prefs(SLOT + 1), fi)).resolves.toHaveLength(96);
      advanceMonotonic(SLOT_MS - 1);
      await expect(signer.signProposerPreferences(pubkey, prefs(SLOT + 1), fi)).resolves.toHaveLength(96);
      advanceMonotonic(1);
      await expect(signer.signProposerPreferences(pubkey, prefs(SLOT + 1), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("sample within the max age is used without a store read", async () => {
      const {signer, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS);
      const reads = stub.count("get");
      await signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), forkInfoAt(config, SLOT));
      expect(stub.count("get")).toBe(reads);
    });

    it("an expired sample refuses synchronously without reading meta during signing", async () => {
      const {signer, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS + 1);
      const before = stub.calls.length;
      await expect(
        signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), forkInfoAt(config, SLOT))
      ).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
      expect(stub.calls.slice(before)).toEqual([]);
    });

    it("refresh failure → STORE_UNAVAILABLE", async () => {
      const {signer, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS + 1);
      stub.getHook = async () => {
        throw Error("down");
      };
      await expect(
        signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), forkInfoAt(config, SLOT))
      ).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    });

    it("flows with a fork check refuse an expired sample without reading the store; flows without time still sign", async () => {
      const {signer, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS + 1);
      stub.getHook = async () => {
        throw Error("down");
      };
      const before = stub.calls.length;
      const fi = forkInfoAt(config, SLOT);
      // Standard: the fork range check needs the clock
      await expect(signer.signAggregationSlot(pubkey, SLOT, fi)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
      // Exit: same. Deneb is active: exits use the Capella fork version
      const exitForkInfo = forkInfoWithVersion(config.forks[ForkName.capella].version);
      await expect(signer.signVoluntaryExit(pubkey, {epoch: 1, validatorIndex: 1}, exitForkInfo)).rejects.toMatchObject(
        {
          code: SignerErrorCode.STORE_UNAVAILABLE,
        }
      );
      // Fixed domain: no time input
      await expect(
        signer.signValidatorRegistration(pubkey, ssz.bellatrix.ValidatorRegistrationV1.defaultValue())
      ).resolves.toHaveLength(96);
      expect(stub.calls.slice(before)).toEqual([]);
    });

    it("Slashable makes no extra read for time: one get and one put", async () => {
      const {signer, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS);
      const before = stub.calls.length;
      await signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT));
      expect(stub.calls.slice(before)).toEqual([
        {op: "get", key: blockKey(pubkey)},
        {op: "put", key: blockKey(pubkey)},
      ]);
    });

    it("refresh finding a different meta → STORE_UNAVAILABLE", async () => {
      const {signer, clock, pubkey, stub, advanceMonotonic} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS + 1);
      stub.getHook = async (key, next) => {
        const read = await next();
        if (key !== META_KEY) return read;
        return {...read, record: {value: encodeMetaRecord({version: 1, genesisValidatorsRoot: root(1)}), version: "x"}};
      };
      await expect((clock as StoreClock).refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
      await expect(
        signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), forkInfoAt(config, SLOT))
      ).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    });

    it("every slashing store read is a time sample", async () => {
      const {signer, pubkey, stub, advanceMonotonic, setStoreTimeMs, slotStartMs} = await setup();
      advanceMonotonic(TIME_SAMPLE_MAX_AGE_MS - 1000);
      // block sign reads block/<pubkey> → new sample
      setStoreTimeMs(slotStartMs(SLOT));
      await signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT));
      advanceMonotonic(30_000);
      const before = stub.calls.length;
      await signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), forkInfoAt(config, SLOT));
      expect(stub.calls.slice(before)).toEqual([]);
      expect(stub.calls.some((c) => c.key === blockKey(pubkey))).toBe(true);
    });
  });

  describe("injected clock (08)", () => {
    it("uses an already started clock, refuses expired time without I/O and recovers only in the background", async () => {
      vi.useFakeTimers();
      let mono = 0;
      const anchor = GENESIS_TIME * 1000 + SLOT * SLOT_MS - 3000;
      const sample = vi.fn(async () => ({earliestMs: anchor + mono, latestMs: anchor + mono + 10, monotonicMs: mono}));
      const clock = new QuorumClock({
        sources: Array.from({length: 5}, (_, i) => ({operatorId: `${i}`, sample})),
        monotonicNowMs: () => mono,
        maxDriftPpm: 500,
        maxSampleAgeMs: 2000,
        refreshIntervalMs: 1000,
        sourceTimeoutMs: 100,
        jitterRatio: 0,
      });
      try {
        await expect(setup({clock})).rejects.toMatchObject({code: SignerErrorCode.TIME_UNAVAILABLE});
        expect(sample).not.toHaveBeenCalled(); // Signer.init does not start an application-owned clock.
        await clock.start();
        const {signer, pubkey, stub} = await setup({clock});
        mono = 1500; // The next slot is now signable, above the captured boot floor.
        try {
          const fi = forkInfoAt(config, SLOT);
          await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).resolves.toHaveLength(96);
          await expect(signer.signBlock(pubkey, header(SLOT), fi)).resolves.toHaveLength(96);
          expect(sample).toHaveBeenCalledTimes(5);
          mono = 2001; // Expire the anchor without running the background timer.
          expect(signer.status().ready).toBe(false);
          const before = stub.calls.length;
          await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
            code: SignerErrorCode.TIME_UNAVAILABLE,
          });
          await expect(signer.signAggregationSlot(pubkey, SLOT, fi)).rejects.toMatchObject({
            code: SignerErrorCode.TIME_UNAVAILABLE,
          });
          await expect(signer.signBlock(pubkey, header(SLOT), fi)).rejects.toMatchObject({
            code: SignerErrorCode.TIME_UNAVAILABLE,
          });
          expect(stub.calls).toHaveLength(before);
          expect(sample).toHaveBeenCalledTimes(5);
          await vi.advanceTimersByTimeAsync(1000);
          expect(sample).toHaveBeenCalledTimes(10);
          expect(signer.status().ready).toBe(true);
          await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).resolves.toHaveLength(96);
        } finally {
          await signer.close();
        }
        expect(clock.status().state).toBe("ready"); // Shared clocks are closed by their owner.
      } finally {
        await clock.close();
      }
      expect(vi.getTimerCount()).toBe(0);
    });

    function fixedClock(ms: () => number) {
      return {
        nowMs: vi.fn(() => ms()),
        nowIntervalMs: vi.fn(() => ({earliestMs: ms(), latestMs: ms()})),
        estimateNowMs: vi.fn(() => ms()),
      };
    }

    it("trusted host: SystemClock is the only time source for every flow", async () => {
      vi.useFakeTimers({toFake: ["Date"]});
      vi.setSystemTime(GENESIS_TIME * 1000 - SLOT_MS);
      const {signer, pubkey, stub, slotStartMs, setStoreTimeMs} = await setup({clock: new SystemClock()});
      vi.setSystemTime(slotStartMs(SLOT));
      const fi = forkInfoAt(config, SLOT);
      const before = stub.calls.length;

      // Store time far behind: ignored
      setStoreTimeMs(slotStartMs(1));
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).resolves.toHaveLength(96);
      await expect(signer.signAggregationSlot(pubkey, SLOT, fi)).resolves.toHaveLength(96);
      await expect(signer.signBlock(pubkey, header(SLOT), fi)).resolves.toHaveLength(96);
      // Only the slashing record itself is read and written
      expect(stub.calls.slice(before)).toEqual([
        {op: "get", key: blockKey(pubkey)},
        {op: "put", key: blockKey(pubkey)},
      ]);

      // Store time far ahead: does not permit early signing
      setStoreTimeMs(slotStartMs(SLOT + 1000));
      await expect(signer.signBlock(pubkey, header(SLOT + 10), forkInfoAt(config, SLOT + 10))).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });

      // The host clock advances: no refresh is needed
      vi.setSystemTime(slotStartMs(SLOT + 10));
      await expect(signer.signBlock(pubkey, header(SLOT + 10), forkInfoAt(config, SLOT + 10))).resolves.toHaveLength(
        96
      );
      expect(signer.status().ready).toBe(true);
    });

    it("Guarded and Standard flows take time from the clock and never read the store", async () => {
      let nowMs = 0;
      const clock = fixedClock(() => nowMs);
      const {signer, pubkey, stub, slotStartMs, setStoreTimeMs} = await setup({clock});
      nowMs = slotStartMs(SLOT);
      // Store time far behind: not used by these flows
      setStoreTimeMs(slotStartMs(1));
      const before = stub.calls.length;
      const fi = forkInfoAt(config, SLOT);
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).resolves.toHaveLength(96);
      await expect(signer.signAggregationSlot(pubkey, SLOT, fi)).resolves.toHaveLength(96);
      expect(stub.calls.slice(before)).toEqual([]);

      // Not future guard follows the clock
      nowMs = slotStartMs(SLOT) - FUTURE_TOLERANCE_MS - 1;
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("Slashable time bound uses the clock, not the store time of its read", async () => {
      let nowMs = 0;
      const clock = fixedClock(() => nowMs);
      const {signer, pubkey, slotStartMs, setStoreTimeMs} = await setup({clock});
      const fi = forkInfoAt(config, SLOT);

      // Clock before the slot, store time ahead → refused
      nowMs = slotStartMs(SLOT) - FUTURE_TOLERANCE_MS - 1;
      setStoreTimeMs(slotStartMs(SLOT + 10));
      await expect(signer.signBlock(pubkey, header(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });

      // Clock at the slot, store time behind → signed
      nowMs = slotStartMs(SLOT);
      setStoreTimeMs(slotStartMs(SLOT - 10));
      await expect(signer.signBlock(pubkey, header(SLOT), fi)).resolves.toHaveLength(96);
    });

    it("clock rejection: SignerError is passed on, ClockUnavailableError → TIME_UNAVAILABLE, anything else → INTERNAL", async () => {
      let nowMs = 0;
      const clock = fixedClock(() => nowMs);
      const {signer, pubkey, slotStartMs} = await setup({clock});
      nowMs = slotStartMs(SLOT);
      const fi = forkInfoAt(config, SLOT);

      clock.nowIntervalMs.mockImplementationOnce(() => {
        throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "no time");
      });
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
      clock.nowIntervalMs.mockImplementationOnce(() => {
        throw new ClockUnavailableError("no quorum");
      });
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.TIME_UNAVAILABLE,
      });
      clock.nowIntervalMs.mockImplementationOnce(() => {
        throw Error("broken");
      });
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.INTERNAL,
      });
    });

    it("bounded clock uses the conservative endpoint for each guard", async () => {
      let time = GENESIS_TIME * 1000 + SLOT * SLOT_MS;
      const clock = {
        ...fixedClock(() => time),
        nowIntervalMs: vi.fn(() => ({earliestMs: time - 500, latestMs: time + 500})),
      };
      const {signer, pubkey, slotStartMs} = await setup({clock});
      const fi = forkInfoAt(config, SLOT);
      time = slotStartMs(SLOT) - FUTURE_TOLERANCE_MS;
      // The midpoint alone would accept; the lower bound does not yet permit it.
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      time += 500;
      await expect(signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi)).resolves.toHaveLength(96);
      time = slotStartMs(SLOT + 1) - 1;
      const prefs = {...ssz.gloas.ProposerPreferences.defaultValue(), proposalSlot: SLOT + 1};
      await expect(signer.signProposerPreferences(pubkey, prefs, fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("the clock lower bound, not an ahead-of-time store, gates blocks and attestations before any write", async () => {
      let time = GENESIS_TIME * 1000 + SLOT * SLOT_MS;
      const clock = {
        ...fixedClock(() => time),
        nowIntervalMs: vi.fn(() => ({earliestMs: time - 100, latestMs: time + 100})),
      };
      const {signer, pubkey, stub, slotStartMs, setStoreTimeMs} = await setup({clock});
      const before = stub.count("put");
      setStoreTimeMs(slotStartMs(SLOT + 1000));
      await expect(signer.signBlock(pubkey, header(SLOT + 1), forkInfoAt(config, SLOT + 1))).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
      const target = Math.ceil((SLOT + 1) / SLOTS_PER_EPOCH);
      await expect(
        signer.signAttestation(pubkey, attData(target - 1, target), forkInfoAt(config, target * SLOTS_PER_EPOCH))
      ).rejects.toMatchObject({code: SignerErrorCode.EARLY_SIGNING_ATTEMPT});
      expect(stub.count("put")).toBe(before);

      time = slotStartMs(SLOT + 1) + 100;
      await expect(signer.signBlock(pubkey, header(SLOT + 1), forkInfoAt(config, SLOT + 1))).resolves.toHaveLength(96);
      // A store clock that is behind does not refuse: the injected clock is the only authority.
      setStoreTimeMs(slotStartMs(SLOT - 10));
      await expect(signer.signBlock(pubkey, header(SLOT + 1), forkInfoAt(config, SLOT + 1))).resolves.toHaveLength(96);
    });

    it("rechecks bounded time on a CAS retry and leaves no watermark when quorum is lost", async () => {
      let time = GENESIS_TIME * 1000 - SLOT_MS;
      const clock = {
        ...fixedClock(() => time),
        nowIntervalMs: vi.fn(() => ({earliestMs: time, latestMs: time + 100})),
      };
      const {signer, pubkey, stub, memory} = await setup({clock});
      time = GENESIS_TIME * 1000 + SLOT * SLOT_MS;
      stub.putHook = async () => {
        clock.nowIntervalMs.mockImplementation(() => {
          throw new ClockUnavailableError("No quorum");
        });
        return null;
      };
      await expect(signer.signBlock(pubkey, header(SLOT), forkInfoAt(config, SLOT))).rejects.toMatchObject({
        code: SignerErrorCode.TIME_UNAVAILABLE,
      });
      expect((await memory.get(blockKey(pubkey))).record).toBeNull();
      expect(clock.nowIntervalMs).toHaveBeenCalledTimes(4); // startup + fork check + two CAS attempts
    });

    it("reads bounded time synchronously for fork checks and refuses unavailable readings", async () => {
      let time = GENESIS_TIME * 1000 - SLOT_MS;
      const clock = {
        nowMs: () => time,
        estimateNowMs: () => null,
        nowIntervalMs: vi.fn(() => ({earliestMs: time, latestMs: time + 100})),
      };
      const {signer, pubkey} = await setup({clock});
      time = GENESIS_TIME * 1000 + SLOT * SLOT_MS;
      const fi = forkInfoAt(config, SLOT);
      await expect(signer.signBlock(pubkey, header(SLOT), fi)).resolves.toHaveLength(96);
      await expect(signer.signAggregationSlot(pubkey, SLOT, fi)).resolves.toHaveLength(96);
      clock.nowIntervalMs.mockImplementation(() => {
        throw new ClockUnavailableError("No quorum");
      });
      await expect(signer.signBlock(pubkey, header(SLOT), fi)).rejects.toMatchObject({
        code: SignerErrorCode.TIME_UNAVAILABLE,
      });
    });

    it.each([
      {earliestMs: Number.NaN, latestMs: 1},
      {earliestMs: 2, latestMs: 1},
      {earliestMs: 0, latestMs: 2001},
    ])("rejects malformed bounded clocks at startup: %j", async (interval) => {
      const clock = {...fixedClock(() => 0), nowIntervalMs: () => interval};
      await expect(setup({clock})).rejects.toMatchObject({code: SignerErrorCode.TIME_UNAVAILABLE});
    });

    it.each([Number.NaN, Infinity, -1])("rejects invalid injected time %s", async (invalid) => {
      let nowMs = GENESIS_TIME * 1000 + SLOT * SLOT_MS;
      const {signer, pubkey} = await setup({clock: fixedClock(() => nowMs)});
      nowMs = invalid;
      const fi = forkInfoAt(config, SLOT);
      for (const sign of [
        () => signer.signPayloadAttestation(pubkey, payloadAtt(SLOT), fi),
        () => signer.signAggregationSlot(pubkey, SLOT, fi),
        () => signer.signBlock(pubkey, header(SLOT), fi),
      ]) {
        await expect(sign()).rejects.toMatchObject({code: SignerErrorCode.TIME_UNAVAILABLE});
      }
      expect(signer.status().ready).toBe(false);
    });

    it("refuses the old read-per-request mode without a trusted elapsed counter", async () => {
      await expect(setup({trustElapsed: false})).rejects.toThrow("trusted elapsed counter");
    });
  });

  describe("fork range (D13)", () => {
    // altair@1 bellatrix@2 capella@3 deneb@4 electra@5; now in epoch 6 → current electra, previous deneb
    const chainConfig = createChainConfig({
      ALTAIR_FORK_EPOCH: 1,
      BELLATRIX_FORK_EPOCH: 2,
      CAPELLA_FORK_EPOCH: 3,
      DENEB_FORK_EPOCH: 4,
      ELECTRA_FORK_EPOCH: 5,
      FULU_FORK_EPOCH: Infinity,
      GLOAS_FORK_EPOCH: Infinity,
      HEZE_FORK_EPOCH: Infinity,
    });
    const cfg = beaconConfig(chainConfig);
    const now = 6 * SLOTS_PER_EPOCH + 1;

    it("previous fork allowed, older refused (Standard)", async () => {
      const {signer, pubkey} = await setup({chainConfig, atSlot: now});
      const denebStart = 4 * SLOTS_PER_EPOCH;
      await expect(signer.signAggregationSlot(pubkey, denebStart, forkInfoAt(cfg, denebStart))).resolves.toHaveLength(
        96
      );
      await expect(
        signer.signAggregationSlot(pubkey, denebStart - 1, forkInfoAt(cfg, denebStart - 1))
      ).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });

    it("Slashable: refused before any store write", async () => {
      const {signer, pubkey, stub} = await setup({chainConfig, atSlot: now});
      const old = 3 * SLOTS_PER_EPOCH;
      await expect(signer.signBlock(pubkey, header(old), forkInfoAt(cfg, old))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signAttestation(pubkey, attData(1, 3), forkInfoAt(cfg, old))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      expect(stub.count("put")).toBe(0);
    });
  });

  describe("voluntary exit domain", () => {
    // bellatrix@0 capella@5 deneb@10 electra@12
    const chainConfig = createChainConfig({
      ALTAIR_FORK_EPOCH: 0,
      BELLATRIX_FORK_EPOCH: 0,
      CAPELLA_FORK_EPOCH: 5,
      DENEB_FORK_EPOCH: 10,
      ELECTRA_FORK_EPOCH: 12,
      FULU_FORK_EPOCH: Infinity,
      GLOAS_FORK_EPOCH: Infinity,
      HEZE_FORK_EPOCH: Infinity,
    });
    const cfg = beaconConfig(chainConfig);

    it("Deneb active: exit is signed with the Capella domain", async () => {
      const {signer, pubkey} = await setup({chainConfig, atSlot: 13 * SLOTS_PER_EPOCH});
      const exit = {epoch: 12, validatorIndex: 3};
      const capella = cfg.forks[ForkName.capella].version;
      // fork_info of the signing slot (electra) does not match the exit domain
      await expect(signer.signVoluntaryExit(pubkey, exit, forkInfoAt(cfg, 12 * SLOTS_PER_EPOCH))).rejects.toMatchObject(
        {
          code: SignerErrorCode.BAD_REQUEST,
        }
      );
      const sig = await signer.signVoluntaryExit(pubkey, exit, forkInfoWithVersion(capella));
      const domain = refComputeDomain(DOMAIN_VOLUNTARY_EXIT, capella, GVR);
      expect(verifySignature(pubkey, refSigningRoot(ssz.phase0.VoluntaryExit, exit, domain), sig)).toBe(true);
    });

    it("pre-Deneb exit uses the fork at the signing slot", async () => {
      // current capella (epoch 6), previous bellatrix
      const {signer, pubkey} = await setup({chainConfig, atSlot: 6 * SLOTS_PER_EPOCH});
      const exit = {epoch: 4, validatorIndex: 3};
      const bellatrix = cfg.forks[ForkName.bellatrix].version;
      const sig = await signer.signVoluntaryExit(pubkey, exit, forkInfoWithVersion(bellatrix));
      const domain = refComputeDomain(DOMAIN_VOLUNTARY_EXIT, bellatrix, GVR);
      expect(verifySignature(pubkey, refSigningRoot(ssz.phase0.VoluntaryExit, exit, domain), sig)).toBe(true);
    });
  });

  describe("aggregate and proof type by fork", () => {
    // all to deneb at 0, electra@10; now epoch 11
    const chainConfig = createChainConfig({
      ALTAIR_FORK_EPOCH: 0,
      BELLATRIX_FORK_EPOCH: 0,
      CAPELLA_FORK_EPOCH: 0,
      DENEB_FORK_EPOCH: 0,
      ELECTRA_FORK_EPOCH: 10,
      FULU_FORK_EPOCH: Infinity,
      GLOAS_FORK_EPOCH: Infinity,
      HEZE_FORK_EPOCH: Infinity,
    });
    const cfg = beaconConfig(chainConfig);
    const now = 11 * SLOTS_PER_EPOCH;

    it("pre-electra slot uses the phase0 type", async () => {
      const {signer, pubkey} = await setup({chainConfig, atSlot: now});
      const slot = 9 * SLOTS_PER_EPOCH;
      const value = ssz.phase0.AggregateAndProof.defaultValue();
      value.aggregate.data.slot = slot;
      const sig = await signer.signAggregateAndProof(pubkey, value, forkInfoAt(cfg, slot));
      const domain = cfg.getDomain(slot, DOMAIN_AGGREGATE_AND_PROOF);
      expect(verifySignature(pubkey, refSigningRoot(ssz.phase0.AggregateAndProof, value, domain), sig)).toBe(true);
    });

    it("electra slot uses the electra type; a phase0 value is BAD_REQUEST", async () => {
      const {signer, pubkey} = await setup({chainConfig, atSlot: now});
      const slot = 10 * SLOTS_PER_EPOCH;
      const value = ssz.electra.AggregateAndProof.defaultValue();
      value.aggregate.data.slot = slot;
      const sig = await signer.signAggregateAndProof(pubkey, value, forkInfoAt(cfg, slot));
      const domain = cfg.getDomain(slot, DOMAIN_AGGREGATE_AND_PROOF);
      expect(verifySignature(pubkey, refSigningRoot(ssz.electra.AggregateAndProof, value, domain), sig)).toBe(true);

      const phase0Value = ssz.phase0.AggregateAndProof.defaultValue();
      phase0Value.aggregate.data.slot = slot;
      await expect(signer.signAggregateAndProof(pubkey, phase0Value, forkInfoAt(cfg, slot))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });
  });
});
