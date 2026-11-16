import {Root} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";
import {META_KEY, MetaRecord, decodeMetaRecord, encodeMetaRecord} from "../slashing/records.js";
import {RecordDecodeError, SignerError, SignerErrorCode} from "../util/errors.js";
import {SlashingStore} from "./interface.js";

/**
 * Bind a store to one network by creating its `meta` record.
 *
 * Put first, read second: the create-only `put` is the atomic "create if absent", so signers that start
 * at the same time cannot both create it. Only when the record already exists is it read back, to check
 * it is for the same network. Rejects if a different or unreadable `meta` exists.
 */
export async function initSlashingStore(store: SlashingStore, genesisValidatorsRoot: Root): Promise<void> {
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
    // put said the key exists, get says it does not
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store meta inconsistent");
  }
  assertMetaMatches(existing, genesisValidatorsRoot);
}

/**
 * Check a stored `meta` value binds the store to `genesisValidatorsRoot`.
 * Unreadable → STORE_UNAVAILABLE. Other network → INTERNAL.
 */
export function assertMetaMatches(value: Uint8Array, genesisValidatorsRoot: Root): void {
  let meta: MetaRecord;
  try {
    meta = decodeMetaRecord(value);
  } catch (e) {
    if (e instanceof RecordDecodeError) {
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, `Store meta invalid: ${e.message}`);
    }
    throw e;
  }
  if (!byteArrayEquals(meta.genesisValidatorsRoot, genesisValidatorsRoot)) {
    throw new SignerError({code: SignerErrorCode.INTERNAL}, "Store meta is bound to a different genesisValidatorsRoot");
  }
}
