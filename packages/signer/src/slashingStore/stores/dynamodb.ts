import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import {captureResponseHeaders, serverTimeMsFromHeaders} from "../../util/aws.js";
import {ATTR_VALUE, DynamoDbStoreOptions, assertItemSize} from "../../util/dynamodb.js";
import {assertStoreKey} from "../../util/storeKey.js";
import {ISlashingStore, StoreRead, Version} from "../interface.js";

export type {DynamoDbStoreOptions} from "../../util/dynamodb.js";
export {DYNAMODB_TABLE_SCHEMA} from "../../util/dynamodb.js";

/** Sort key of a slashing record item: one item per partition */
const RECORD_SK = "record";
/** Item attribute name of the version counter */
const ATTR_VERSION = "v";
const VERSION_REGEX = /^[1-9][0-9]*$/;

/**
 * One item per key: `pk` = key, `sk` = "record", `d` = value (Binary), `v` = version (Number).
 * `get` is a strongly consistent `GetItem`.
 * `put` is a `PutItem` with a condition: `attribute_not_exists(pk)` to create, `v = expected` to replace.
 */
export class DynamoDbSlashingStore implements ISlashingStore {
  private readonly client: DynamoDBClient;
  private readonly tableName: string;

  constructor(opts: DynamoDbStoreOptions) {
    this.client = opts.client;
    this.tableName = opts.tableName;
  }

  async get(key: string): Promise<StoreRead> {
    assertStoreKey(key);
    const command = new GetItemCommand({
      TableName: this.tableName,
      Key: {pk: {S: key}, sk: {S: RECORD_SK}},
      ConsistentRead: true,
    });
    const headers = captureResponseHeaders(command);
    const output = await this.client.send(command);
    const serverTimeMs = serverTimeMsFromHeaders(headers());
    if (output.Item === undefined) return {record: null, serverTimeMs};

    const value = output.Item[ATTR_VALUE]?.B;
    const version = output.Item[ATTR_VERSION]?.N;
    if (value === undefined || version === undefined || !VERSION_REGEX.test(version)) {
      throw new Error(`DynamoDB item for ${key} has no valid value or version`);
    }
    return {record: {value: new Uint8Array(value), version}, serverTimeMs};
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    assertStoreKey(key);
    if (expected !== null && !VERSION_REGEX.test(expected)) {
      throw new Error(`Invalid version token: ${JSON.stringify(expected)}`);
    }
    assertItemSize(value);
    const version = expected === null ? "1" : (BigInt(expected) + 1n).toString();
    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: {
            pk: {S: key},
            sk: {S: RECORD_SK},
            [ATTR_VALUE]: {B: value},
            [ATTR_VERSION]: {N: version},
          },
          ...(expected === null
            ? {ConditionExpression: "attribute_not_exists(pk)"}
            : {
                ConditionExpression: "#v = :expected",
                ExpressionAttributeNames: {"#v": ATTR_VERSION},
                ExpressionAttributeValues: {":expected": {N: expected}},
              }),
        })
      );
      return version;
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException) return null;
      throw e;
    }
  }
}
