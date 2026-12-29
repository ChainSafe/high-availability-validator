import {Epoch, Root, Slot} from "@lodestar/types";
import {toRootHex} from "@lodestar/utils";
import {ATTESTATION_WINDOW, BLOCK_WINDOW} from "../constants.js";
import {XMSS_LEAF_WINDOW} from "../pq/constants.js";
import {PubkeyHex} from "../types.js";
import {RecordDecodeError} from "../util/errors.js";
import {asArray, asObject, asRoot, asUint, encodeJson, parseJson} from "../util/json.js";

// Values are UTF-8 JSON; epochs and slots as decimal strings, roots as 0x-hex.

export function blockKey(pubkey: PubkeyHex): string {
  return `block/${pubkey}`;
}

export function attestationKey(pubkey: PubkeyHex): string {
  return `attestation/${pubkey}`;
}

export function xmssLeafKey(pubkey: PubkeyHex): string {
  return `xmss/${pubkey}`;
}

export interface MetaRecord {
  version: 1;
  genesisValidatorsRoot: Root;
}

export interface BlockEntry {
  slot: Slot;
  /** Zero root = signed something unknown at this slot; never matches */
  signingRoot: Root;
}

export interface BlockRecord {
  /** Refuse slot <= lowerBound. null = no bound. */
  lowerBound: Slot | null;
  /** Ascending by slot, unique slot, length <= BLOCK_WINDOW */
  entries: BlockEntry[];
}

export interface AttestationEntry {
  sourceEpoch: Epoch;
  targetEpoch: Epoch;
  /** Zero root = signed something unknown at this target; never matches */
  signingRoot: Root;
}

export interface AttestationLowerBound {
  sourceEpoch: Epoch;
  targetEpoch: Epoch;
}

export interface AttestationRecord {
  /** Refuse source < lowerBound.sourceEpoch or target <= lowerBound.targetEpoch. null = no bound. */
  lowerBound: AttestationLowerBound | null;
  /** Ascending by targetEpoch, unique targetEpoch, length <= ATTESTATION_WINDOW */
  entries: AttestationEntry[];
}

export interface XmssLeafEntry {
  /** Unique duty identifier within a key, e.g. `0x00000000:123` (`domainTypeHex:signingSlot`) */
  duty: string;
  slot: Slot;
  /** OTS leaf index allocated for this duty (strictly increasing across distinct duties) */
  leaf: number;
  signingRoot: Root;
}

export interface XmssLeafRecord {
  /** Highest OTS leaf committed. Leaf 0 is reserved for registration PoP; signing starts at >= 1. */
  lastUsedLeaf: number;
  firstLeaf: number;
  lastLeaf: number;
  /** Ascending by leaf, unique duty and unique leaf, length <= XMSS_LEAF_WINDOW */
  entries: XmssLeafEntry[];
}

export function updateBlockRecord(record: BlockRecord | null, entry: BlockEntry, window = BLOCK_WINDOW): BlockRecord {
  const entries = [...(record?.entries ?? []), entry].sort((a, b) => a.slot - b.slot);
  let lowerBound = record?.lowerBound ?? null;
  while (entries.length > window) {
    const pruned = entries.shift();
    if (pruned === undefined) break;
    lowerBound = lowerBound === null ? pruned.slot : Math.max(lowerBound, pruned.slot);
  }
  return {lowerBound, entries};
}

export function updateAttestationRecord(
  record: AttestationRecord | null,
  entry: AttestationEntry,
  window = ATTESTATION_WINDOW
): AttestationRecord {
  const entries = [...(record?.entries ?? []), entry].sort((a, b) => a.targetEpoch - b.targetEpoch);
  let lowerBound = record?.lowerBound ?? null;
  while (entries.length > window) {
    const pruned = entries.shift();
    if (pruned === undefined) break;
    lowerBound =
      lowerBound === null
        ? {sourceEpoch: pruned.sourceEpoch, targetEpoch: pruned.targetEpoch}
        : {
            sourceEpoch: Math.max(lowerBound.sourceEpoch, pruned.sourceEpoch),
            targetEpoch: Math.max(lowerBound.targetEpoch, pruned.targetEpoch),
          };
  }
  return {lowerBound, entries};
}

