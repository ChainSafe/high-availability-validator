import {Root} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";
import {META_KEY} from "../constants.js";
import {MetaRecord, decodeMetaRecord, encodeMetaRecord} from "../slashingProtection/records.js";
import {RecordDecodeError, SignerError, SignerErrorCode} from "../util/errors.js";
import {ISlashingStore} from "./interface.js";

/**
 * Put first, read second: the create-only `put` is the atomic "create if absent", so signers that start
 * at the same time cannot both create it. Only when the record already exists is it read back, to check
 * it is for the same network. Rejects if a different or unreadable `meta` exists.
 */
export async function initSlashingStore(store: ISlashingStore, genesisValidatorsRoot: Root): Promise<void> {
  const value = encodeMetaRecord({version: 1, genesisValidatorsRoot});
  let created: boolean;
  try {
    created = (await store.put(META_KEY, value, null)) !== null;
  } catch (e) {
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store put of meta failed", {cause: e});
  }
  if (created) return;

  let existing: Uint8Array | undefined;
  try {
    existing = (await store.get(META_KEY)).record?.value;
  } catch (e) {
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store get of meta failed", {cause: e});
  }
  if (existing === undefined) {
    throw new SignerError({code: SignerErrorCode.INTERNAL}, "Store meta inconsistent");
  }
  assertMetaMatches(existing, genesisValidatorsRoot);
}

/** Read `meta` and check it binds the store to `genesisValidatorsRoot`. Absent → `INTERNAL`. */
export async function verifyMeta(store: Pick<ISlashingStore, "get">, genesisValidatorsRoot: Root): Promise<number> {
  const {record, serverTimeMs} = await store.get(META_KEY);
  if (record === null) {
    throw new SignerError({code: SignerErrorCode.INTERNAL}, "Store meta is absent; initialize the store first");
  }
  assertMetaMatches(record.value, genesisValidatorsRoot);
  return serverTimeMs;
}

/**
 * Check a stored `meta` value binds the store to `genesisValidatorsRoot`.
 */
export function assertMetaMatches(value: Uint8Array, genesisValidatorsRoot: Root): void {
  let meta: MetaRecord;
  try {
    meta = decodeMetaRecord(value);
  } catch (e) {
    if (e instanceof RecordDecodeError) {
      throw new SignerError({code: SignerErrorCode.STORE_CORRUPTED}, `Store meta invalid: ${e.message}`);
    }
    throw e;
  }
  if (!byteArrayEquals(meta.genesisValidatorsRoot, genesisValidatorsRoot)) {
    throw new SignerError({code: SignerErrorCode.INTERNAL}, "Store meta is bound to a different genesisValidatorsRoot");
  }
}
