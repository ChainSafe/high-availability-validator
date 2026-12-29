import {afterEach, describe, expect, it, vi} from "vitest";
import {SecretKey} from "@chainsafe/blst";
import {ClockUnavailableError, SystemClock} from "@lodestar/clock";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {toHex} from "@lodestar/utils";
import {FUTURE_TOLERANCE_MS, META_KEY} from "../../src/constants.js";
import {MemoryHistoryStore} from "../../src/historyStore/stores/memory.js";
import {Signer, SignerOptions} from "../../src/signer.js";
import {attestationKey, encodeAttestationRecord} from "../../src/slashingProtection/records.js";
import {AttestedStatus} from "../../src/slashingProtection/types.js";
import {initSlashingStore} from "../../src/slashingStore/init.js";
import {MemorySlashingStore} from "../../src/slashingStore/stores/memory.js";
import {KeyScheme} from "../../src/types.js";
import {SignerErrorCode} from "../../src/util/errors.js";
import {deferred, flushMicrotasks} from "../utils/defer.js";
import {beaconConfig, forkInfoAt} from "../utils/lodestar.js";
import {getMockLogger} from "../utils/logger.js";
import {root, utf8} from "../utils/roots.js";
import {ALL_FORKS_CONFIG, GENESIS_TIME, GVR, createTestSigner, secretKeyBytes} from "../utils/signer.js";
import {StubSlashingStore} from "../utils/stubStore.js";

function baseOpts(store: SignerOptions["store"]): SignerOptions {
  return {
    network: {genesisValidatorsRoot: GVR, genesisTime: GENESIS_TIME, chainConfig: ALL_FORKS_CONFIG},
    store,
    clock: new SystemClock(),
    logger: getMockLogger(),
  };
}