export function updateXmssLeafRecord(
  record: XmssLeafRecord,
  entry: XmssLeafEntry,
  window = XMSS_LEAF_WINDOW
): XmssLeafRecord {
  const entries = [...record.entries, entry].sort((a, b) => a.leaf - b.leaf);
  while (entries.length > window) {
    entries.shift();
  }
  return {
    lastUsedLeaf: Math.max(record.lastUsedLeaf, entry.leaf),
    firstLeaf: record.firstLeaf,
    lastLeaf: record.lastLeaf,
    entries,
  };
}

// ---- encode ----

export function encodeMetaRecord(meta: MetaRecord): Uint8Array {
  return encodeJson({version: meta.version, genesisValidatorsRoot: toRootHex(meta.genesisValidatorsRoot)});
}

export function encodeBlockRecord(record: BlockRecord): Uint8Array {
  return encodeJson({
    lowerBound: record.lowerBound === null ? null : String(record.lowerBound),
    entries: record.entries.map((e) => ({slot: String(e.slot), signingRoot: toRootHex(e.signingRoot)})),
  });
}

export function encodeAttestationRecord(record: AttestationRecord): Uint8Array {
  return encodeJson({
    lowerBound:
      record.lowerBound === null
        ? null
        : {sourceEpoch: String(record.lowerBound.sourceEpoch), targetEpoch: String(record.lowerBound.targetEpoch)},
    entries: record.entries.map((e) => ({
      sourceEpoch: String(e.sourceEpoch),
      targetEpoch: String(e.targetEpoch),
      signingRoot: toRootHex(e.signingRoot),
    })),
  });
}

// ---- decode ----

export function decodeMetaRecord(bytes: Uint8Array): MetaRecord {
  const obj = asObject(parseJson(bytes), ["version", "genesisValidatorsRoot"], "meta");
  if (obj.version !== 1) {
    throw new RecordDecodeError("meta: unsupported version");
  }
  return {version: 1, genesisValidatorsRoot: asRoot(obj.genesisValidatorsRoot, "meta.genesisValidatorsRoot")};
}

export function decodeBlockRecord(bytes: Uint8Array): BlockRecord {
  const obj = asObject(parseJson(bytes), ["lowerBound", "entries"], "block");
  const lowerBound = obj.lowerBound === null ? null : asUint(obj.lowerBound, "block.lowerBound");
  const rawEntries = asArray(obj.entries, "block.entries");
  if (rawEntries.length > BLOCK_WINDOW) {
    throw new RecordDecodeError("block.entries: exceeds window");
  }
  const entries: BlockEntry[] = [];
  for (const raw of rawEntries) {
    const e = asObject(raw, ["slot", "signingRoot"], "block.entry");
    const entry: BlockEntry = {
      slot: asUint(e.slot, "block.entry.slot"),
      signingRoot: asRoot(e.signingRoot, "block.entry.signingRoot"),
    };
    const prev = entries.at(-1);
    if (prev !== undefined && entry.slot <= prev.slot) {
      throw new RecordDecodeError("block.entries: not strictly ascending by slot");
    }
    entries.push(entry);
  }
  return {lowerBound, entries};
}

export function decodeAttestationRecord(bytes: Uint8Array): AttestationRecord {
  const obj = asObject(parseJson(bytes), ["lowerBound", "entries"], "attestation");
  let lowerBound: AttestationLowerBound | null = null;
  if (obj.lowerBound !== null) {
    const lb = asObject(obj.lowerBound, ["sourceEpoch", "targetEpoch"], "attestation.lowerBound");
    lowerBound = {
      sourceEpoch: asUint(lb.sourceEpoch, "attestation.lowerBound.sourceEpoch"),
      targetEpoch: asUint(lb.targetEpoch, "attestation.lowerBound.targetEpoch"),
    };
  }
  const rawEntries = asArray(obj.entries, "attestation.entries");
  if (rawEntries.length > ATTESTATION_WINDOW) {
    throw new RecordDecodeError("attestation.entries: exceeds window");
  }
  const entries: AttestationEntry[] = [];
  for (const raw of rawEntries) {
    const e = asObject(raw, ["sourceEpoch", "targetEpoch", "signingRoot"], "attestation.entry");
    const entry: AttestationEntry = {
      sourceEpoch: asUint(e.sourceEpoch, "attestation.entry.sourceEpoch"),
      targetEpoch: asUint(e.targetEpoch, "attestation.entry.targetEpoch"),
      signingRoot: asRoot(e.signingRoot, "attestation.entry.signingRoot"),
    };
    const prev = entries.at(-1);
    if (prev !== undefined && entry.targetEpoch <= prev.targetEpoch) {
      throw new RecordDecodeError("attestation.entries: not strictly ascending by targetEpoch");
    }
    entries.push(entry);
  }
  return {lowerBound, entries};
}

