import {createHash} from "node:crypto";
import {afterEach, describe, expect, it} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {gloas, phase0, ssz} from "@lodestar/types";
import {fromHex, toHex} from "@lodestar/utils";
import {StoreClock} from "../../../src/clock.js";
import {LeanVrfTree, LeanXmssKey} from "../../../src/pq/backend.js";
import {
  VRF_PROOF_SIZE,
  VRF_VALUE_SIZE,
  XMSS_DEPOSIT_PREFIX_HEX,
  XMSS_MESSAGE_SIZE,
  XMSS_PUBKEY_SIZE,
  asCanonicalXmssPubkey,
  toValidatorPubkey,
} from "../../../src/pq/constants.js";
import {IzarExecutionPayloadEnvelope} from "../../../src/pq/izarTypes.js";
import {Signer} from "../../../src/signer.js";
import {
  decodeXmssLeafRecord,
  encodeXmssLeafRecord,
  xmssLeafKey,
} from "../../../src/slashingProtection/records.js";
import {initSlashingStore} from "../../../src/slashingStore/init.js";
import {MemorySlashingStore} from "../../../src/slashingStore/stores/memory.js";
import {ForkInfo, KeyScheme} from "../../../src/types.js";
import {SignerError, SignerErrorCode} from "../../../src/util/errors.js";
import {getMockLogger} from "../../utils/logger.js";
import {root} from "../../utils/roots.js";
import {ALL_FORKS_CONFIG, GENESIS_TIME, GVR} from "../../utils/signer.js";

const PQ_FORK_VERSION = fromHex("0xef000000");
const PQ_FORK_INFO: ForkInfo = {
  fork: {previousVersion: PQ_FORK_VERSION, currentVersion: PQ_FORK_VERSION, epoch: 0},
  genesisValidatorsRoot: GVR,
};

interface MockXmssKeyHandle {
  key: LeanXmssKey;
  vrf: LeanVrfTree;
  signCalls: Array<{leaf: number; messageHex: string}>;
  pubkeyHex: string;
}

function createMockPqKey(id: number, firstLeaf = 0, lastLeaf = 8191, firstSlot = 0, lastSlot = 8191): MockXmssKeyHandle {
  const pubkeyBytes = createHash("sha256").update(`xmss-pk-${id}`).digest();
  const pubkey = new Uint8Array(XMSS_PUBKEY_SIZE);
  pubkey.set(pubkeyBytes, 0);
  pubkey.fill(id & 0xff, 32, XMSS_PUBKEY_SIZE);
  const signCalls: Array<{leaf: number; messageHex: string}> = [];

  const key: LeanXmssKey = {
    publicKey: () => new Uint8Array(pubkey),
    firstLeaf: () => firstLeaf,
    lastLeaf: () => lastLeaf,
    sign: async (message: Uint8Array, leafIndex: number) => {
      if (message.length !== XMSS_MESSAGE_SIZE) throw new Error(`Bad message length ${message.length}`);
      if (leafIndex < firstLeaf || leafIndex > lastLeaf) throw new Error(`Leaf ${leafIndex} out of range`);
      signCalls.push({leaf: leafIndex, messageHex: toHex(message)});
      const out = new Uint8Array(64);
      const digest = createHash("sha256")
        .update(pubkey)
        .update(message)
        .update(Buffer.from(String(leafIndex)))
        .digest();
      out.set(digest, 0);
      new DataView(out.buffer).setUint32(32, leafIndex, true);
      return out;
    },
  };

  const vrfRoot = new Uint8Array(VRF_VALUE_SIZE).fill((id + 17) & 0xff);
  const vrf: LeanVrfTree = {
    root: () => new Uint8Array(vrfRoot),
    firstSlot: () => firstSlot,
    lastSlot: () => lastSlot,
    proofBytes: (slot: number) => {
      if (slot < firstSlot || slot > lastSlot) throw new Error(`Slot ${slot} out of VRF range`);
      const out = new Uint8Array(VRF_PROOF_SIZE);
      const digest = createHash("sha256").update(vrfRoot).update(Buffer.from(String(slot))).digest();
      out.set(digest, 0);
      new DataView(out.buffer).setUint32(32, slot, true);
      return out;
    },
  };

  return {key, vrf, signCalls, pubkeyHex: toHex(pubkey).toLowerCase()};
}

