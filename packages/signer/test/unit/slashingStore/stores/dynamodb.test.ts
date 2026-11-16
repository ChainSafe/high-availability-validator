import {DynamoDBClient} from "@aws-sdk/client-dynamodb";
import {beforeEach, describe, expect, it} from "vitest";
import {DYNAMODB_TABLE_SCHEMA, DynamoDbSlashingStore} from "../../../../src/slashingStore/stores/dynamodb.js";
import {FakeDynamoDb, jsonError} from "../../../utils/fakes/dynamodb.js";
import {utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

const TABLE = "signer-test";

function makeClient(fake: FakeDynamoDb): DynamoDBClient {
  return new DynamoDBClient({
    region: "us-east-1",
    credentials: {accessKeyId: "test", secretAccessKey: "test"},
    maxAttempts: 1,
    requestHandler: fake as any,
  });
}

describe("slashingStore / stores / DynamoDbSlashingStore", () => {
  let fake: FakeDynamoDb;
  let client: DynamoDBClient;

  beforeEach(() => {
    fake = new FakeDynamoDb(TABLE);
    client = makeClient(fake);
  });

  describeSlashingStore("dynamodb", () => new DynamoDbSlashingStore({client, tableName: TABLE}));

  it("table schema: pk (HASH) + sk (RANGE), both strings", () => {
    expect(DYNAMODB_TABLE_SCHEMA.KeySchema).toEqual([
      {AttributeName: "pk", KeyType: "HASH"},
      {AttributeName: "sk", KeyType: "RANGE"},
    ]);
  });

  it("serverTimeMs is the Date header of the response, for a hit and for a miss", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    fake.nowMs = Date.UTC(2026, 4, 5, 6, 7, 8);
    expect((await store.get("meta")).serverTimeMs).toBe(fake.nowMs);
    await store.put("meta", utf8("one"), null);
    fake.nowMs += 5000;
    expect((await store.get("meta")).serverTimeMs).toBe(fake.nowMs);
  });

  it("versions count up from 1", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    const v1 = await store.put("meta", utf8("one"), null);
    const v2 = await store.put("meta", utf8("two"), v1);
    expect([v1, v2]).toEqual(["1", "2"]);
  });

  it("a version token that is not a positive integer is rejected before any request", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    for (const token of ["", "0", "-1", "1.5", "abc", "1 OR 1"]) {
      await expect(store.put("meta", utf8("x"), token)).rejects.toThrow(/version/);
    }
    expect(fake.requests).toHaveLength(0);
  });

  it("other errors reject", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    fake.failNext = () => jsonError("ProvisionedThroughputExceededException");
    await expect(store.get("meta")).rejects.toThrow();
    fake.failNext = () => jsonError("ResourceNotFoundException");
    await expect(store.put("meta", utf8("one"), null)).rejects.toThrow();
  });

  it("rejects a value above the item size limit", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    await expect(store.put("meta", new Uint8Array(400 * 1024), null)).rejects.toThrow(/item size/);
  });

  it("a stored item without a version is an error", async () => {
    const store = new DynamoDbSlashingStore({client, tableName: TABLE});
    fake.items.set("meta\u0000record", {pk: {S: "meta"}, sk: {S: "record"}, d: {B: "eA=="}});
    await expect(store.get("meta")).rejects.toThrow(/version/);
  });
});