describe("Signer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("init", () => {
    it("returns a ready instance for a store bound to the network", async () => {
      const {signer} = await createTestSigner();
      expect(signer.status()).toEqual({ready: true, keyCount: 0});
    });

    it("requires a clock: there is no default time authority", async () => {
      const store = new MemorySlashingStore();
      await initSlashingStore(store, GVR);
      const {clock: _clock, ...opts} = baseOpts(store);
      await expect(Signer.init(opts as SignerOptions)).rejects.toMatchObject({code: SignerErrorCode.INTERNAL});
    });

    it("trusted host: SystemClock needs no startup, no polling and no store read for time", async () => {
      vi.useFakeTimers();
      const store = new MemorySlashingStore();
      await initSlashingStore(store, GVR);
      const stub = new StubSlashingStore(store);
      const signer = await Signer.init(baseOpts(stub));
      expect(signer.status().ready).toBe(true);
      expect(stub.count("get")).toBe(1); // meta verification only
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(signer.status().ready).toBe(true);
      expect(stub.count("get")).toBe(1);
      await signer.close();
    });

    it("does not leave a clock timer running when initialization fails", async () => {
      vi.useFakeTimers();
      await expect(Signer.init(baseOpts(new MemorySlashingStore()))).rejects.toBeDefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects when meta is absent", async () => {
      await expect(Signer.init(baseOpts(new MemorySlashingStore()))).rejects.toMatchObject({
        code: SignerErrorCode.INTERNAL,
      });
    });

    it("rejects when meta is bound to another genesisValidatorsRoot", async () => {
      const store = new MemorySlashingStore();
      await initSlashingStore(store, root(7));
      await expect(Signer.init(baseOpts(store))).rejects.toMatchObject({code: SignerErrorCode.INTERNAL});
    });

    it("rejects when meta is corrupt", async () => {
      const store = new MemorySlashingStore();
      await store.put(META_KEY, utf8('{"version":1}'), null);
      await expect(Signer.init(baseOpts(store))).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("rejects when the store fails", async () => {
      const stub = new StubSlashingStore();
      stub.getHook = async () => {
        throw Error("down");
      };
      await expect(Signer.init(baseOpts(stub))).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    });

    it("rejects when the store read times out", async () => {
      vi.useFakeTimers();
      const stub = new StubSlashingStore();
      stub.getHook = () => new Promise(() => {});
      const p = Signer.init({...baseOpts(stub), storeTimeoutMs: 500});
      const assertion = expect(p).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
    });

    it("rejects an invalid storeTimeoutMs", async () => {
      const store = new MemorySlashingStore();
      await initSlashingStore(store, GVR);
      await expect(Signer.init({...baseOpts(store), storeTimeoutMs: 0})).rejects.toMatchObject({
        code: SignerErrorCode.INTERNAL,
      });
    });

    it("starts the history flush timer only with a history store", async () => {
      vi.useFakeTimers();
      const before = vi.getTimerCount();
      const ctx = await createTestSigner({history: {store: new MemoryHistoryStore(), retentionDays: 0}});
      expect(vi.getTimerCount()).toBe(before + 1);
      await ctx.signer.close();
      expect(vi.getTimerCount()).toBe(before);
    });
  });

  describe("boot floor", () => {
    const genesisMs = GENESIS_TIME * 1000;
    const slotMs = ALL_FORKS_CONFIG.SLOT_DURATION_MS;
    const start = (slot: number): number => genesisMs + slot * slotMs;
    const config = beaconConfig(ALL_FORKS_CONFIG);

    async function boot(latestMs: number, widthMs = 0) {
      let time = latestMs;
      const clock = {
        nowMs: () => time,
        estimateNowMs: () => time,
        nowIntervalMs: vi.fn(() => ({earliestMs: time - widthMs, latestMs: time})),
      };
      const ctx = await createTestSigner({clock});
      expect(clock.nowIntervalMs).toHaveBeenCalledTimes(1);
      const {pubkey} = ctx.signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      return {
        ...ctx,
        at: (ms: number) => {
          time = ms;
        },
        block: (slot: number) =>
          ctx.signer.signBlock(
            pubkey,
            {...ssz.phase0.BeaconBlockHeader.defaultValue(), slot},
            forkInfoAt(config, slot)
          ),
        attest: (source: number, target: number) => {
          const data = ssz.phase0.AttestationData.defaultValue();
          data.slot = target * SLOTS_PER_EPOCH;
          data.source.epoch = source;
          data.target.epoch = target;
          return ctx.signer.signAttestation(pubkey, data, forkInfoAt(config, data.slot));
        },
      };
    }

    it.each([-1, 0, 1])("upper endpoint plus tolerance at slot boundary %+d ms", async (offset) => {
      // A lower endpoint or midpoint would select the previous slot at offset 0.
      const ctx = await boot(start(100) - FUTURE_TOLERANCE_MS + offset, 2000);
      const bootSlot = offset < 0 ? 99 : 100;
      ctx.at(start(102));
      for (const slot of [bootSlot - 1, bootSlot]) {
        await expect(ctx.block(slot)).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
      }
      expect(ctx.stub.count("put")).toBe(0);
      const signature = await ctx.block(bootSlot + 1);
      expect(signature).toHaveLength(96);
      ctx.at(start(200));
      // Captured once: advancing the clock must not raise the boot floor.
      expect(await ctx.block(bootSlot + 1)).toEqual(signature);
      await ctx.signer.close();
    });

    it.each([-1, 0, 1])("upper endpoint plus tolerance at epoch boundary %+d ms", async (offset) => {
      const ctx = await boot(start(5 * SLOTS_PER_EPOCH) - FUTURE_TOLERANCE_MS + offset, 2000);
      const bootEpoch = offset < 0 ? 4 : 5;
      ctx.at(start(8 * SLOTS_PER_EPOCH));
      for (const [source, target] of [
        [bootEpoch - 1, bootEpoch - 1],
        [bootEpoch, bootEpoch],
        [bootEpoch - 1, bootEpoch + 1],
      ]) {
        await expect(ctx.attest(source, target)).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
      }
      expect(ctx.stub.count("put")).toBe(0);
      await expect(ctx.attest(bootEpoch, bootEpoch + 1)).resolves.toHaveLength(96);
      await expect(ctx.attest(bootEpoch + 1, bootEpoch + 2)).resolves.toHaveLength(96);
      await ctx.signer.close();
    });

    it("pre-genesis boot outside tolerance signs genesis duties without a startup stall", async () => {
      const ctx = await boot(genesisMs - FUTURE_TOLERANCE_MS - 1, 1000);
      ctx.at(genesisMs + 1000);
      await expect(ctx.block(0)).resolves.toHaveLength(96);
      await expect(ctx.attest(0, 0)).resolves.toHaveLength(96);
      ctx.at(start(SLOTS_PER_EPOCH) + 1000);
      await expect(ctx.attest(0, 1)).resolves.toHaveLength(96);
      await ctx.signer.close();
    });

    it.each([-FUTURE_TOLERANCE_MS, -1, 0])(
      "near genesis (%d ms), fences epoch zero then resumes with source zero",
      async (offset) => {
        const ctx = await boot(genesisMs + offset);
        ctx.at(genesisMs);
        await expect(ctx.block(0)).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
        await expect(ctx.attest(0, 0)).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
        ctx.at(start(1));
        await expect(ctx.block(1)).resolves.toHaveLength(96);
        ctx.at(start(SLOTS_PER_EPOCH));
        await expect(ctx.attest(0, 1)).resolves.toHaveLength(96);
        await ctx.signer.close();
      }
    );

    it("SystemClock enforces the same floor for trusted-host and embedded use", async () => {
      vi.useFakeTimers({toFake: ["Date"]});
      vi.setSystemTime(start(100));
      const ctx = await createTestSigner({clock: new SystemClock()});
      const {pubkey} = ctx.signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      await expect(
        ctx.signer.signBlock(
          pubkey,
          {...ssz.phase0.BeaconBlockHeader.defaultValue(), slot: 100},
          forkInfoAt(config, 100)
        )
      ).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
      vi.setSystemTime(start(101));
      await expect(
        ctx.signer.signBlock(
          pubkey,
          {...ssz.phase0.BeaconBlockHeader.defaultValue(), slot: 101},
          forkInfoAt(config, 101)
        )
      ).resolves.toHaveLength(96);
      await ctx.signer.close();
    });

    it("unavailable boot time returns no signer; recovery requires a new init with a fresh floor", async () => {
      const store = new MemorySlashingStore();
      await initSlashingStore(store, GVR);
      const stub = new StubSlashingStore(store);
      let available = false;
      const opts = {
        ...baseOpts(stub),
        clock: {
          nowMs: () => start(100),
          estimateNowMs: () => start(100),
          nowIntervalMs: () => {
            if (!available) throw new ClockUnavailableError("No quorum");
            return {earliestMs: start(100), latestMs: start(100)};
          },
        },
      };
      await expect(Signer.init(opts)).rejects.toMatchObject({code: SignerErrorCode.TIME_UNAVAILABLE});
      expect(stub.count("put")).toBe(0);
      available = true;
      const signer = await Signer.init(opts);
      const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      await expect(
        signer.signBlock(pubkey, {...ssz.phase0.BeaconBlockHeader.defaultValue(), slot: 100}, forkInfoAt(config, 100))
      ).rejects.toMatchObject({code: SignerErrorCode.BOOT_FLOOR_REFUSED});
      expect(stub.count("put")).toBe(0);
      await signer.close();
    });

    it("fails closed if adding tolerance exceeds the supported clock range", async () => {
      await expect(boot(Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({code: SignerErrorCode.TIME_UNAVAILABLE});
    });
  });

  describe("keys", () => {
    it("derives the public key from the secret", async () => {
      const {signer} = await createTestSigner();
      const sk = secretKeyBytes(1);
      const info = signer.addKey({scheme: KeyScheme.bls12381, secretKey: sk});
      expect(info).toEqual({
        pubkey: toHex(SecretKey.fromBytes(sk).toPublicKey().toBytes(true)),
        scheme: KeyScheme.bls12381,
      });
      expect(info.pubkey).toMatch(/^0x[0-9a-f]{96}$/);
      expect(signer.publicKeys()).toEqual([info]);
      expect(signer.status().keyCount).toBe(1);
    });

    it("adding the same key twice is a no-op", async () => {
      const {signer} = await createTestSigner();
      const a = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      const b = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      expect(b).toEqual(a);
      expect(signer.publicKeys()).toHaveLength(1);
    });

    it("rejects an unsupported scheme", async () => {
      const {signer} = await createTestSigner();
      expect(() =>
        signer.addKey({scheme: "pq", secretKey: secretKeyBytes(1)} as unknown as Parameters<Signer["addKey"]>[0])
      ).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });

    it.each([
      ["zero key", new Uint8Array(32)],
      ["short key", new Uint8Array(31).fill(1)],
      ["key above the curve order", new Uint8Array(32).fill(0xff)],
    ])("rejects an invalid secret (%s) without echoing it", async (_name, secretKey) => {
      const {signer} = await createTestSigner();
      let error: unknown;
      try {
        signer.addKey({scheme: KeyScheme.bls12381, secretKey});
      } catch (e) {
        error = e;
      }
      expect(error).toMatchObject({code: SignerErrorCode.BAD_REQUEST});
      expect(String((error as Error).message)).not.toContain(toHex(secretKey).slice(2));
      expect(signer.status().keyCount).toBe(0);
    });

    it("never logs the secret key", async () => {
      const {signer, logger} = await createTestSigner();
      const sk = secretKeyBytes(3);
      signer.addKey({scheme: KeyScheme.bls12381, secretKey: sk});
      const skHex = toHex(sk).slice(2);
      for (const fn of Object.values(logger)) {
        for (const call of fn.mock.calls) {
          expect(JSON.stringify(call, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain(skHex);
        }
      }
    });

    it("removeKey returns true for a known key and false otherwise; store records are kept", async () => {
      const {signer, memory} = await createTestSigner();
      const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      await memory.put(attestationKey(pubkey), encodeAttestationRecord({lowerBound: null, entries: []}), null);
      expect(signer.removeKey(pubkey)).toBe(true);
      expect(signer.removeKey(pubkey)).toBe(false);
      expect(signer.publicKeys()).toEqual([]);
      expect(memory.keys()).toContain(attestationKey(pubkey));
    });
  });

  describe("attested", () => {
    it("reports yes / no / unknown per key from the store", async () => {
      const {signer, memory} = await createTestSigner();
      const a = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)}).pubkey;
      const b = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(2)}).pubkey;
      const c = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(3)}).pubkey;
      await memory.put(
        attestationKey(a),
        encodeAttestationRecord({lowerBound: null, entries: [{sourceEpoch: 9, targetEpoch: 10, signingRoot: root(1)}]}),
        null
      );
      await memory.put(
        attestationKey(c),
        encodeAttestationRecord({lowerBound: {sourceEpoch: 20, targetEpoch: 30}, entries: []}),
        null
      );
      // b has no record
      expect(await signer.attested(10, [a, b, c])).toEqual([
        AttestedStatus.yes,
        AttestedStatus.no,
        AttestedStatus.unknown,
      ]);
      expect(await signer.attested(30, [c, a])).toEqual([AttestedStatus.yes, AttestedStatus.no]);
    });

    it("unknown pubkey → KEY_NOT_FOUND before any store read", async () => {
      const {signer, stub} = await createTestSigner();
      const a = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)}).pubkey;
      const reads = stub.count("get");
      await expect(signer.attested(1, [a, "0x" + "00".repeat(48)])).rejects.toMatchObject({
        code: SignerErrorCode.KEY_NOT_FOUND,
      });
      expect(stub.count("get")).toBe(reads);
    });

    it("store failure → STORE_UNAVAILABLE", async () => {
      const {signer, stub} = await createTestSigner();
      const a = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)}).pubkey;
      stub.getHook = async () => {
        throw Error("down");
      };
      await expect(signer.attested(1, [a])).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    });

    it("invalid epoch → BAD_REQUEST", async () => {
      const {signer} = await createTestSigner();
      await expect(signer.attested(-1, [])).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });

    it("empty pubkey list → empty result", async () => {
      const {signer} = await createTestSigner();
      await expect(signer.attested(1, [])).resolves.toEqual([]);
    });
  });

  describe("close", () => {
    it("rejects new calls with INTERNAL; status and publicKeys still answer", async () => {
      const {signer} = await createTestSigner();
      const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      await signer.close();
      expect(signer.status()).toEqual({ready: false, keyCount: 1});
      expect(signer.publicKeys()).toHaveLength(1);
      expect(() => signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(2)})).toThrow(
        expect.objectContaining({code: SignerErrorCode.INTERNAL})
      );
      expect(() => signer.removeKey(pubkey)).toThrow(expect.objectContaining({code: SignerErrorCode.INTERNAL}));
      await expect(signer.attested(1, [pubkey])).rejects.toMatchObject({code: SignerErrorCode.INTERNAL});
    });

    it("waits for in-flight calls", async () => {
      const {signer, stub} = await createTestSigner();
      const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      const gate = deferred<void>();
      stub.getHook = async (_k, next) => {
        await gate.promise;
        return next();
      };
      const inFlight = signer.attested(1, [pubkey]);
      let closed = false;
      const closing = signer.close().then(() => {
        closed = true;
      });
      await flushMicrotasks();
      expect(closed).toBe(false);
      gate.resolve();
      await expect(inFlight).resolves.toEqual([AttestedStatus.no]);
      await closing;
      expect(closed).toBe(true);
    });

    it("is idempotent and does not touch the store", async () => {
      const {signer, stub} = await createTestSigner();
      const calls = stub.calls.length;
      await Promise.all([signer.close(), signer.close()]);
      await signer.close();
      expect(stub.calls.length).toBe(calls);
    });
  });
});
