import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {DynamoDBClient} from "@aws-sdk/client-dynamodb";
import {S3Client} from "@aws-sdk/client-s3";
import {afterEach, describe, expect, it} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {IHistoryStore} from "../../src/historyStore/interface.js";
import {DynamoDbHistoryStore} from "../../src/historyStore/stores/dynamodb.js";
import {FileHistoryStore} from "../../src/historyStore/stores/file.js";
import {PostgresHistoryStore} from "../../src/historyStore/stores/postgres.js";
import {S3HistoryStore} from "../../src/historyStore/stores/s3.js";
import {KeyScheme, SignerErrorCode} from "../../src/index.js";
import {Signer} from "../../src/signer.js";
import {initSlashingStore} from "../../src/slashingStore/init.js";
import {ISlashingStore} from "../../src/slashingStore/interface.js";
import {DynamoDbSlashingStore} from "../../src/slashingStore/stores/dynamodb.js";
import {FileSlashingStore} from "../../src/slashingStore/stores/file.js";
import {PostgresSlashingStore} from "../../src/slashingStore/stores/postgres.js";
import {S3SlashingStore} from "../../src/slashingStore/stores/s3.js";
import {FakeDynamoDb, FakeDynamoDbTables, jsonError} from "../utils/fakes/dynamodb.js";
import {FakePg} from "../utils/fakes/postgres.js";
import {FakeS3} from "../utils/fakes/s3.js";
import {forkInfoAt} from "../utils/lodestar.js";
import {getMockLogger} from "../utils/logger.js";
import {ALL_FORKS_CONFIG, GENESIS_TIME, GVR, secretKeyBytes} from "../utils/signer.js";

const SLOT = 1000;
const NOW_MS = GENESIS_TIME * 1000 + SLOT * ALL_FORKS_CONFIG.SLOT_DURATION_MS;
const aws = {region: "us-east-1", credentials: {accessKeyId: "test", secretAccessKey: "test"}, maxAttempts: 1};

type Backend = {
  slashing: ISlashingStore;
  history: IHistoryStore;
  cleanup?: () => Promise<void>;
  /** Makes the next call to the store's service fail. Absent where the service is the local disk. */
  failNext?: () => void;
};

const BACKENDS: Record<string, () => Promise<Backend>> = {
  file: async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signer-backend-"));
    return {
      slashing: new FileSlashingStore({dir, nowMs: () => NOW_MS}),
      history: new FileHistoryStore({dir}),
      cleanup: () => fs.rm(dir, {recursive: true, force: true}),
    };
  },
  s3: async () => {
    const fake = new FakeS3("bucket");
    fake.nowMs = NOW_MS;
    const client = new S3Client({...aws, forcePathStyle: true, requestHandler: fake as any});
    return {
      slashing: new S3SlashingStore({client, bucket: "bucket"}),
      history: new S3HistoryStore({client, bucket: "bucket"}),
      failNext: () => {
        fake.failNext = () => ({statusCode: 503, headers: {}});
      },
    };
  },
  dynamodb: async () => {
    const fake = new FakeDynamoDb("table");
    fake.nowMs = NOW_MS;
    const client = new DynamoDBClient({...aws, requestHandler: fake as any});
    return {
      slashing: new DynamoDbSlashingStore({client, tableName: "table"}),
      history: new DynamoDbHistoryStore({client, tableName: "table"}),
      failNext: () => {
        fake.failNext = () => jsonError("InternalServerError");
      },
    };
  },
  postgres: async () => {
    const db = new FakePg();
    db.nowMs = NOW_MS;
    return {
      slashing: new PostgresSlashingStore({db}),
      history: new PostgresHistoryStore({db}),
      failNext: () => {
        db.failNext = new Error("connection terminated");
      },
    };
  },
};

/**
 * A signer on `backend` that booted before genesis and now runs at `NOW_MS`. A signer refuses
 * every duty at or below the slot it booted in, so a boot at `NOW_MS` would leave nothing to
 * the store: these tests are about what the store remembers.
 */
