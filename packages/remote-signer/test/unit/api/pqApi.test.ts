import {createCipheriv, createHash, pbkdf2Sync, randomBytes} from "node:crypto";
import {afterEach, describe, expect, it} from "vitest";
import {createBeaconConfig} from "@lodestar/config";
import {LogLevel} from "@lodestar/logger";
import {
  IzarExecutionPayloadEnvelope,
  KeyScheme,
  LeanPqBackend,
  MemorySlashingStore,
  Signer,
  StoreClock,
  VRF_PROOF_SIZE,
  VRF_VALUE_SIZE,
  XMSS_DEPOSIT_PREFIX_HEX,
  XMSS_PUBKEY_SIZE,
  initSlashingStore,
} from "@lodestar/signer";
import {ssz} from "@lodestar/types";
import {fromHex, toHex} from "@lodestar/utils";
import {Authenticator} from "../../../src/api/auth.js";
import {createApiServer} from "../../../src/api/server.js";
import {resolveKeys} from "../../../src/keys.js";
import {resolveNetwork} from "../../../src/network.js";
import {createLogger} from "../../../src/logger.js";

const GVR_HEX = `0x${"42".repeat(32)}`;
const GVR = fromHex(GVR_HEX);
const GENESIS_TIME = 1_700_000_000;
const PQ_VERSION = "0xef000000";

function makeErc8519Keystore(accountSeed: Uint8Array, pubkeyBytes: Uint8Array, password: string, account = 0) {
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const dk = pbkdf2Sync(Buffer.from(password, "utf8"), salt, 16, 64, "sha256");
  const cipher = createCipheriv("aes-256-ctr", dk.subarray(0, 32), iv);
  const ct = Buffer.concat([cipher.update(accountSeed), cipher.final()]);
  const checksum = createHash("sha256").update(dk.subarray(32)).update(ct).digest();
  return {
    version: 5,
    scheme: "leanxmss",
    pubkey: Buffer.from(pubkeyBytes).toString("hex"),
    path: `m/5326/3600/708099999/0/${account}`,
    crypto: {
      kdf: {function: "pbkdf2", params: {dklen: 64, c: 16, prf: "hmac-sha256", salt: salt.toString("hex")}, message: ""},
      checksum: {function: "sha256", params: {}, message: checksum.toString("hex")},
      cipher: {function: "aes-256-ctr", params: {iv: iv.toString("hex")}, message: ct.toString("hex")},
    },
  };
}

function createMockBackend(): LeanPqBackend {
  const derivePubkey = (seed: Uint8Array, first: number, last: number): Uint8Array => {
    const out = new Uint8Array(XMSS_PUBKEY_SIZE);
    const h = createHash("sha256").update(seed).update(`${first}:${last}`).digest();
    out.set(h, 0);
    out.set(h.subarray(0, 8), 32);
    return out;
  };
  return {
    pqXmssSeed: (accountSeed) => new Uint8Array(createHash("sha256").update("xmss").update(accountSeed).digest()),
    pqVrfSeed: (accountSeed) => new Uint8Array(createHash("sha256").update("vrf").update(accountSeed).digest()),
    generateXmssKey: async (seed, first, last) => {
      const pk = derivePubkey(seed, first, last);
      return {
        publicKey: () => new Uint8Array(pk),
        firstLeaf: () => first,
        lastLeaf: () => last,
        sign: async (msg, leaf) => {
          const sig = new Uint8Array(64);
          sig.set(createHash("sha256").update(pk).update(msg).update(String(leaf)).digest(), 0);
          new DataView(sig.buffer).setUint32(32, leaf, true);
          return sig;
        },
      };
    },
    xmssKeyFromCache: () => {
      throw new Error("cache not expected in unit test");
    },
    buildVrfTree: async (vrfSeed, firstSlot, lastSlot) => {
      const rootBytes = new Uint8Array(VRF_VALUE_SIZE);
      rootBytes.set(createHash("sha256").update(vrfSeed).digest(), 0);
      return {
        root: () => new Uint8Array(rootBytes),
        firstSlot: () => firstSlot,
        lastSlot: () => lastSlot,
        proofBytes: (slot) => {
          const out = new Uint8Array(VRF_PROOF_SIZE);
          out.set(createHash("sha256").update(rootBytes).update(String(slot)).digest(), 0);
          return out;
        },
      };
    },
    vrfTreeFromCache: () => {
      throw new Error("vrf cache not expected in unit test");
    },
  };
}