async function createPqSigner(opts?: {
  memory?: MemorySlashingStore;
  atSlot?: number;
  bootAtSlot?: number;
  setTime?: (ms: number) => void;
}) {
  const slotMs = ALL_FORKS_CONFIG.SLOT_DURATION_MS;
  const slotStartMs = (s: number) => GENESIS_TIME * 1000 + s * slotMs;
  let storeTimeMs = slotStartMs(opts?.bootAtSlot ?? -1);
  const memory = opts?.memory ?? new MemorySlashingStore({nowMs: () => storeTimeMs});
  if (opts?.memory === undefined) {
    await initSlashingStore(memory, GVR);
  }
  const logger = getMockLogger();
  let mono = 0;
  const clock = new StoreClock({
    store: memory,
    genesisValidatorsRoot: GVR,
    logger,
    monotonicNowMs: () => mono,
  });
  const signer = await Signer.init({
    network: {
      genesisValidatorsRoot: GVR,
      genesisTime: GENESIS_TIME,
      chainConfig: ALL_FORKS_CONFIG,
      pq: {forkEpoch: 0, forkVersion: PQ_FORK_VERSION},
    },
    store: memory,
    clock,
    logger,
  });
  storeTimeMs = slotStartMs(opts?.atSlot ?? 100);
  clock.onStoreTime(storeTimeMs);
  return {
    signer,
    memory,
    clock,
    setSlot: (s: number) => {
      storeTimeMs = slotStartMs(s);
      mono += 1000;
      clock.onStoreTime(storeTimeMs);
    },
  };
}

function blockHeader(slot: number, variant = 1): phase0.BeaconBlockHeader {
  return {slot, proposerIndex: 7, parentRoot: root(variant), stateRoot: root(2), bodyRoot: root(3)};
}

function attData(source: number, target: number, variant = 1): phase0.AttestationData {
  return {
    slot: target * SLOTS_PER_EPOCH,
    index: 0,
    beaconBlockRoot: root(variant),
    source: {epoch: source, root: root(5)},
    target: {epoch: target, root: root(6)},
  };
}

function payloadAtt(slot: number, variant = 1): gloas.PayloadAttestationData {
  return {...ssz.gloas.PayloadAttestationData.defaultValue(), slot, beaconBlockRoot: root(variant)};
}

function izarEnvelope(slot: number, variant = 1) {
  const env = IzarExecutionPayloadEnvelope.defaultValue();
  env.payload.slotNumber = slot;
  env.beaconBlockRoot = root(variant);
  return env;
}

