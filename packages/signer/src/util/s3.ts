import {S3Client} from "@aws-sdk/client-s3";

// Shared by the `s3` backends (03, 03c). One general purpose bucket, one region.
// The application builds the `S3Client` (credentials, region, transport) and owns its lifetime.

export interface S3StoreOptions {
  client: S3Client;
  bucket: string;
  /** Prepended to every object key, e.g. `mainnet/`. Default none. */
  prefix?: string;
}

export const HTTP_CONFLICT = 409;
export const HTTP_PRECONDITION_FAILED = 412;
