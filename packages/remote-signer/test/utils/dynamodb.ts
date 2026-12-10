import {createHash, createHmac, timingSafeEqual} from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {vi} from "vitest";
import {Logger} from "@lodestar/utils";
import {AwsCredentialsPayload, DynamoDbStorePayload} from "../../src/bundle/types.js";
import {GENESIS_TIME, makeTlsFixture} from "./node.js";

// Stand-ins for the DynamoDB endpoint, for tests. `DynamoDbFront` is a real HTTPS server that
// checks every request's signature the way AWS documents it (Signature Version 4) and hands the
// request to a backend: an in-memory one here, or DynamoDB Local (test/e2e-mainnet/dynamodbStore.test.ts).

export const TEST_REGION = "eu-west-1";
/** Shaped like IAM's, valid nowhere */
export const TEST_CREDENTIALS: AwsCredentialsPayload = {
  accessKeyId: "AKIATESTSIGNERSTORE0",
  secretAccessKey: "test/Secret+Access/Key0123456789abcdefgh",
};

export type Attr = {S?: string; N?: string; B?: string};
export type Item = Record<string, Attr>;

export interface BackendResponse {
  status: number;
  body: string;
  /** Response headers of the backend worth passing on */
  headers?: Record<string, string>;
}

/** What answers a request once the front has accepted its signature */
export type Backend = (operation: string, body: string, authorization: string) => Promise<BackendResponse>;

export interface FrontRequest {
  operation: string;
  table: string;
  accessKeyId: string;
  /** Status the client was given */
  status: number;
}

export interface DynamoDbFrontOptions {
  backend: Backend;
  /** Requests must be signed with these. Absent: signatures are not checked. */
  credentials?: AwsCredentialsPayload;
  region?: string;
  /** `subjectAltName` of the certificate. Default: 127.0.0.1 and localhost. */
  names?: string;
  /** Plain HTTP in place of HTTPS */
  plaintext?: boolean;
}

export interface DynamoDbFront {
  /** `https://127.0.0.1:<port>` */
  endpoint: string;
  port: number;
  /** PEM of the certificate, which is its own root */
  ca: string;
  /** Every request received, in order */
  requests: FrontRequest[];
  /** TCP connections accepted so far */
  connections: number;
  /** Connections open now */
  openConnections(): number;
  /** IAM actions the access key is denied, e.g. `dynamodb:PutItem`: answered as AWS answers a missing permission */
  deny: Set<string>;
  /** The session token of temporary credentials is past its lifetime */
  tokenExpired: boolean;
  /** Called with each accepted request before the backend; a returned response is sent in its place */
  intercept: ((operation: string, body: string) => BackendResponse | undefined) | null;
  /** Drop every connection and refuse new ones: the endpoint is gone */
  block(): void;
  unblock(): void;
  close(): Promise<void>;
}

/** The error body of the developer guide's example ("Error handling with DynamoDB") */
export function awsError(status: number, name: string, message: string): BackendResponse {
  // biome-ignore lint/style/useNamingConvention: DynamoDB error field name
  return {status, body: JSON.stringify({__type: `com.amazonaws.dynamodb.v20120810#${name}`, message})};
}