describe("remote-signer PQ leanXMSS + leanVRF API", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((fn) => fn()));
  });

  it("parses PQ_FORK_EPOCH/PQ_FORK_VERSION, decrypts ERC-8519 keystores, and signs Izar duties + RANDAO_VRF", async () => {
    const network = resolveNetwork({
      genesisValidatorsRoot: GVR_HEX,
      genesisTime: GENESIS_TIME,
      chainConfig: {
        PRESET_BASE: "mainnet",
        CONFIG_NAME: "testnet",
        ALTAIR_FORK_EPOCH: "0",
        BELLATRIX_FORK_EPOCH: "0",
        CAPELLA_FORK_EPOCH: "0",
        DENEB_FORK_EPOCH: "0",
        ELECTRA_FORK_EPOCH: "0",
        FULU_FORK_EPOCH: "0",
        GLOAS_FORK_EPOCH: "0",
        HEZE_FORK_EPOCH: "0",
        PQ_FORK_EPOCH: "0",
        PQ_FORK_VERSION: PQ_VERSION,
        SLOT_DURATION_MS: "6000",
        CORE_SIZE: "32",
        ORBIT_SIZE: "16",
      },
    });
    expect(network.pq).toEqual({forkEpoch: 0, forkVersion: fromHex(PQ_VERSION)});

    const backend = createMockBackend();
    const accountSeed = new Uint8Array(32).fill(0xab);
    const xmssSeed = backend.pqXmssSeed(accountSeed);
    const expectedKey = await backend.generateXmssKey(xmssSeed, 0, 8191);
    const pubkeyHex = toHex(expectedKey.publicKey()).toLowerCase();
    const keystore = makeErc8519Keystore(accountSeed, expectedKey.publicKey(), "secret-pass", 0);

    const [resolved] = await resolveKeys(
      [
        {
          scheme: "leanxmss",
          keystore,
          password: "secret-pass",
          xmssLeaves: {first: 0, last: 8191},
          vrfSlots: {first: 0, last: 8191},
          account: 0,
        },
      ],
      {pqBackend: backend}
    );
    expect(resolved.scheme).toBe(KeyScheme.leanXmss);

    const slotStartMs = (slot: number) => GENESIS_TIME * 1000 + slot * network.chainConfig.SLOT_DURATION_MS;
    let nowMs = slotStartMs(-1);
    const store = new MemorySlashingStore({nowMs: () => nowMs});
    await initSlashingStore(store, GVR);
    const logger = createLogger({level: LogLevel.error});
    const clock = new StoreClock({store, genesisValidatorsRoot: GVR, logger, monotonicNowMs: () => 0});
    const signer = await Signer.init({network, store, clock, logger});
    closers.push(() => signer.close());
    signer.addKey(resolved);
    await signer.prepareXmssLeafRecords(true);

    nowMs = slotStartMs(64);
    clock.onStoreTime(nowMs);

    const api = await createApiServer({
      signer,
      config: createBeaconConfig(network.chainConfig, network.genesisValidatorsRoot),
      auth: new Authenticator(undefined),
      logger,
    });
    closers.push(() => api.app.close());

    // 1. publicKeys returns 40-byte XMSS pubkey
    const keysRes = await api.app.inject({method: "GET", url: "/api/v1/eth2/publicKeys"});
    expect(keysRes.statusCode).toBe(200);
    expect(keysRes.json()).toEqual([pubkeyHex]);

    const forkInfo = {
      fork: {previous_version: PQ_VERSION, current_version: PQ_VERSION, epoch: "0"},
      genesis_validators_root: GVR_HEX,
    };

    // 2. BLOCK_V2 with version IZAR
    const hdr = {...ssz.phase0.BeaconBlockHeader.defaultValue(), slot: 64};
    const blkRes = await api.app.inject({
      method: "POST",
      url: `/api/v1/eth2/sign/${pubkeyHex}`,
      headers: {accept: "application/json"},
      payload: {type: "BLOCK_V2", fork_info: forkInfo, beacon_block: {version: "IZAR", block_header: ssz.phase0.BeaconBlockHeader.toJson(hdr)}},
    });
    expect(blkRes.statusCode).toBe(200);
    expect(blkRes.json().signature).toMatch(/^0x[0-9a-f]{128}$/);

    // 3. Divergent block via 48-byte zero-prefixed beacon ID alias -> 412 refused
    const beaconId = `0x${XMSS_DEPOSIT_PREFIX_HEX}${pubkeyHex.slice(2)}`;
    const dupBlk = await api.app.inject({
      method: "POST",
      url: `/api/v1/eth2/sign/${beaconId}`,
      headers: {accept: "application/json"},
      payload: {
        type: "BLOCK_V2",
        fork_info: forkInfo,
        beacon_block: {
          version: "IZAR",
          block_header: ssz.phase0.BeaconBlockHeader.toJson({...hdr, bodyRoot: new Uint8Array(32).fill(9)}),
        },
      },
    });
    expect(dupBlk.statusCode).toBe(412);

    // 4. EXECUTION_PAYLOAD_ENVELOPE with version IZAR and self-build builder_index (2^64 - 1)
    const env = IzarExecutionPayloadEnvelope.defaultValue();
    env.payload.slotNumber = 64;
    env.builderIndex = Infinity;
    const envJson = IzarExecutionPayloadEnvelope.toJson(env) as Record<string, unknown>;
    expect(envJson.builder_index).toBe("18446744073709551615");
    const envRes = await api.app.inject({
      method: "POST",
      url: `/api/v1/eth2/sign/${pubkeyHex}`,
      headers: {accept: "application/json"},
      payload: {
        type: "EXECUTION_PAYLOAD_ENVELOPE",
        fork_info: forkInfo,
        execution_payload_envelope: {version: "IZAR", data: envJson},
      },
    });
    expect(envRes.statusCode).toBe(200);

    // 5. RANDAO_VRF returns 1320-byte serialized VRFProof
    const vrfRes = await api.app.inject({
      method: "POST",
      url: `/api/v1/eth2/sign/${pubkeyHex}`,
      headers: {accept: "application/json"},
      payload: {type: "RANDAO_VRF", fork_info: forkInfo, randao_vrf: {slot: "64"}},
    });
    expect(vrfRes.statusCode).toBe(200);
    expect(vrfRes.json().signature).toHaveLength(2 + VRF_PROOF_SIZE * 2);
  });
});
