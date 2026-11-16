import {S3Client} from "@aws-sdk/client-s3";
import {beforeEach, describe, expect, it} from "vitest";
import {S3SlashingStore} from "../../../../src/slashingStore/stores/s3.js";
import {FakeS3, xmlError} from "../../../utils/fakes/s3.js";
import {fromUtf8, utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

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

describe("slashingStore / stores / S3SlashingStore", () => {
  let fake: FakeS3;
  let client: S3Client;

  beforeEach(() => {
    fake = new FakeS3(BUCKET);
    client = makeClient(fake);
  });

  describeSlashingStore("s3", () => new S3SlashingStore({client, bucket: BUCKET}));

  it("serverTimeMs is the Date header of the response, for a hit and for a miss", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    fake.nowMs = Date.UTC(2026, 4, 5, 6, 7, 8);
    expect((await store.get("meta")).serverTimeMs).toBe(fake.nowMs);
    await store.put("meta", utf8("one"), null);
    fake.nowMs += 5000;
    expect((await store.get("meta")).serverTimeMs).toBe(fake.nowMs);
  });

  it("the Date header has 1 s resolution: sub-second time is lost", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    fake.nowMs = Date.UTC(2026, 0, 1, 0, 0, 0) + 999;
    expect((await store.get("meta")).serverTimeMs).toBe(Date.UTC(2026, 0, 1, 0, 0, 0));
  });

  it("a response without a Date header is an error", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    fake.failNext = () => ({...xmlError(404, "NoSuchKey"), headers: {date: ""}});
    await expect(store.get("meta")).rejects.toThrow(/Date/);
  });

  it("create sends If-None-Match: *, replace sends If-Match with the ETag", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    const v1 = await store.put("meta", utf8("one"), null);
    await store.put("meta", utf8("two"), v1);
    const puts = fake.requests.filter((r) => r.method === "PUT");
    expect(puts[0].headers["if-none-match"]).toBe("*");
    expect(puts[0].headers["if-match"]).toBeUndefined();
    expect(puts[1].headers["if-match"]).toBe(v1);
    expect(puts[1].headers["if-none-match"]).toBeUndefined();
  });

  it("the version is the object's ETag", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    const version = await store.put("meta", utf8("one"), null);
    expect(version).toBe(fake.objects.get("meta")?.etag);
  });

  it("409 conflict on a conditional put is 'not written'", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    fake.failNext = () => xmlError(409, "ConditionalRequestConflict");
    expect(await store.put("meta", utf8("one"), null)).toBeNull();
    expect(fake.objects.has("meta")).toBe(false);
  });

  it("other errors reject: 500 on get and put, 404 on create", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET});
    fake.failNext = () => xmlError(500, "InternalError");
    await expect(store.get("meta")).rejects.toThrow();
    fake.failNext = () => xmlError(500, "InternalError");
    await expect(store.put("meta", utf8("one"), null)).rejects.toThrow();
    fake.failNext = () => xmlError(403, "AccessDenied");
    await expect(store.put("meta", utf8("one"), null)).rejects.toThrow();
    fake.failNext = () => xmlError(404, "NoSuchBucket");
    await expect(store.put("meta", utf8("one"), null)).rejects.toThrow();
  });

  it("a missing bucket is an error, not an absent record", async () => {
    const store = new S3SlashingStore({client, bucket: "other-bucket"});
    await expect(store.get("meta")).rejects.toThrow();
    await expect(store.put("meta", utf8("one"), '"etag"')).rejects.toThrow();
  });

  it("prefix is prepended to every object key", async () => {
    const store = new S3SlashingStore({client, bucket: BUCKET, prefix: "mainnet/"});
    await store.put("block/0xaa", utf8("one"), null);
    expect(Array.from(fake.objects.keys())).toEqual(["mainnet/block/0xaa"]);
    expect(fromUtf8((await store.get("block/0xaa")).record?.value ?? new Uint8Array())).toBe("one");
  });
});
