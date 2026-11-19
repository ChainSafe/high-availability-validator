import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {Epoch} from "@lodestar/types";
import {HISTORY_PREFIX} from "../../constants.js";
import {httpStatusOf} from "../../util/aws.js";
import {HTTP_PRECONDITION_FAILED, S3StoreOptions} from "../../util/s3.js";
import {assertHistoryName} from "../../util/storeKey.js";
import {IHistoryStore} from "../interface.js";
import {parseSegmentName, segmentName} from "../segment.js";

export type {S3StoreOptions} from "../../util/s3.js";

/**
 * One object per segment, keyed by the segment name. `list` relies on general purpose buckets
 * returning keys in lexicographical order; directory buckets do not and are not supported.
 */
export class S3HistoryStore implements IHistoryStore {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(opts: S3StoreOptions) {
    this.client = opts.client;
    this.bucket = opts.bucket;
    this.prefix = opts.prefix ?? "";
  }

  async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
    const first = segmentName(epoch, instanceId, 0);
    // `history/<epoch>/<instanceId>-`
    const segmentPrefix = first.slice(0, first.lastIndexOf("-") + 1);
    let seq = 0;
    for await (const name of this.listNames(segmentPrefix)) {
      const parsed = parseSegmentName(name);
      if (parsed !== null && parsed.epoch === epoch && parsed.instanceId === instanceId) {
        seq = Math.max(seq, parsed.seq + 1);
      }
    }

    const name = segmentName(epoch, instanceId, seq);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.prefix + name,
          Body: value,
          ContentType: "application/json",
          IfNoneMatch: "*",
        })
      );
    } catch (e) {
      if (httpStatusOf(e) === HTTP_PRECONDITION_FAILED) {
        throw new Error(`History item already exists: ${name}`, {cause: e});
      }
      throw e;
    }
    return name;
  }

  list(): AsyncIterable<string> {
    return this.listNames(HISTORY_PREFIX);
  }

  async read(name: string): Promise<Uint8Array> {
    assertHistoryName(name);
    const output = await this.client.send(new GetObjectCommand({Bucket: this.bucket, Key: this.prefix + name}));
    if (output.Body === undefined) throw new Error("S3 GetObject response has no body");
    return output.Body.transformToByteArray();
  }

  async remove(name: string): Promise<void> {
    assertHistoryName(name);
    await this.client.send(new DeleteObjectCommand({Bucket: this.bucket, Key: this.prefix + name}));
  }

  /** Names under `namePrefix`, in key order, following continuation tokens */
  private async *listNames(namePrefix: string): AsyncIterable<string> {
    let continuationToken: string | undefined;
    do {
      const output = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: this.prefix + namePrefix,
          ContinuationToken: continuationToken,
        })
      );
      for (const object of output.Contents ?? []) {
        if (object.Key !== undefined) yield object.Key.slice(this.prefix.length);
      }
      continuationToken = output.IsTruncated ? output.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);
  }
}
