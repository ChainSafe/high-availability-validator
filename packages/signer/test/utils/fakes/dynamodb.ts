import {FakeAwsService, FakeHttpRequest, FakeHttpResponse, bodyOf, requestBytes} from "./http.js";

type Attr = {S?: string; N?: string; B?: string};
type Item = Record<string, Attr>;

/**
 * In-memory DynamoDB for one table with key schema `pk` (HASH, S) + `sk` (RANGE, S).
 * Implements what the store uses, as documented by AWS: GetItem, PutItem with the two condition
 * expressions the store sends, Query on the partition (optionally `begins_with` on the sort key,
 * either direction, `Limit`, `ExclusiveStartKey`), DeleteItem.
 * Reads without `ConsistentRead: true` are rejected, so a test fails if the store forgets it.
 */
export class FakeDynamoDb extends FakeAwsService {
  readonly items = new Map<string, Item>();
  /** Max items per Query page */
  pageSize = 1000;

  constructor(readonly tableName: string) {
    super();
  }

  protected async respond(request: FakeHttpRequest): Promise<FakeHttpResponse> {
    const operation = (request.headers["x-amz-target"] ?? "").split(".")[1];
    const input = JSON.parse(new TextDecoder().decode(await requestBytes(request.body)));
    if (input.TableName !== this.tableName) return jsonError("ResourceNotFoundException");
    switch (operation) {
      case "GetItem":
        return this.getItem(input);
      case "PutItem":
        return this.putItem(input);
      case "Query":
        return this.query(input);
      case "DeleteItem":
        this.items.delete(idOf(input.Key));
        return json({});
      default:
        return jsonError("UnknownOperationException");
    }
  }

  private getItem(input: {Key: Item; ConsistentRead?: boolean}): FakeHttpResponse {
    if (input.ConsistentRead !== true) return jsonError("ValidationException", "fake: ConsistentRead required");
    const item = this.items.get(idOf(input.Key));
    return json(item === undefined ? {} : {Item: item});
  }

  private putItem(input: {
    Item: Item;
    ConditionExpression?: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Record<string, Attr>;
  }): FakeHttpResponse {
    const current = this.items.get(idOf(input.Item));
    const condition = input.ConditionExpression;
    if (condition === "attribute_not_exists(pk)") {
      if (current !== undefined) return jsonError("ConditionalCheckFailedException", "The conditional request failed");
    } else if (condition === "#v = :expected") {
      const attr = input.ExpressionAttributeNames?.["#v"];
      const expected = input.ExpressionAttributeValues?.[":expected"]?.N;
      if (attr === undefined || expected === undefined) return jsonError("ValidationException");
      if (current?.[attr]?.N !== expected) {
        return jsonError("ConditionalCheckFailedException", "The conditional request failed");
      }
    } else {
      return jsonError("ValidationException", `fake: unsupported condition ${condition}`);
    }
    this.items.set(idOf(input.Item), input.Item);
    return json({});
  }

  private query(input: {
    KeyConditionExpression: string;
    ExpressionAttributeValues: Record<string, Attr>;
    ScanIndexForward?: boolean;
    Limit?: number;
    ConsistentRead?: boolean;
    ExclusiveStartKey?: Item;
  }): FakeHttpResponse {
    if (input.ConsistentRead !== true) return jsonError("ValidationException", "fake: ConsistentRead required");
    const pk = input.ExpressionAttributeValues[":pk"]?.S;
    let prefix = "";
    if (input.KeyConditionExpression === "pk = :pk AND begins_with(sk, :prefix)") {
      prefix = input.ExpressionAttributeValues[":prefix"]?.S ?? "";
    } else if (input.KeyConditionExpression !== "pk = :pk") {
      return jsonError("ValidationException", `fake: unsupported key condition ${input.KeyConditionExpression}`);
    }
    // Sort keys of type String are ordered by UTF-8 bytes
    let matches = Array.from(this.items.values())
      .filter((item) => item.pk.S === pk && (item.sk.S ?? "").startsWith(prefix))
      .sort((a, b) => Buffer.compare(Buffer.from(a.sk.S ?? ""), Buffer.from(b.sk.S ?? "")));
    if (input.ScanIndexForward === false) matches.reverse();
    if (input.ExclusiveStartKey !== undefined) {
      const startId = idOf(input.ExclusiveStartKey);
      matches = matches.slice(matches.findIndex((item) => idOf(item) === startId) + 1);
    }
    const limit = Math.min(input.Limit ?? this.pageSize, this.pageSize);
    const page = matches.slice(0, limit);
    const last = page.at(-1);
    const more = matches.length > page.length && last !== undefined;
    return json({
      Items: page.map((item) => ({sk: item.sk})),
      Count: page.length,
      ScannedCount: page.length,
      ...(more ? {LastEvaluatedKey: {pk: last.pk, sk: last.sk}} : {}),
    });
  }
}

/**
 * Several tables behind one client, for a store that keeps its tables apart. Each table is a
 * `FakeDynamoDb`; a request for another table gets `ResourceNotFoundException`.
 */
export class FakeDynamoDbTables extends FakeAwsService {
  readonly tables: Map<string, FakeDynamoDb>;

  constructor(...tableNames: string[]) {
    super();
    this.tables = new Map(tableNames.map((name) => [name, new FakeDynamoDb(name)]));
  }

  table(name: string): FakeDynamoDb {
    const table = this.tables.get(name);
    if (table === undefined) throw new Error(`No fake table ${name}`);
    return table;
  }

  protected async respond(request: FakeHttpRequest): Promise<FakeHttpResponse> {
    // The body can be read once: read it here and hand the bytes on
    const body = await requestBytes(request.body);
    const table = this.tables.get(JSON.parse(new TextDecoder().decode(body)).TableName);
    if (table === undefined) return jsonError("ResourceNotFoundException");
    table.nowMs = this.nowMs;
    return (await table.handle({...request, body})).response;
  }
}

function idOf(key: Item): string {
  return `${key.pk.S}\u0000${key.sk.S}`;
}

function json(body: unknown): FakeHttpResponse {
  return {
    statusCode: 200,
    headers: {"content-type": "application/x-amz-json-1.0"},
    body: bodyOf(JSON.stringify(body)),
  };
}

export function jsonError(type: string, message = type): FakeHttpResponse {
  return {
    statusCode: 400,
    headers: {"content-type": "application/x-amz-json-1.0"},
    // biome-ignore lint/style/useNamingConvention: DynamoDB error field name
    body: bodyOf(JSON.stringify({__type: `com.amazonaws.dynamodb.v20120810#${type}`, message})),
  };
}
