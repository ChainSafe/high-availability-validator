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
import {FakeDynamoDb} from "../utils/fakes/dynamodb.js";
import {FakePg} from "../utils/fakes/postgres.js";
import {FakeS3} from "../utils/fakes/s3.js";
import {forkInfoAt} from "../utils/lodestar.js";
import {getMockLogger} from "../utils/logger.js";
import {ALL_FORKS_CONFIG, GENESIS_TIME, GVR, secretKeyBytes} from "../utils/signer.js";

const SLOT = 1000;
const NOW_MS = GENESIS_TIME * 1000 + SLOT * ALL_FORKS_CONFIG.SLOT_DURATION_MS;
const aws = {region: "us-east-1", credentials: {accessKeyId: "test", secretAccessKey: "test"}, maxAttempts: 1};

type Backend = {slashing: ISlashingStore; history: IHistoryStore; cleanup?: () => Promise<void>};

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
    };
  },
  dynamodb: async () => {
    const fake = new FakeDynamoDb("table");
    fake.nowMs = NOW_MS;
    const client = new DynamoDBClient({...aws, requestHandler: fake as any});
    return {
      slashing: new DynamoDbSlashingStore({client, tableName: "table"}),
      history: new DynamoDbHistoryStore({client, tableName: "table"}),
    };
  },
  postgres: async () => {
    const db = new FakePg();
    db.nowMs = NOW_MS;
    return {slashing: new PostgresSlashingStore({db}), history: new PostgresHistoryStore({db})};
  },
};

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
});
