import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
} from "@aws-sdk/client-dynamodb";
import {Epoch} from "@lodestar/types";
import {ATTR_VALUE, DynamoDbStoreOptions, assertItemSize} from "../../util/dynamodb.js";
import {assertHistoryName} from "../../util/storeKey.js";
import {IHistoryStore} from "../interface.js";
import {parseSegmentName, segmentName} from "../segment.js";

export type {DynamoDbStoreOptions} from "../../util/dynamodb.js";
export {DYNAMODB_TABLE_SCHEMA} from "../../util/dynamodb.js";

/** Partition key of every history item; the sort key is the segment name */
const HISTORY_PK = "history";

/**
 * One item per segment: `pk` = "history", `sk` = segment name, `d` = value (Binary).
 * A segment larger than DynamoDB's item size limit cannot be stored and `append` rejects.
 */
export class DynamoDbHistoryStore implements IHistoryStore {
  private readonly client: DynamoDBClient;
  private readonly tableName: string;

  constructor(opts: DynamoDbStoreOptions) {
    this.client = opts.client;
    this.tableName = opts.tableName;
  }

  async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
    assertItemSize(value);
    const first = segmentName(epoch, instanceId, 0);
    // `history/<epoch>/<instanceId>-`
    const segmentPrefix = first.slice(0, first.lastIndexOf("-") + 1);

    // Highest existing seq: sort keys are ordered by UTF-8 bytes; read the last one under the prefix
    const latest = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
        ExpressionAttributeValues: {":pk": {S: HISTORY_PK}, ":prefix": {S: segmentPrefix}},
        ProjectionExpression: "sk",
        ScanIndexForward: false,
        Limit: 1,
        ConsistentRead: true,
      })
    );
    const latestName = latest.Items?.[0]?.sk?.S;
    const parsed = latestName === undefined ? null : parseSegmentName(latestName);
    if (latestName !== undefined && parsed === null) {
      throw new Error(`Unexpected history item name: ${latestName}`);
    }
    const name = segmentName(epoch, instanceId, parsed === null ? 0 : parsed.seq + 1);

    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: {pk: {S: HISTORY_PK}, sk: {S: name}, [ATTR_VALUE]: {B: value}},
          ConditionExpression: "attribute_not_exists(pk)",
        })
      );
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException) {
        throw new Error(`History item already exists: ${name}`, {cause: e});
      }
      throw e;
    }
    return name;
  }

  async *list(): AsyncIterable<string> {
    let exclusiveStartKey: Record<string, {S: string}> | undefined;
    do {
      const output = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "pk = :pk",
          ExpressionAttributeValues: {":pk": {S: HISTORY_PK}},
          ProjectionExpression: "sk",
          ConsistentRead: true,
          ExclusiveStartKey: exclusiveStartKey,
        })
      );
      for (const item of output.Items ?? []) {
        if (item.sk?.S !== undefined) yield item.sk.S;
      }
      exclusiveStartKey = output.LastEvaluatedKey as Record<string, {S: string}> | undefined;
    } while (exclusiveStartKey !== undefined && Object.keys(exclusiveStartKey).length > 0);
  }

  async read(name: string): Promise<Uint8Array> {
    assertHistoryName(name);
    const output = await this.client.send(
      new GetItemCommand({
        TableName: this.tableName,
        Key: {pk: {S: HISTORY_PK}, sk: {S: name}},
        ConsistentRead: true,
      })
    );
    const value = output.Item?.[ATTR_VALUE]?.B;
    if (value === undefined) throw new Error(`History item not found: ${name}`);
    return new Uint8Array(value);
  }

  async remove(name: string): Promise<void> {
    assertHistoryName(name);
    await this.client.send(
      new DeleteItemCommand({TableName: this.tableName, Key: {pk: {S: HISTORY_PK}, sk: {S: name}}})
    );
  }
}
