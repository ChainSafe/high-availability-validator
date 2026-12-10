import {describe, expect, it} from "vitest";
import {resolveDynamoDbEndpoint} from "../../../src/node/dynamodbEndpoint.js";

// The tests that run against a DynamoDB endpoint over HTTPS or boot a SignerNode are in
// test/e2e-mainnet/node/dynamodb.test.ts

describe("dynamodb store", () => {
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
  });
});
