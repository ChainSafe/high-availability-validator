import {GetObjectCommand, PutObjectCommand, S3Client} from "@aws-sdk/client-s3";
import {
  captureResponseHeaders,
  httpStatusOf,
  isAwsError,
  serverTimeMsFromError,
  serverTimeMsFromHeaders,
} from "../../util/aws.js";
import {HTTP_CONFLICT, HTTP_PRECONDITION_FAILED, S3StoreOptions} from "../../util/s3.js";
import {assertStoreKey} from "../../util/storeKey.js";
import {ISlashingStore, StoreRead, Version} from "../interface.js";

export type {S3StoreOptions} from "../../util/s3.js";

/** Error code S3 returns for a missing object. A missing bucket (`NoSuchBucket`) is also a 404 and must not read as "absent". */
const NO_SUCH_KEY = "NoSuchKey";

/**
 * One object per key; the object body is the record value. Version = the object's ETag.
 * Record contents never repeat (03: entries only advance), so an equal ETag means an unchanged record.
 *
 * `put` is a conditional `PutObject`: `If-None-Match: *` to create, `If-Match: <etag>` to replace.
 * S3 answers 412 when the condition fails, 404 for `If-Match` on a missing object, and 409 when a
 * concurrent request conflicts; all three mean "not written" and return null so the caller re-reads.
 */
export class S3SlashingStore implements ISlashingStore {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(opts: S3StoreOptions) {
    this.client = opts.client;
    this.bucket = opts.bucket;
    this.prefix = opts.prefix ?? "";
  }

  async get(key: string): Promise<StoreRead> {
    assertStoreKey(key);
    try {
      const command = new GetObjectCommand({Bucket: this.bucket, Key: this.prefix + key});
      const headers = captureResponseHeaders(command);
      const output = await this.client.send(command);
      if (output.Body === undefined || output.ETag === undefined) {
        throw new Error("S3 GetObject response has no body or ETag");
      }
      const value = await output.Body.transformToByteArray();
      return {record: {value, version: output.ETag}, serverTimeMs: serverTimeMsFromHeaders(headers())};
    } catch (e) {
      if (isAwsError(e) && e.name === NO_SUCH_KEY) {
        return {record: null, serverTimeMs: serverTimeMsFromError(e)};
      }
      throw e;
    }
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    assertStoreKey(key);
    try {
      const output = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.prefix + key,
          Body: value,
          ContentType: "application/json",
          ...(expected === null ? {IfNoneMatch: "*"} : {IfMatch: expected}),
        })
      );
      if (output.ETag === undefined) throw new Error("S3 PutObject response has no ETag");
      return output.ETag;
    } catch (e) {
      const status = httpStatusOf(e);
      if (status === HTTP_PRECONDITION_FAILED || status === HTTP_CONFLICT) return null;
      if (isAwsError(e) && e.name === NO_SUCH_KEY && expected !== null) return null;
      throw e;
    }
  }
}
