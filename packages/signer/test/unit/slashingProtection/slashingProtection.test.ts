import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {FUTURE_TOLERANCE_MS, MAX_CAS_ATTEMPTS} from "../../../src/constants.js";
import {
  attestationKey,
  blockKey,
  decodeAttestationRecord,
  decodeBlockRecord,
  encodeBlockRecord,
} from "../../../src/slashingProtection/records.js";
import {SlashingProtection} from "../../../src/slashingProtection/slashingProtection.js";
import {AttestedStatus} from "../../../src/slashingProtection/types.js";
import {SlashingStore} from "../../../src/slashingStore/slashingStore.js";
import {MemorySlashingStore} from "../../../src/slashingStore/stores/memory.js";
import {SignerErrorCode} from "../../../src/util/errors.js";
import {deferred, flushMicrotasks} from "../../utils/defer.js";
import {getMockLogger} from "../../utils/logger.js";
import {PUBKEY_A, PUBKEY_B, root, utf8} from "../../utils/roots.js";
import {StubSlashingStore} from "../../utils/stubStore.js";

const SLOT_MS = 1000;
const TIMEOUT_MS = 2000;
const R1 = root(1);
const R2 = root(2);

describe("slashingProtection / SlashingProtection", () => {
  let nowMs: number;
  let memory: MemorySlashingStore;
  let stub: StubSlashingStore;

  function makeProtection(store: StubSlashingStore | MemorySlashingStore = stub): SlashingProtection {
    return new SlashingProtection({
      store: new SlashingStore(store, TIMEOUT_MS, getMockLogger()),
      logger: getMockLogger(),
      slotStartTimeMs: (slot) => slot * SLOT_MS,
      getTimeLowerBoundMs: () => nowMs,
      bootSlot: -1, // This harness booted before genesis.
    });
  }

  async function readBlock(pubkey = PUBKEY_A): Promise<ReturnType<typeof decodeBlockRecord> | null> {
    const {record} = await memory.get(blockKey(pubkey));
    return record === null ? null : decodeBlockRecord(record.value);
  }

  beforeEach(() => {
    // Current slot 10_000
    nowMs = 10_000 * SLOT_MS;
    memory = new MemorySlashingStore({nowMs: () => nowMs});
    stub = new StubSlashingStore(memory);
  });

  it("refuses invalid lower bounds when used directly, before any block or attestation write", async () => {
    for (const lowerBoundMs of [Number.NaN, Infinity, -Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
      const protection = new SlashingProtection({
        store: new SlashingStore(stub, TIMEOUT_MS, getMockLogger()),
        logger: getMockLogger(),
        slotStartTimeMs: (slot) => slot * SLOT_MS,
        getTimeLowerBoundMs: () => lowerBoundMs,
        bootSlot: -1,
      });
      await expect(protection.checkAndSetBlock(PUBKEY_A, 100, R1)).rejects.toMatchObject({
        code: SignerErrorCode.TIME_UNAVAILABLE,
      });
      await expect(protection.checkAndSetAttestation(PUBKEY_A, 5, 6, R1)).rejects.toMatchObject({
        code: SignerErrorCode.TIME_UNAVAILABLE,
      });
    }
    expect(stub.count("put")).toBe(0);
  });

  describe("happy path", () => {
    it("block: writes, then identical re-sign does not write, conflicting is refused", async () => {
      const sp = makeProtection();
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: true});
      expect(await readBlock()).toEqual({lowerBound: null, entries: [{slot: 100, signingRoot: R1}]});
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: false});
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R2)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      expect(stub.count("put")).toBe(1);
    });

    it("attestation: writes, identical re-sign does not write, surround is refused", async () => {
      const sp = makeProtection();
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 5, 6, R1)).resolves.toEqual({wrote: true});
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 5, 6, R1)).resolves.toEqual({wrote: false});
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 4, 7, R1)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      const {record} = await memory.get(attestationKey(PUBKEY_A));
      expect(decodeAttestationRecord(record?.value ?? new Uint8Array()).entries).toHaveLength(1);
    });

    it("keys records per pubkey", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await expect(sp.checkAndSetBlock(PUBKEY_B, 100, R2)).resolves.toEqual({wrote: true});
    });

    it("one get + one put per new slashable signature", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      expect(stub.calls.map((c) => c.op)).toEqual(["get", "put"]);
    });
  });

  describe("compare-and-swap conflicts", () => {
    it("lost race, re-read finds an identical entry → wrote false", async () => {
      const a = makeProtection();
      const b = makeProtection(memory);
      let raced = false;
      stub.putHook = async (_key, _value, _expected, next) => {
        if (!raced) {
          raced = true;
          await b.checkAndSetBlock(PUBKEY_A, 100, R1);
        }
        return next();
      };
      await expect(a.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: false});
      expect(stub.count("get")).toBe(2);
      expect(stub.count("put")).toBe(1);
    });

    it("lost race, re-read finds a conflicting entry → SIGNING_REFUSED", async () => {
      const a = makeProtection();
      const b = makeProtection(memory);
      let raced = false;
      stub.putHook = async (_key, _value, _expected, next) => {
        if (!raced) {
          raced = true;
          await b.checkAndSetAttestation(PUBKEY_A, 5, 6, R2);
        }
        return next();
      };
      await expect(a.checkAndSetAttestation(PUBKEY_A, 5, 6, R1)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
    });

    it("lost race, re-read finds an unrelated new entry → retries and writes", async () => {
      const a = makeProtection();
      const b = makeProtection(memory);
      let raced = false;
      stub.putHook = async (_key, _value, _expected, next) => {
        if (!raced) {
          raced = true;
          await b.checkAndSetBlock(PUBKEY_A, 99, R2);
        }
        return next();
      };
      await expect(a.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: true});
      expect((await readBlock())?.entries.map((e) => e.slot)).toEqual([99, 100]);
    });

    it(`${MAX_CAS_ATTEMPTS} failed attempts → STORE_UNAVAILABLE`, async () => {
      stub.putHook = async () => null;
      const sp = makeProtection();
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
      expect(stub.count("get")).toBe(MAX_CAS_ATTEMPTS);
      expect(stub.count("put")).toBe(MAX_CAS_ATTEMPTS);
    });

    it("succeeds on the last attempt", async () => {
      let puts = 0;
      stub.putHook = async (_k, _v, _e, next) => (++puts < MAX_CAS_ATTEMPTS ? null : next());
      const sp = makeProtection();
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: true});
    });

    it("uses create-only put for an absent record and the read version otherwise", async () => {
      const expectedSeen: (string | null)[] = [];
      const returned: (string | null)[] = [];
      stub.putHook = async (_k, _v, expected, next) => {
        expectedSeen.push(expected);
        const v = await next();
        returned.push(v);
        return v;
      };
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await sp.checkAndSetBlock(PUBKEY_A, 101, R1);
      expect(expectedSeen).toEqual([null, returned[0]]);
    });
  });

  describe("store failures", () => {
    it("get error → STORE_UNAVAILABLE", async () => {
      stub.getHook = async () => {
        throw Error("down");
      };
      await expect(makeProtection().checkAndSetBlock(PUBKEY_A, 100, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
    });

    it("put error → STORE_UNAVAILABLE", async () => {
      stub.putHook = async () => {
        throw Error("down");
      };
      await expect(makeProtection().checkAndSetAttestation(PUBKEY_A, 1, 2, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
    });

    it("hasAttestedInEpoch get error → STORE_UNAVAILABLE", async () => {
      stub.getHook = async () => {
        throw Error("down");
      };
      await expect(makeProtection().hasAttestedInEpoch(PUBKEY_A, 1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
    });

    describe("timeouts", () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("get timeout → STORE_UNAVAILABLE and the lock is released", async () => {
        const sp = makeProtection();
        stub.getHook = () => new Promise(() => {});
        const p = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
        const assertion = expect(p).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
        await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
        await flushMicrotasks();
        stub.getHook = null;
        // Queued behind the hanging call for the same record
        const next = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
        await vi.advanceTimersByTimeAsync(1);
        await assertion;
        await expect(next).resolves.toEqual({wrote: true});
      });

      it("put timeout → STORE_UNAVAILABLE; a late put success is ignored", async () => {
        const sp = makeProtection();
        const late = deferred<void>();
        stub.putHook = async (_k, _v, _e, next) => {
          await late.promise;
          return next();
        };
        const p = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
        const assertion = expect(p).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
        await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
        await assertion;
        // The underlying write lands later; the next request sees it as an identical entry
        late.resolve();
        await flushMicrotasks();
        stub.putHook = null;
        await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: false});
      });
    });
  });

  describe("rollback detection (floor)", () => {
    it("record disappears after a write → STORE_CORRUPTED", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      stub.getHook = async () => ({record: null, serverTimeMs: nowMs});
      await expect(sp.checkAndSetBlock(PUBKEY_A, 101, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
      expect(stub.count("put")).toBe(1);
    });

    it("record with a lower high than written → STORE_CORRUPTED", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      const old = encodeBlockRecord({lowerBound: null, entries: [{slot: 50, signingRoot: R1}]});
      stub.getHook = async () => ({record: {value: old, version: "old"}, serverTimeMs: nowMs});
      await expect(sp.checkAndSetBlock(PUBKEY_A, 60, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("floor includes records only read (written by another signer)", async () => {
      const sp = makeProtection();
      const other = makeProtection(memory);
      await other.checkAndSetAttestation(PUBKEY_A, 10, 20, R1);
      // sp reads target 20 and refuses (double vote), but raises its floor to 20
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 10, 20, R2)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      stub.getHook = async () => ({record: null, serverTimeMs: nowMs});
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 30, 31, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("floor includes the lowerBound", async () => {
      const sp = makeProtection();
      await memory.put(blockKey(PUBKEY_A), encodeBlockRecord({lowerBound: 500, entries: []}), null);
      await sp.checkAndSetBlock(PUBKEY_A, 600, R1);
      const rolledBack = encodeBlockRecord({lowerBound: 500, entries: []});
      stub.getHook = async () => ({record: {value: rolledBack, version: "x"}, serverTimeMs: nowMs});
      await expect(sp.checkAndSetBlock(PUBKEY_A, 700, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("an equal high is not a rollback", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R1)).resolves.toEqual({wrote: false});
    });

    it("floors are per record key", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await expect(sp.checkAndSetBlock(PUBKEY_B, 1, R1)).resolves.toEqual({wrote: true});
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 0, 1, R1)).resolves.toEqual({wrote: true});
    });
  });

  describe("boot floor", () => {
    function restart(bootSlot: number): SlashingProtection {
      return new SlashingProtection({
        store: new SlashingStore(stub, TIMEOUT_MS, getMockLogger()),
        logger: getMockLogger(),
        slotStartTimeMs: (slot) => slot * SLOT_MS,
        getTimeLowerBoundMs: () => nowMs,
        bootSlot,
      });
    }

    it.each(["rollback", "empty"])(
      "restart with %s refuses old blocks and both attestation conflicts",
      async (state) => {
        const previous = makeProtection();
        await previous.checkAndSetBlock(PUBKEY_A, 100, R1);
        await previous.checkAndSetAttestation(PUBKEY_A, 4, 5, R1);
        const blockSnapshot = await memory.get(blockKey(PUBKEY_A));
        const attestationSnapshot = await memory.get(attestationKey(PUBKEY_A));
        await previous.checkAndSetBlock(PUBKEY_A, 160, R1);
        await previous.checkAndSetAttestation(PUBKEY_A, 5, 6, R1);
        stub.getHook = async (key) => ({
          record: state === "empty" ? null : (key === blockKey(PUBKEY_A) ? blockSnapshot : attestationSnapshot).record,
          serverTimeMs: nowMs,
        });
        // New instance, no remembered per-key maxima. Store metadata cannot recover the lost signatures.
        const rebooted = restart(6 * SLOTS_PER_EPOCH);
        const puts = stub.count("put");
        await expect(rebooted.checkAndSetBlock(PUBKEY_A, 160, R2)).rejects.toMatchObject({
          code: SignerErrorCode.BOOT_FLOOR_REFUSED,
        });
        await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 5, 6, R2)).rejects.toMatchObject({
          code: SignerErrorCode.BOOT_FLOOR_REFUSED,
        });
        await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 4, 7, R2)).rejects.toMatchObject({
          code: SignerErrorCode.BOOT_FLOOR_REFUSED,
        });
        expect(stub.count("put")).toBe(puts);
      }
    );

    it("restart fences the equal-maximum replay from 03d", async () => {
      const previous = makeProtection();
      await previous.checkAndSetBlock(PUBKEY_A, 102, R1);
      const snapshot = await memory.get(blockKey(PUBKEY_A));
      await previous.checkAndSetBlock(PUBKEY_A, 101, R1);
      stub.getHook = async () => snapshot;
      const rebooted = restart(102);
      await expect(rebooted.checkAndSetBlock(PUBKEY_A, 101, R2)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      expect(stub.count("put")).toBe(2);
    });

    it("refuses identical re-signs below the floor, including attestations whose source is too old", async () => {
      const previous = makeProtection();
      await previous.checkAndSetBlock(PUBKEY_A, 100, R1);
      await previous.checkAndSetAttestation(PUBKEY_A, 4, 5, R1);
      const rebooted = restart(5 * SLOTS_PER_EPOCH);
      await expect(rebooted.checkAndSetBlock(PUBKEY_A, 100, R1)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 4, 5, R1)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      // The still-running peer can sign a newer target with an old justified source.
      await previous.checkAndSetAttestation(PUBKEY_B, 4, 6, R1);
      await expect(rebooted.checkAndSetAttestation(PUBKEY_B, 4, 6, R1)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      expect(stub.count("put")).toBe(3);
    });

    it("a rolling restart resumes at the first allowed slot and justified source, retaining the live floor", async () => {
      const peer = makeProtection(memory);
      await peer.checkAndSetBlock(PUBKEY_A, 160, R1);
      await peer.checkAndSetAttestation(PUBKEY_A, 4, 5, R1);
      const rebooted = restart(160);
      await expect(rebooted.checkAndSetBlock(PUBKEY_A, 161, R1)).resolves.toEqual({wrote: true});
      // Wall time alone cannot release the source fence, even many epochs later.
      await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 4, 100, R2)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      await peer.checkAndSetAttestation(PUBKEY_A, 5, 6, R1);
      await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 5, 6, R1)).resolves.toEqual({wrote: false});
      await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 6, 7, R1)).resolves.toEqual({wrote: true});
      stub.getHook = async () => ({record: null, serverTimeMs: nowMs});
      await expect(rebooted.checkAndSetAttestation(PUBKEY_A, 7, 8, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("also fences keys first loaded after boot", async () => {
      const rebooted = restart(160);
      await expect(rebooted.checkAndSetBlock(PUBKEY_B, 160, R1)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      await expect(rebooted.checkAndSetAttestation(PUBKEY_B, 4, 6, R1)).rejects.toMatchObject({
        code: SignerErrorCode.BOOT_FLOOR_REFUSED,
      });
      expect(stub.count("put")).toBe(0);
    });
  });

  describe("invalid records", () => {
    it("unparseable record → STORE_CORRUPTED", async () => {
      await memory.put(blockKey(PUBKEY_A), utf8("{not json"), null);
      await expect(makeProtection().checkAndSetBlock(PUBKEY_A, 100, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });

    it("record violating ordering → STORE_CORRUPTED", async () => {
      const bad = JSON.stringify({
        lowerBound: null,
        entries: [
          {sourceEpoch: "1", targetEpoch: "3", signingRoot: "0x" + "01".repeat(32)},
          {sourceEpoch: "1", targetEpoch: "2", signingRoot: "0x" + "01".repeat(32)},
        ],
      });
      await memory.put(attestationKey(PUBKEY_A), utf8(bad), null);
      const sp = makeProtection();
      await expect(sp.checkAndSetAttestation(PUBKEY_A, 3, 4, R1)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
      await expect(sp.hasAttestedInEpoch(PUBKEY_A, 3)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_CORRUPTED,
      });
    });
  });

  describe("time bound", () => {
    const toleranceSlots = FUTURE_TOLERANCE_MS / SLOT_MS;

    it("block at exactly now + tolerance is allowed", async () => {
      const slot = 10_000 + toleranceSlots;
      await expect(makeProtection().checkAndSetBlock(PUBKEY_A, slot, R1)).resolves.toEqual({wrote: true});
    });

    it("block 1 ms past now + tolerance is refused without a write", async () => {
      nowMs -= 1;
      const slot = 10_000 + toleranceSlots;
      await expect(makeProtection().checkAndSetBlock(PUBKEY_A, slot, R1)).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
      expect(stub.count("put")).toBe(0);
    });

    it("attestation uses the first slot of the target epoch", async () => {
      const target = 50;
      const firstSlotMs = target * SLOTS_PER_EPOCH * SLOT_MS;
      nowMs = firstSlotMs - FUTURE_TOLERANCE_MS;
      await expect(makeProtection().checkAndSetAttestation(PUBKEY_A, 49, target, R1)).resolves.toEqual({wrote: true});
      nowMs = firstSlotMs - FUTURE_TOLERANCE_MS - 1;
      await expect(makeProtection().checkAndSetAttestation(PUBKEY_B, 49, target, R1)).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
    });

    it("does not use the store time", async () => {
      const slot = 10_000;
      const lowerBoundMs = nowMs;
      const protection = (): SlashingProtection =>
        new SlashingProtection({
          store: new SlashingStore(stub, TIMEOUT_MS, getMockLogger()),
          logger: getMockLogger(),
          slotStartTimeMs: (s) => s * SLOT_MS,
          getTimeLowerBoundMs: () => lowerBoundMs,
          bootSlot: -1,
        });
      // Store far ahead: does not allow an early block
      nowMs += 1000 * SLOT_MS;
      await expect(protection().checkAndSetBlock(PUBKEY_A, slot + 500, R1)).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
      // Store far behind: does not refuse a current block
      nowMs -= 2000 * SLOT_MS;
      await expect(protection().checkAndSetBlock(PUBKEY_A, slot, R1)).resolves.toEqual({wrote: true});
    });

    it("reads the time bound again in every attempt", async () => {
      // First attempt passes the time bound and loses the race; the retry sees an earlier time
      let first = true;
      stub.putHook = async (_k, _v, _e, next) => {
        if (first) {
          first = false;
          nowMs -= 10 * SLOT_MS;
          return null;
        }
        return next();
      };
      const slot = 10_000 + toleranceSlots;
      await expect(makeProtection().checkAndSetBlock(PUBKEY_A, slot, R1)).rejects.toMatchObject({
        code: SignerErrorCode.EARLY_SIGNING_ATTEMPT,
      });
      expect(stub.count("get")).toBe(2);
    });
  });

  describe("per-record lock", () => {
    it("serialises requests for the same record", async () => {
      const sp = makeProtection();
      const gate = deferred<void>();
      let gated = true;
      stub.getHook = async (_k, next) => {
        if (gated) {
          gated = false;
          await gate.promise;
        }
        return next();
      };
      const p1 = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      const p2 = sp.checkAndSetBlock(PUBKEY_A, 101, R1);
      await flushMicrotasks();
      expect(stub.count("get")).toBe(1);
      gate.resolve();
      await Promise.all([p1, p2]);
      expect(stub.calls.map((c) => c.op)).toEqual(["get", "put", "get", "put"]);
    });

    it("same record: the second request sees the first one's write", async () => {
      const sp = makeProtection();
      const p1 = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      const p2 = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await expect(p1).resolves.toEqual({wrote: true});
      await expect(p2).resolves.toEqual({wrote: false});
    });

    it("runs different records concurrently", async () => {
      const sp = makeProtection();
      const gates = new Map<string, ReturnType<typeof deferred<void>>>();
      stub.getHook = async (key, next) => {
        const gate = deferred<void>();
        gates.set(key, gate);
        await gate.promise;
        return next();
      };
      const pBlockA = sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      const pAttA = sp.checkAndSetAttestation(PUBKEY_A, 1, 2, R1);
      const pBlockB = sp.checkAndSetBlock(PUBKEY_B, 100, R1);
      await flushMicrotasks();
      expect(Array.from(gates.keys()).sort()).toEqual(
        [blockKey(PUBKEY_A), attestationKey(PUBKEY_A), blockKey(PUBKEY_B)].sort()
      );
      // Complete in reverse order
      gates.get(blockKey(PUBKEY_B))?.resolve();
      await expect(pBlockB).resolves.toEqual({wrote: true});
      gates.get(attestationKey(PUBKEY_A))?.resolve();
      await expect(pAttA).resolves.toEqual({wrote: true});
      gates.get(blockKey(PUBKEY_A))?.resolve();
      await expect(pBlockA).resolves.toEqual({wrote: true});
    });

    it("releases the lock after a refusal", async () => {
      const sp = makeProtection();
      await sp.checkAndSetBlock(PUBKEY_A, 100, R1);
      await expect(sp.checkAndSetBlock(PUBKEY_A, 100, R2)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      await expect(sp.checkAndSetBlock(PUBKEY_A, 101, R1)).resolves.toEqual({wrote: true});
    });
  });

  describe("hasAttestedInEpoch", () => {
    it("no record → no; entry → yes; below window → unknown", async () => {
      const sp = makeProtection();
      expect(await sp.hasAttestedInEpoch(PUBKEY_A, 5)).toBe(AttestedStatus.no);
      await sp.checkAndSetAttestation(PUBKEY_A, 4, 5, R1);
      expect(await sp.hasAttestedInEpoch(PUBKEY_A, 5)).toBe(AttestedStatus.yes);
      expect(await sp.hasAttestedInEpoch(PUBKEY_A, 6)).toBe(AttestedStatus.no);
    });

    it("does not write and has no time bound", async () => {
      nowMs = 0;
      const sp = makeProtection();
      expect(await sp.hasAttestedInEpoch(PUBKEY_A, 1_000_000)).toBe(AttestedStatus.no);
      expect(stub.count("put")).toBe(0);
    });
  });
});
