import {S3Client} from "@aws-sdk/client-s3";
import {beforeEach, describe, expect, it} from "vitest";
import {S3HistoryStore} from "../../../../src/historyStore/stores/s3.js";
import {S3SlashingStore} from "../../../../src/slashingStore/stores/s3.js";
import {FakeS3} from "../../../utils/fakes/s3.js";
import {utf8} from "../../../utils/roots.js";
import {describeHistoryStore} from "../../../utils/storeSuites.js";

const BUCKET = "signer-test";

function makeClient(fake: FakeS3): S3Client {
  return new S3Client({
    region: "us-east-1",
    credentials: {accessKeyId: "test", secretAccessKey: "test"},
    forcePathStyle: true,
    maxAttempts: 1,
    requestHandler: fake as any,
  });
}

describe("historyStore / stores / S3HistoryStore", () => {
  let fake: FakeS3;
  let client: S3Client;

  beforeEach(() => {
    fake = new FakeS3(BUCKET);
    client = makeClient(fake);
  });

  describeHistoryStore("s3", () => {
    fake.pageSize = 4;
    return new S3HistoryStore({client, bucket: BUCKET});
  });

  it("append is create-only: sends If-None-Match: *", async () => {
    const store = new S3HistoryStore({client, bucket: BUCKET});
    await store.append(1, "aaaaaaaaaaaaaaaa", utf8("x"));
    const put = fake.requests.find((r) => r.method === "PUT");
    expect(put?.headers["if-none-match"]).toBe("*");
  });

  it("append rejects if the name was taken between the listing and the write", async () => {
    const store = new S3HistoryStore({client, bucket: BUCKET});
    await store.append(1, "aaaaaaaaaaaaaaaa", utf8("x"));
    // hide the existing segment from the listing only
    const original = fake.pageSize;
    fake.pageSize = 0;
    fake.failNext = () => {
      fake.pageSize = original;
      return {
        statusCode: 200,
        headers: {"content-type": "application/xml"},
        body: undefined,
      };
    };
    await expect(store.append(1, "aaaaaaaaaaaaaaaa", utf8("y"))).rejects.toThrow();
    expect(fake.objects.size).toBe(1);
  });

  it("prefix: list returns names without it and does not see other objects", async () => {
    const store = new S3HistoryStore({client, bucket: BUCKET, prefix: "mainnet/"});
    const name = await store.append(1, "aaaaaaaaaaaaaaaa", utf8("x"));
    await new S3SlashingStore({client, bucket: BUCKET, prefix: "mainnet/"}).put("meta", utf8("m"), null);
    expect(Array.from(fake.objects.keys()).sort()).toEqual([`mainnet/${name}`, "mainnet/meta"]);
    expect(await Array.fromAsync(store.list())).toEqual([name]);
  });
});
