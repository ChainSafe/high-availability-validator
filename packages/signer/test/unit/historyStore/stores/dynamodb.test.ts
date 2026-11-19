import {DynamoDBClient} from "@aws-sdk/client-dynamodb";
import {beforeEach, describe, expect, it} from "vitest";
import {DynamoDbHistoryStore} from "../../../../src/historyStore/stores/dynamodb.js";
import {DynamoDbSlashingStore} from "../../../../src/slashingStore/stores/dynamodb.js";
import {FakeDynamoDb} from "../../../utils/fakes/dynamodb.js";
import {utf8} from "../../../utils/roots.js";
import {describeHistoryStore} from "../../../utils/storeSuites.js";

const TABLE = "signer-test";

function makeClient(fake: FakeDynamoDb): DynamoDBClient {
  return new DynamoDBClient({
    region: "us-east-1",
    credentials: {accessKeyId: "test", secretAccessKey: "test"},
    maxAttempts: 1,
    requestHandler: fake as any,
  });
}

describe("historyStore / stores / DynamoDbHistoryStore", () => {
  let fake: FakeDynamoDb;
  let client: DynamoDBClient;

  beforeEach(() => {
    fake = new FakeDynamoDb(TABLE);
    client = makeClient(fake);
  });

  describeHistoryStore("dynamodb", () => {
    fake.pageSize = 4;
    return new DynamoDbHistoryStore({client, tableName: TABLE});
  });

  it("rejects a segment above the item size limit", async () => {
    const store = new DynamoDbHistoryStore({client, tableName: TABLE});
    await expect(store.append(1, "aaaaaaaaaaaaaaaa", new Uint8Array(400 * 1024))).rejects.toThrow(/item size/);
  });

  it("shares a table with the slashing store without mixing items", async () => {
    const history = new DynamoDbHistoryStore({client, tableName: TABLE});
    const slashing = new DynamoDbSlashingStore({client, tableName: TABLE});
    await slashing.put("meta", utf8("m"), null);
    const name = await history.append(1, "aaaaaaaaaaaaaaaa", utf8("x"));
    expect(await Array.fromAsync(history.list())).toEqual([name]);
    expect((await slashing.get("meta")).record).not.toBeNull();
  });
});
