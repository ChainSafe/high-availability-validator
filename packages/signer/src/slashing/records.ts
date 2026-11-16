import {Epoch, Root, Slot} from "@lodestar/types";
import {fromHex, toRootHex} from "@lodestar/utils";
import {ATTESTATION_WINDOW, BLOCK_WINDOW} from "../constants.js";
import {PubkeyHex} from "../types.js";
import {RecordDecodeError} from "../util/errors.js";

// Values are UTF-8 JSON; epochs and slots as decimal strings, roots as 0x-hex.

export const META_KEY = "meta";

export function blockKey(pubkey: PubkeyHex): string {
  return `block/${pubkey}`;
}

export function attestationKey(pubkey: PubkeyHex): string {
  return `attestation/${pubkey}`;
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

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", {fatal: true});

const DECIMAL_REGEX = /^(0|[1-9][0-9]*)$/;
const ROOT_REGEX = /^0x[0-9a-fA-F]{64}$/;

// ---- encode ----

function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value));
}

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

function parseJson(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = textDecoder.decode(bytes);
  } catch {
    throw new RecordDecodeError("Invalid UTF-8");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new RecordDecodeError("Invalid JSON");
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Require an object with exactly `keys` */
function asObject(value: unknown, keys: string[], what: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new RecordDecodeError(`${what}: not an object`);
  }
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(value, k))) {
    throw new RecordDecodeError(`${what}: expected fields ${keys.join(",")}`);
  }
  return value;
}

function asUint(value: unknown, what: string): number {
  if (typeof value !== "string" || !DECIMAL_REGEX.test(value)) {
    throw new RecordDecodeError(`${what}: not a decimal string`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RecordDecodeError(`${what}: out of range`);
  }
  return n;
}

function asRoot(value: unknown, what: string): Root {
  if (typeof value !== "string" || !ROOT_REGEX.test(value)) {
    throw new RecordDecodeError(`${what}: not a 32 byte 0x-hex root`);
  }
  return fromHex(value);
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new RecordDecodeError(`${what}: not an array`);
  }
  return value;
}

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