export async function startDynamoDbFront(opts: DynamoDbFrontOptions): Promise<DynamoDbFront> {
  const fixture = makeTlsFixture(opts.names);
  const region = opts.region ?? TEST_REGION;
  const sockets = new Set<net.Socket>();
  let blocked = false;

  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const operation = String(req.headers["x-amz-target"] ?? "").split(".")[1] ?? "";
      const authorization = String(req.headers.authorization ?? "");
      answer(req, body, operation, authorization).then(
        (response) => {
          front.requests.push({
            operation,
            table: tableOf(body),
            accessKeyId: /Credential=([^/]+)\//.exec(authorization)?.[1] ?? "",
            status: response.status,
          });
          res.writeHead(response.status, {"content-type": "application/x-amz-json-1.0", ...response.headers});
          res.end(response.body);
        },
        (e: Error) => {
          res.writeHead(500, {"content-type": "application/x-amz-json-1.0"});
          res.end(awsError(500, "InternalServerError", e.message).body);
        }
      );
    });
  };

  async function answer(
    req: http.IncomingMessage,
    body: string,
    operation: string,
    authorization: string
  ): Promise<BackendResponse> {
    if (opts.credentials !== undefined) {
      const refused = verifySignature(req, body, opts.credentials, region);
      if (refused !== null) return refused;
      if (front.tokenExpired) {
        return awsError(403, "ExpiredTokenException", "The security token included in the request is expired");
      }
    }
    if (front.deny.has(`dynamodb:${operation}`)) {
      return awsError(
        400,
        "AccessDeniedException",
        `User is not authorized to perform: dynamodb:${operation} on resource: table/${tableOf(body)}`
      );
    }
    return front.intercept?.(operation, body) ?? opts.backend(operation, body, authorization);
  }

  const server =
    opts.plaintext === true
      ? http.createServer(handler)
      : https.createServer({cert: fixture.cert, key: fixture.key}, handler);
  server.on("connection", (socket: net.Socket) => {
    if (blocked) {
      socket.destroy();
      return;
    }
    front.connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;

  const front: DynamoDbFront = {
    endpoint: `${opts.plaintext === true ? "http" : "https"}://127.0.0.1:${port}`,
    port,
    ca: fixture.cert,
    requests: [],
    connections: 0,
    openConnections: () => sockets.size,
    deny: new Set(),
    tokenExpired: false,
    intercept: null,
    block: () => {
      blocked = true;
      for (const socket of sockets) socket.destroy();
    },
    unblock: () => {
      blocked = false;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(fixture.dir, {recursive: true, force: true});
    },
  };
  return front;
}

function tableOf(body: string): string {
  try {
    const table = (JSON.parse(body) as {TableName?: unknown}).TableName;
    return typeof table === "string" ? table : "";
  } catch {
    return "";
  }
}

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/**
 * Recompute the request's Signature Version 4 signature with the expected secret, as the service
 * does, and compare. Returns the refusal, or null when the request was signed with `credentials`.
 * That the AWS SDK's own signatures pass is what shows this check is the real algorithm.
 * The error names are the ones DynamoDB documents; the message texts are this test's own.
 */
function verifySignature(
  req: http.IncomingMessage,
  body: string,
  credentials: AwsCredentialsPayload,
  region: string
): BackendResponse | null {
  const match =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      String(req.headers.authorization ?? "")
    );
  if (match === null) {
    return awsError(400, "MissingAuthenticationTokenException", "Request must contain a valid AWS access key ID");
  }
  const [, accessKeyId, date, signedRegion, service, signedHeaders, signature] = match;
  if (accessKeyId !== credentials.accessKeyId) {
    return awsError(400, "UnrecognizedClientException", "The Access Key ID or security token is invalid.");
  }
  if ((req.headers["x-amz-security-token"] ?? undefined) !== credentials.sessionToken) {
    return awsError(400, "UnrecognizedClientException", "The Access Key ID or security token is invalid.");
  }

  const names = signedHeaders.split(";");
  const canonicalHeaders = names.map((name) => `${name}:${String(req.headers[name] ?? "").trim()}\n`).join("");
  const canonicalRequest = [req.method, req.url, "", canonicalHeaders, signedHeaders, sha256Hex(body)].join("\n");
  const amzDate = String(req.headers["x-amz-date"] ?? "");
  const scope = `${date}/${signedRegion}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), signedRegion), service), "aws4_request");
  const expected = hmac(key, stringToSign);
  const ok =
    signedRegion === region &&
    service === "dynamodb" &&
    names.includes("host") &&
    amzDate.startsWith(date) &&
    timingSafeEqual(expected, Buffer.from(signature, "hex"));
  return ok ? null : awsError(400, "InvalidSignatureException", "The request signature does not match");
}

export interface MemoryTable {
  /** `DescribeTable` answers with this. Tests change it to stand for a table made wrong. */
  description: Record<string, unknown>;
  /** By partition key and sort key */
  items: Map<string, Item>;
}

export interface MemoryDynamoDb {
  backend: Backend;
  tables: Map<string, MemoryTable>;
  /** A table with the store classes' key schema */
  createTable(name: string): MemoryTable;
  /** Every item of a table */
  items(table: string): Item[];
  put(table: string, item: Item): void;
}

/**
 * DynamoDB in memory, for the operations the store and its boot checks send, as the DynamoDB
 * API reference describes them: DescribeTable, GetItem, PutItem and DeleteItem with the three
 * condition expressions the signer sends, Query on a partition (optional `begins_with` on the
 * sort key, either direction, `Limit`). The integration test runs the same signer against
 * DynamoDB Local.
 */
export function memoryDynamoDb(): MemoryDynamoDb {
  const tables = new Map<string, MemoryTable>();
  const idOf = (key: Item): string => `${key.pk?.S}\u0000${key.sk?.S}`;
  const ok = (body: unknown): BackendResponse => ({status: 200, body: JSON.stringify(body)});
  const conditionFailed = (): BackendResponse =>
    awsError(400, "ConditionalCheckFailedException", "The conditional request failed");
  /** Whether the write's condition holds for the item that is there now. null: not an expression the signer sends. */
  const conditionHolds = (
    input: {
      ConditionExpression?: string;
      ExpressionAttributeNames?: Record<string, string>;
      ExpressionAttributeValues?: Record<string, Attr>;
    },
    current: Item | undefined
  ): boolean | null => {
    switch (input.ConditionExpression) {
      case undefined:
        return true;
      case "attribute_not_exists(pk)":
        return current === undefined;
      case "#v = :expected":
        return (
          current?.[input.ExpressionAttributeNames?.["#v"] ?? ""]?.N ===
          input.ExpressionAttributeValues?.[":expected"]?.N
        );
      case "pk = :never":
        return current !== undefined && current.pk.S === input.ExpressionAttributeValues?.[":never"]?.S;
      default:
        return null;
    }
  };

  const memory: MemoryDynamoDb = {
    tables,
    createTable: (name) => {
      const table: MemoryTable = {
        description: {
          TableName: name,
          TableStatus: "ACTIVE",
          KeySchema: [
            {AttributeName: "pk", KeyType: "HASH"},
            {AttributeName: "sk", KeyType: "RANGE"},
          ],
          AttributeDefinitions: [
            {AttributeName: "pk", AttributeType: "S"},
            {AttributeName: "sk", AttributeType: "S"},
          ],
          TableArn: `arn:aws:dynamodb:${TEST_REGION}:111122223333:table/${name}`,
          DeletionProtectionEnabled: true,
        },
        items: new Map(),
      };
      tables.set(name, table);
      return table;
    },
    put: (name, item) => {
      tables.get(name)?.items.set(idOf(item), item);
    },
    items: (name) => Array.from(tables.get(name)?.items.values() ?? []),
    backend: async (operation, body) => {
      const input = JSON.parse(body);
      const table = tables.get(input.TableName);
      if (table === undefined) {
        return awsError(400, "ResourceNotFoundException", "Requested resource not found");
      }
      switch (operation) {
        case "DescribeTable":
          return ok({Table: table.description});
        case "GetItem": {
          const item = table.items.get(idOf(input.Key));
          return ok(item === undefined ? {} : {Item: item});
        }
        case "PutItem": {
          const holds = conditionHolds(input, table.items.get(idOf(input.Item)));
          if (holds === null) {
            return awsError(400, "ValidationException", `test: unsupported condition ${input.ConditionExpression}`);
          }
          if (!holds) return conditionFailed();
          table.items.set(idOf(input.Item), input.Item);
          return ok({});
        }
        case "Query": {
          const pk = input.ExpressionAttributeValues[":pk"]?.S;
          const prefix: string = input.ExpressionAttributeValues[":prefix"]?.S ?? "";
          const matches = Array.from(table.items.values())
            .filter((item) => item.pk.S === pk && (item.sk.S ?? "").startsWith(prefix))
            // Sort keys of type String are ordered by UTF-8 bytes
            .sort((a, b) => Buffer.compare(Buffer.from(a.sk.S ?? ""), Buffer.from(b.sk.S ?? "")));
          if (input.ScanIndexForward === false) matches.reverse();
          const page = matches.slice(0, input.Limit ?? matches.length);
          return ok({Items: page.map((item) => ({sk: item.sk})), Count: page.length, ScannedCount: page.length});
        }
        case "DeleteItem": {
          const holds = conditionHolds(input, table.items.get(idOf(input.Key)));
          if (holds === null) {
            return awsError(400, "ValidationException", `test: unsupported condition ${input.ConditionExpression}`);
          }
          if (!holds) return conditionFailed();
          table.items.delete(idOf(input.Key));
          return ok({});
        }
        default:
          return awsError(400, "UnknownOperationException", operation);
      }
    },
  };
  return memory;
}

/** Hands each request to DynamoDB Local at `url` (plain HTTP), unchanged */
export function dynamoDbLocalBackend(url: string): Backend {
  const target = new URL(url);
  return (operation, body, authorization) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: target.hostname,
          port: target.port,
          method: "POST",
          path: "/",
          headers: {
            "content-type": "application/x-amz-json-1.0",
            "x-amz-target": `DynamoDB_20120810.${operation}`,
            // DynamoDB Local reads the access key and Region from here; it checks no signature
            authorization,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve({status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString("utf8")}));
        }
      );
      req.on("error", reject);
      req.end(body);
    });
}

/** What a bundle would carry for a store behind `front` */
export function frontStore(front: DynamoDbFront, overrides: Partial<DynamoDbStorePayload> = {}): DynamoDbStorePayload {
  return {
    type: "dynamodb",
    region: TEST_REGION,
    slashingTable: "signer-slashing",
    historyTable: "signer-history",
    endpoint: front.endpoint,
    ...(front.endpoint.startsWith("https") ? {ca: front.ca} : {}),
    credentials: TEST_CREDENTIALS,
    ...overrides,
  };
}

export interface CapturedLog {
  logger: Logger;
  /** Every log call, with its context and error, as one string per call */
  lines: string[];
  text(): string;
}

/** A logger that keeps everything it is given, at every level */
export function captureLogger(): CapturedLog {
  const lines: string[] = [];
  const logger = new Proxy(
    {},
    {
      get:
        (_target, level: string) =>
        (message: string, context?: unknown, error?: Error): void => {
          const cause = error?.cause instanceof Error ? ` cause=${error.cause.stack}` : "";
          lines.push(`${level} ${message} ${JSON.stringify(context ?? {})} ${error?.stack ?? ""}${cause}`);
        },
    }
  ) as Logger;
  return {logger, lines, text: () => lines.join("\n")};
}

/**
 * A signer refuses every duty at or below the slot it booted in (the boot floor). Run a boot
 * with the clock before genesis, so that a test can sign duties of the current slot and of
 * past epochs. Only the boot sees that time.
 */
export async function bootBeforeGenesis<T>(boot: () => Promise<T>): Promise<T> {
  const bootTime = vi.spyOn(Date, "now").mockReturnValue(GENESIS_TIME * 1000 - 3000);
  try {
    return await boot();
  } finally {
    bootTime.mockRestore();
  }
}