async function startSigner(backend: Backend, history = true): Promise<Signer> {
  let clockTimeMs = GENESIS_TIME * 1000 - 12_000;
  const signer = await Signer.init({
    network: {genesisValidatorsRoot: GVR, genesisTime: GENESIS_TIME, chainConfig: ALL_FORKS_CONFIG},
    store: backend.slashing,
    history: history ? {store: backend.history, retentionDays: 0} : undefined,
    clock: {
      nowMs: () => clockTimeMs,
      nowIntervalMs: () => ({earliestMs: clockTimeMs, latestMs: clockTimeMs}),
      estimateNowMs: () => clockTimeMs,
    },
    logger: getMockLogger(),
  });
  clockTimeMs = NOW_MS;
  return signer;
}

/** A block header at `SLOT`. Built from scratch each time: SSZ caches the root on the object. */
function blockAt(proposerIndex = 0): ReturnType<typeof ssz.phase0.BeaconBlockHeader.defaultValue> {
  const header = ssz.phase0.BeaconBlockHeader.defaultValue();
  header.slot = SLOT;
  header.proposerIndex = proposerIndex;
  return header;
}

/** An attestation of the epoch of `SLOT`, from the epoch before */
function attestationAt(index = 0): ReturnType<typeof ssz.phase0.AttestationData.defaultValue> {
  const data = ssz.phase0.AttestationData.defaultValue();
  data.slot = SLOT;
  data.index = index;
  data.source.epoch = Math.floor(SLOT / SLOTS_PER_EPOCH) - 1;
  data.target.epoch = Math.floor(SLOT / SLOTS_PER_EPOCH);
  return data;
}

