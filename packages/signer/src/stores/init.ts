import {Root} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";
import {META_KEY, decodeMetaRecord, encodeMetaRecord} from "../slashing/records.js";
import {RecordDecodeError, SignerError, SignerErrorCode} from "../util/errors.js";
import {SlashingStore} from "./interface.js";

/**
 * Bind an empty store to one network by creating its `meta` record with a create-only `put`.
 * Succeeds if an identical `meta` already exists. Rejects if a different or unreadable `meta` exists.
 *
 * `meta` creation is an application concern (open question Q3); `SignerCore.init` only verifies it.
 */
export async function initSlashingStore(store: SlashingStore, genesisValidatorsRoot: Root): Promise<void> {
  const value = encodeMetaRecord({version: 1, genesisValidatorsRoot});
  let version: string | null;
  try {
    version = await store.put(META_KEY, value, null);
  } catch (e) {
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store put of meta failed", {cause: e});
  }
  if (version !== null) return;

  let read: Awaited<ReturnType<SlashingStore["get"]>>;
  try {
    read = await store.get(META_KEY);
  } catch (e) {
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store get of meta failed", {cause: e});
  }
  if (read.record === null) {
    // put said the key exists, get says it does not
    throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store meta inconsistent");
  }
  try {
    const meta = decodeMetaRecord(read.record.value);
    if (!byteArrayEquals(meta.genesisValidatorsRoot, genesisValidatorsRoot)) {
      throw new SignerError(
        {code: SignerErrorCode.INTERNAL},
        "Store meta is bound to a different genesisValidatorsRoot"
      );
    }
  } catch (e) {
    if (e instanceof RecordDecodeError) {
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, `Store meta invalid: ${e.message}`);
    }
    throw e;
  }
}