describe("leanXMSS + leanVRF post-quantum signing", () => {
  const signers: Signer[] = [];
  afterEach(async () => {
    await Promise.all(signers.splice(0).map((s) => s.close()));
  });

  it("matches orb-devnet-0 IzarExecutionPayloadEnvelope golden hashTreeRoot", () => {
    const defaultRoot = toHex(IzarExecutionPayloadEnvelope.hashTreeRoot(IzarExecutionPayloadEnvelope.defaultValue()));
    expect(defaultRoot).toBe("0xc4e88eeb90bbb403a4b2b0e3c3b28b5eaeffde141336e334987a29e981b5dac4");
  });

  it("allocates strictly monotonic OTS leaves across duties in the same slot and commits before signing", async () => {
    const slot = 2 * SLOTS_PER_EPOCH;
    const {signer, memory} = await createPqSigner({atSlot: slot});
    signers.push(signer);
    const mock = createMockPqKey(1);
    const info = signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    expect(info).toEqual({pubkey: mock.pubkeyHex, scheme: KeyScheme.leanXmss});
    expect(await signer.prepareXmssLeafRecords(true)).toEqual({initialized: 1});

    // Sign 4 distinct duties at slot (epoch 2) + 1 future proposer preference at slot + 1
    await signer.signBlock(mock.pubkeyHex, blockHeader(slot), PQ_FORK_INFO);
    await signer.signIzarExecutionPayloadEnvelope(mock.pubkeyHex, izarEnvelope(slot), PQ_FORK_INFO);
    await signer.signAttestation(mock.pubkeyHex, attData(1, 2), PQ_FORK_INFO);
    await signer.signPayloadAttestation(mock.pubkeyHex, payloadAtt(slot), PQ_FORK_INFO);
    await signer.signProposerPreferences(
      mock.pubkeyHex,
      {...ssz.gloas.ProposerPreferences.defaultValue(), proposalSlot: slot + 1},
      PQ_FORK_INFO
    );

    expect(mock.signCalls.map((c) => c.leaf)).toEqual([1, 2, 3, 4, 5]);
    const stored = await memory.get(xmssLeafKey(mock.pubkeyHex));
    expect(stored.record).not.toBeNull();
    const record = decodeXmssLeafRecord((stored.record as NonNullable<typeof stored.record>).value);
    expect(record.lastUsedLeaf).toBe(5);
    expect(record.entries.map((e) => e.leaf)).toEqual([1, 2, 3, 4, 5]);
  });

  it("supports idempotent identical-root retry without consuming a new leaf or re-signing", async () => {
    const {signer} = await createPqSigner({atSlot: 64});
    signers.push(signer);
    const mock = createMockPqKey(2);
    signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    await signer.prepareXmssLeafRecords(true);

    const hdr = blockHeader(64, 9);
    const sig1 = await signer.signBlock(mock.pubkeyHex, hdr, PQ_FORK_INFO);
    const sig2 = await signer.signBlock(mock.pubkeyHex, hdr, PQ_FORK_INFO);
    expect(toHex(sig2)).toBe(toHex(sig1));
    expect(mock.signCalls).toHaveLength(1);
    expect(mock.signCalls[0].leaf).toBe(1);

    // Same for guarded ExecutionPayloadEnvelope
    const env = izarEnvelope(64, 11);
    const envSig1 = await signer.signIzarExecutionPayloadEnvelope(mock.pubkeyHex, env, PQ_FORK_INFO);
    const envSig2 = await signer.signIzarExecutionPayloadEnvelope(mock.pubkeyHex, env, PQ_FORK_INFO);
    expect(toHex(envSig2)).toBe(toHex(envSig1));
    expect(mock.signCalls).toHaveLength(2);
    expect(mock.signCalls[1].leaf).toBe(2);
  });

  it("refuses divergent roots for same duty (blocks, attestations, envelopes, PTC) without wasting a leaf", async () => {
    const {signer, memory} = await createPqSigner({atSlot: 64});
    signers.push(signer);
    const mock = createMockPqKey(3);
    signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    await signer.prepareXmssLeafRecords(true);

    await signer.signBlock(mock.pubkeyHex, blockHeader(64, 1), PQ_FORK_INFO);
    await expect(signer.signBlock(mock.pubkeyHex, blockHeader(64, 2), PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });

    await signer.signIzarExecutionPayloadEnvelope(mock.pubkeyHex, izarEnvelope(64, 1), PQ_FORK_INFO);
    await expect(
      signer.signIzarExecutionPayloadEnvelope(mock.pubkeyHex, izarEnvelope(64, 2), PQ_FORK_INFO)
    ).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });

    await signer.signPayloadAttestation(mock.pubkeyHex, payloadAtt(64, 1), PQ_FORK_INFO);
    await expect(signer.signPayloadAttestation(mock.pubkeyHex, payloadAtt(64, 2), PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });

    // Only 3 leaves consumed across the 3 honest duties; 0 wasted on the 3 divergent refusals
    const stored = await memory.get(xmssLeafKey(mock.pubkeyHex));
    const record = decodeXmssLeafRecord((stored.record as NonNullable<typeof stored.record>).value);
    expect(record.lastUsedLeaf).toBe(3);
    expect(mock.signCalls).toHaveLength(3);
  });

  it("shares identical slashing & leaf records between 40-byte XMSS pubkey and 48-byte zero-prefixed beacon ID", async () => {
    const {signer} = await createPqSigner({atSlot: 64});
    signers.push(signer);
    const mock = createMockPqKey(4);
    signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    await signer.prepareXmssLeafRecords(true);

    const beaconId = toHex(toValidatorPubkey(mock.key.publicKey()));
    expect(beaconId).toBe(`0x${XMSS_DEPOSIT_PREFIX_HEX}${mock.pubkeyHex.slice(2)}`);
    expect(asCanonicalXmssPubkey(beaconId)).toBe(mock.pubkeyHex);

    await signer.signBlock(mock.pubkeyHex, blockHeader(64, 1), PQ_FORK_INFO);
    // Attempt divergent block via 48-byte alias -> MUST be refused
    await expect(signer.signBlock(beaconId, blockHeader(64, 2), PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });
    // Identical retry via 48-byte alias -> returns exact cached signature, zero extra leaf
    await signer.signBlock(beaconId, blockHeader(64, 1), PQ_FORK_INFO);
    expect(mock.signCalls).toHaveLength(1);
  });

  it("refuses uninitialized keys without initialize=true and never resets existing leaf counters on restart", async () => {
    const {signer: s1, memory, setSlot} = await createPqSigner({atSlot: 64});
    signers.push(s1);
    const mock = createMockPqKey(5);
    s1.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});

    await expect(s1.prepareXmssLeafRecords(false)).rejects.toMatchObject({
      code: SignerErrorCode.STORE_CORRUPTED,
    });
    expect(await s1.prepareXmssLeafRecords(true)).toEqual({initialized: 1});
    await s1.signBlock(mock.pubkeyHex, blockHeader(64, 1), PQ_FORK_INFO);
    setSlot(65);
    await s1.signBlock(mock.pubkeyHex, blockHeader(65, 1), PQ_FORK_INFO);
    await s1.close();

    // Restart second Signer against the same store with initialize=true -> MUST NOT reset leaf counter
    // Boot at slot 65, then advance to slot 66 (above boot floor)
    setSlot(65);
    const {signer: s2, setSlot: setSlot2} = await createPqSigner({memory, atSlot: 65});
    signers.push(s2);
    const mock2 = createMockPqKey(5);
    s2.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock2.key, vrfTree: mock2.vrf});
    expect(await s2.prepareXmssLeafRecords(true)).toEqual({initialized: 0});
    setSlot(66);
    setSlot2(66);
    await s2.signBlock(mock2.pubkeyHex, blockHeader(66, 1), PQ_FORK_INFO);
    expect(mock2.signCalls.map((c) => c.leaf)).toEqual([3]);
  });

  it("refuses when XMSS leaves are exhausted and detects store rollback", async () => {
    const {signer, memory, setSlot} = await createPqSigner({atSlot: 64});
    signers.push(signer);
    const mock = createMockPqKey(6, 0, 2);
    signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    await signer.prepareXmssLeafRecords(true);

    await signer.signBlock(mock.pubkeyHex, blockHeader(64), PQ_FORK_INFO); // leaf 1
    setSlot(65);
    await signer.signBlock(mock.pubkeyHex, blockHeader(65), PQ_FORK_INFO); // leaf 2
    setSlot(66);
    await expect(signer.signBlock(mock.pubkeyHex, blockHeader(66), PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });

    // Simulate external store rollback of lastUsedLeaf from 2 -> 1
    const key = xmssLeafKey(mock.pubkeyHex);
    const current = await memory.get(key);
    const rolledBack = encodeXmssLeafRecord({lastUsedLeaf: 1, firstLeaf: 0, lastLeaf: 2, entries: []});
    await memory.put(key, rolledBack, current.record?.version ?? null);
    setSlot(67);
    await expect(signer.signBlock(mock.pubkeyHex, blockHeader(67), PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.STORE_CORRUPTED,
    });
  });

  it("coordinates 2 active-active replicas via CAS with zero duplicate leaves and at-most-one winner on conflict", async () => {
    let sharedSlot = 60;
    const shared = new MemorySlashingStore({
      nowMs: () => GENESIS_TIME * 1000 + sharedSlot * ALL_FORKS_CONFIG.SLOT_DURATION_MS,
    });
    await initSlashingStore(shared, GVR);
    const {signer: r1, setSlot: setSlot1} = await createPqSigner({memory: shared, atSlot: 60});
    const {signer: r2, setSlot: setSlot2} = await createPqSigner({memory: shared, atSlot: 60});
    signers.push(r1, r2);

    const k1 = createMockPqKey(7);
    const k2 = createMockPqKey(7);
    r1.addKey({scheme: KeyScheme.leanXmss, xmssKey: k1.key, vrfTree: k1.vrf});
    r2.addKey({scheme: KeyScheme.leanXmss, xmssKey: k2.key, vrfTree: k2.vrf});
    await Promise.all([r1.prepareXmssLeafRecords(true), r2.prepareXmssLeafRecords(true)]);

    // Advance both replicas to slot 64 (above boot floor 60)
    sharedSlot = 64;
    setSlot1(64);
    setSlot2(64);

    // Race two DIFFERENT duties concurrently across both replicas -> must allocate distinct leaves {1, 2}
    await Promise.all([
      r1.signBlock(k1.pubkeyHex, blockHeader(64, 1), PQ_FORK_INFO),
      r2.signIzarExecutionPayloadEnvelope(k2.pubkeyHex, izarEnvelope(64, 1), PQ_FORK_INFO),
    ]);
    const leaves = [...k1.signCalls, ...k2.signCalls].map((c) => c.leaf).sort((a, b) => a - b);
    expect(leaves).toEqual([1, 2]);

    // Advance both replicas to slot 65 and race two DIVERGENT blocks -> exactly one wins, other gets SIGNING_REFUSED
    sharedSlot = 65;
    setSlot1(65);
    setSlot2(65);
    const raceResults = await Promise.allSettled([
      r1.signBlock(k1.pubkeyHex, blockHeader(65, 1), PQ_FORK_INFO),
      r2.signBlock(k2.pubkeyHex, blockHeader(65, 2), PQ_FORK_INFO),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === "fulfilled");
    const rejected = raceResults.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(SignerError);
    expect((rejected[0].reason as SignerError).code).toBe(SignerErrorCode.SIGNING_REFUSED);
  });

  it("produces deterministic 1320-byte RANDAO_VRF proofs without consuming XMSS leaves", async () => {
    const {signer, memory} = await createPqSigner({atSlot: 64});
    signers.push(signer);
    const mock = createMockPqKey(8, 0, 8191, 0, 100);
    signer.addKey({scheme: KeyScheme.leanXmss, xmssKey: mock.key, vrfTree: mock.vrf});
    await signer.prepareXmssLeafRecords(true);

    const p1 = await signer.signRandaoVrf(mock.pubkeyHex, 64, PQ_FORK_INFO);
    const p2 = await signer.signRandaoVrf(mock.pubkeyHex, 64, PQ_FORK_INFO);
    expect(p1.length).toBe(VRF_PROOF_SIZE);
    expect(toHex(p1)).toBe(toHex(p2));
    expect(mock.signCalls).toHaveLength(0);

    const stored = await memory.get(xmssLeafKey(mock.pubkeyHex));
    const record = decodeXmssLeafRecord((stored.record as NonNullable<typeof stored.record>).value);
    expect(record.lastUsedLeaf).toBe(0);

    await expect(signer.signRandaoVrf(mock.pubkeyHex, 101, PQ_FORK_INFO)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });
  });
});
