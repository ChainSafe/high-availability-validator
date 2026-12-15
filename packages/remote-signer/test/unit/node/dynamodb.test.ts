import {describe, expect, it} from "vitest";
import {DynamoDbStorePayload} from "../../../src/bundle/types.js";
import {resolveDynamoDbEndpoint} from "../../../src/node/dynamodbEndpoint.js";
import {Stores, createStores, describeStore} from "../../../src/node/stores.js";
import {DynamoDbFront, captureLogger, frontStore} from "../../utils/dynamodb.js";

// The tests that run against a DynamoDB endpoint over HTTPS or boot a SignerNode are in
// test/e2e-mainnet/node/dynamodb.test.ts

/** The names `frontStore` puts in a bundle */
const SLASHING = "signer-slashing";
const HISTORY = "signer-history";

/**
 * In place of a running endpoint: what `frontStore` reads of one. Nothing listens there. A store
 * that asked for a connection would show in `requests`, through `platform` below.
 */
const front = {
  endpoint: "https://127.0.0.1:8443",
  ca: "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n",
  requests: [],
} as Pick<DynamoDbFront, "endpoint" | "ca" | "requests"> as DynamoDbFront;

const platform = {
  name: "none",
  hostTrusted: true,
  dial: async (host: string, port: number): Promise<never> => {
    front.requests.push({operation: "dial", table: `${host}:${port}`, accessKeyId: "", status: 0});
    throw new Error("Nothing listens in this test");
  },
};

function open(store: Partial<DynamoDbStorePayload> = {}): Promise<Stores> {
  return createStores(frontStore(front, store), {
    platform,
    dangerouslyInsecure: false,
    pruneHistory: false,
    logger: captureLogger().logger,
  });
}

describe("dynamodb store", () => {
  describe("two tables", () => {
    it("refuses one table under both names, whoever built the config", async () => {
      await expect(open({historyTable: SLASHING})).rejects.toThrow("The dynamodb store needs two tables");
      await expect(open({historyTable: SLASHING.toUpperCase()})).rejects.toThrow("The dynamodb store needs two tables");
      expect(front.requests).toHaveLength(0);
    });
  });

  describe("endpoint", () => {
    it("is the bundle's, or the Region's public one", () => {
      expect(resolveDynamoDbEndpoint({region: "eu-west-1"})).toEqual({
        url: "https://dynamodb.eu-west-1.amazonaws.com",
        tls: true,
        host: "dynamodb.eu-west-1.amazonaws.com",
        port: 443,
      });
      expect(resolveDynamoDbEndpoint({region: "us-gov-west-1"}).host).toBe("dynamodb.us-gov-west-1.amazonaws.com");
      expect(resolveDynamoDbEndpoint({region: "cn-north-1"}).host).toBe("dynamodb.cn-north-1.amazonaws.com.cn");
      expect(resolveDynamoDbEndpoint({region: "eusc-de-east-1"}).host).toBe("dynamodb.eusc-de-east-1.amazonaws.eu");
      expect(() => resolveDynamoDbEndpoint({region: "us-iso-east-1"})).toThrow("set store.endpoint");
      expect(resolveDynamoDbEndpoint({region: "eu-west-1", endpoint: "http://127.0.0.1:8000"})).toEqual({
        url: "http://127.0.0.1:8000",
        tls: false,
        host: "127.0.0.1",
        port: 8000,
      });
      expect(resolveDynamoDbEndpoint({region: "eu-west-1", endpoint: "https://[::1]:8443"}).host).toBe("::1");
    });

    it("the start-up log line names the endpoint and both tables, never the credentials", () => {
      expect(describeStore(frontStore(front))).toEqual({
        store: "dynamodb",
        storeEndpoint: front.endpoint,
        storeSlashingTable: SLASHING,
        storeHistoryTable: HISTORY,
      });
    });
  });
});