describe("Signer over each store backend", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it.each(Object.keys(BACKENDS))("%s: signs, refuses a double proposal, writes history", async (name) => {
    const backend = await BACKENDS[name]();
    cleanup = backend.cleanup;
    await initSlashingStore(backend.slashing, GVR);
    let clockTimeMs = GENESIS_TIME * 1000 - 12_000;
    const signer = await Signer.init({
      network: {genesisValidatorsRoot: GVR, genesisTime: GENESIS_TIME, chainConfig: ALL_FORKS_CONFIG},
      store: backend.slashing,
      history: {store: backend.history, retentionDays: 0},
      clock: {
        nowMs: () => clockTimeMs,
        nowIntervalMs: () => ({earliestMs: clockTimeMs, latestMs: clockTimeMs}),
        estimateNowMs: () => clockTimeMs,
      },
      logger: getMockLogger(),
    });
    clockTimeMs = NOW_MS;
    const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
    const forkInfo = forkInfoAt(signer["config"], SLOT);

    const header = ssz.phase0.BeaconBlockHeader.defaultValue();
    header.slot = SLOT;
    const signature = await signer.signBlock(pubkey, header, forkInfo);
    expect(signature).toHaveLength(96);
    // identical re-sign is allowed
    expect(await signer.signBlock(pubkey, header, forkInfo)).toEqual(signature);
    // a different block at the same slot is refused
    // built from scratch: SSZ caches the root on a header object, so a spread copy would hash to the old root
    const other = ssz.phase0.BeaconBlockHeader.defaultValue();
    other.slot = SLOT;
    other.proposerIndex = 5;
    await expect(signer.signBlock(pubkey, other, forkInfo)).rejects.toMatchObject({
      code: SignerErrorCode.SIGNING_REFUSED,
    });

    const data = ssz.phase0.AttestationData.defaultValue();
    data.slot = SLOT;
    data.source.epoch = Math.floor(SLOT / SLOTS_PER_EPOCH) - 1;
    data.target.epoch = Math.floor(SLOT / SLOTS_PER_EPOCH);
    expect(await signer.signAttestation(pubkey, data, forkInfo)).toHaveLength(96);

    await signer.close();
    // one block entry and one attestation entry, both in the same epoch
    const names = await Array.fromAsync(backend.history.list());
    expect(names).toHaveLength(1);
    const segment = JSON.parse(new TextDecoder().decode(await backend.history.read(names[0])));
    expect(segment.data[0].signed_blocks).toHaveLength(1);
    expect(segment.data[0].signed_attestations).toHaveLength(1);
  });

  it.each(Object.keys(BACKENDS))(
    "%s: a new signer on the same store refuses what conflicts and signs the identical message again",
    async (name) => {
      const backend = await BACKENDS[name]();
      cleanup = backend.cleanup;
      await initSlashingStore(backend.slashing, GVR);

      const first = await startSigner(backend);
      const {pubkey} = first.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      const forkInfo = forkInfoAt(first["config"], SLOT);
      const blockSignature = await first.signBlock(pubkey, blockAt(), forkInfo);
      const attestationSignature = await first.signAttestation(pubkey, attestationAt(), forkInfo);
      await first.close();

      // Knows only what the store holds
      const second = await startSigner(backend);
      second.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      await expect(second.signBlock(pubkey, blockAt(5), forkInfo)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      await expect(second.signAttestation(pubkey, attestationAt(5), forkInfo)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      expect(await second.signBlock(pubkey, blockAt(), forkInfo)).toEqual(blockSignature);
      expect(await second.signAttestation(pubkey, attestationAt(), forkInfo)).toEqual(attestationSignature);
      await second.close();
    }
  );

  it.each(Object.keys(BACKENDS).filter((name) => name !== "file"))(
    "%s: fails a message while the store is away and signs it when the store is back",
    async (name) => {
      const backend = await BACKENDS[name]();
      await initSlashingStore(backend.slashing, GVR);
      const signer = await startSigner(backend, false);
      const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
      const forkInfo = forkInfoAt(signer["config"], SLOT);

      backend.failNext?.();
      await expect(signer.signAttestation(pubkey, attestationAt(), forkInfo)).rejects.toMatchObject({
        code: SignerErrorCode.STORE_UNAVAILABLE,
      });
      // Nothing was recorded for the failed attempt: the same message is signed, and a second one refused
      expect(await signer.signAttestation(pubkey, attestationAt(), forkInfo)).toHaveLength(96);
      await expect(signer.signAttestation(pubkey, attestationAt(5), forkInfo)).rejects.toMatchObject({
        code: SignerErrorCode.SIGNING_REFUSED,
      });
      await signer.close();
    }
  );

  it("dynamodb on two tables: the records in one, the history in the other", async () => {
    const fake = new FakeDynamoDbTables("slashing", "history");
    fake.nowMs = NOW_MS;
    const client = new DynamoDBClient({...aws, requestHandler: fake as any});
    const backend: Backend = {
      slashing: new DynamoDbSlashingStore({client, tableName: "slashing"}),
      history: new DynamoDbHistoryStore({client, tableName: "history"}),
    };
    await initSlashingStore(backend.slashing, GVR);
    const signer = await startSigner(backend);
    const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)});
    const forkInfo = forkInfoAt(signer["config"], SLOT);
    await signer.signBlock(pubkey, blockAt(), forkInfo);
    await signer.signAttestation(pubkey, attestationAt(), forkInfo);
    // History is written at shutdown
    expect(fake.table("history").items.size).toBe(0);
    await signer.close();

    const partitions = (table: string): string[] =>
      [...new Set([...fake.table(table).items.values()].map((item) => item.pk.S as string))].sort();
    expect(partitions("slashing")).toEqual([`attestation/${pubkey}`, `block/${pubkey}`, "meta"]);
    expect(partitions("history")).toHaveLength(1);
    expect(partitions("history")[0]).not.toMatch(/^(attestation|block)\/|^meta$/);
    expect(await Array.fromAsync(backend.history.list())).toHaveLength(1);
  });
});