// ---- high watermark (03 Algorithm: floor) ----

/** Highest slot in the record, entries and lowerBound included. null if neither exists. */
export function blockRecordHigh(record: BlockRecord | null): Slot | null {
  if (record === null) return null;
  const last = record.entries.at(-1);
  const candidates = [record.lowerBound, last?.slot ?? null].filter((v): v is number => v !== null);
  return candidates.length === 0 ? null : Math.max(...candidates);
}

/** Highest target epoch in the record, entries and lowerBound included. null if neither exists. */
export function attestationRecordHigh(record: AttestationRecord | null): Epoch | null {
  if (record === null) return null;
  const last = record.entries.at(-1);
  const candidates = [record.lowerBound?.targetEpoch ?? null, last?.targetEpoch ?? null].filter(
    (v): v is number => v !== null
  );
  return candidates.length === 0 ? null : Math.max(...candidates);
}

// ---- XMSS OTS leaf records ----

const DUTY_REGEX = /^0x[0-9a-f]{8}:(0|[1-9][0-9]*)$/;

export function encodeXmssLeafRecord(record: XmssLeafRecord): Uint8Array {
  return encodeJson({
    lastUsedLeaf: String(record.lastUsedLeaf),
    firstLeaf: String(record.firstLeaf),
    lastLeaf: String(record.lastLeaf),
    entries: record.entries.map((e) => ({
      duty: e.duty,
      slot: String(e.slot),
      leaf: String(e.leaf),
      signingRoot: toRootHex(e.signingRoot),
    })),
  });
}

export function decodeXmssLeafRecord(bytes: Uint8Array): XmssLeafRecord {
  const obj = asObject(parseJson(bytes), ["lastUsedLeaf", "firstLeaf", "lastLeaf", "entries"], "xmss");
  const lastUsedLeaf = asUint(obj.lastUsedLeaf, "xmss.lastUsedLeaf");
  const firstLeaf = asUint(obj.firstLeaf, "xmss.firstLeaf");
  const lastLeaf = asUint(obj.lastLeaf, "xmss.lastLeaf");
  if (lastLeaf < firstLeaf) {
    throw new RecordDecodeError("xmss: lastLeaf < firstLeaf");
  }
  const rawEntries = asArray(obj.entries, "xmss.entries");
  if (rawEntries.length > XMSS_LEAF_WINDOW) {
    throw new RecordDecodeError("xmss.entries: exceeds window");
  }
  const entries: XmssLeafEntry[] = [];
  const seenDuties = new Set<string>();
  for (const raw of rawEntries) {
    const e = asObject(raw, ["duty", "slot", "leaf", "signingRoot"], "xmss.entry");
    if (typeof e.duty !== "string" || !DUTY_REGEX.test(e.duty)) {
      throw new RecordDecodeError("xmss.entry.duty: invalid duty key");
    }
    if (seenDuties.has(e.duty)) {
      throw new RecordDecodeError("xmss.entries: duplicate duty");
    }
    seenDuties.add(e.duty);
    const entry: XmssLeafEntry = {
      duty: e.duty,
      slot: asUint(e.slot, "xmss.entry.slot"),
      leaf: asUint(e.leaf, "xmss.entry.leaf"),
      signingRoot: asRoot(e.signingRoot, "xmss.entry.signingRoot"),
    };
    if (entry.leaf > lastUsedLeaf) {
      throw new RecordDecodeError("xmss.entry.leaf: exceeds lastUsedLeaf");
    }
    const prev = entries.at(-1);
    if (prev !== undefined && entry.leaf <= prev.leaf) {
      throw new RecordDecodeError("xmss.entries: not strictly ascending by leaf");
    }
    entries.push(entry);
  }
  return {lastUsedLeaf, firstLeaf, lastLeaf, entries};
}

/** Monotonic high watermark for rollback detection: highest committed leaf index. */
export function xmssLeafRecordHigh(record: XmssLeafRecord | null): number | null {
  return record === null ? null : record.lastUsedLeaf;
}
