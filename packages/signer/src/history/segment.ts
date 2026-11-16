import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {Epoch, Root, Slot} from "@lodestar/types";
import {toRootHex} from "@lodestar/utils";
import {PubkeyHex} from "../types.js";

// History segments (03c "Segments"): every segment is a complete EIP-3076 interchange file, format version 5.

export const HISTORY_PREFIX = "history/";
export const INTERCHANGE_FORMAT_VERSION = "5";

export type HistoryEntry =
  | {type: "block"; pubkey: PubkeyHex; slot: Slot; signingRoot: Root}
  | {type: "attestation"; pubkey: PubkeyHex; sourceEpoch: Epoch; targetEpoch: Epoch; signingRoot: Root};

export interface InterchangeV5 {
  metadata: {interchange_format_version: string; genesis_validators_root: string};
  data: {
    pubkey: string;
    signed_blocks: {slot: string; signing_root: string}[];
    signed_attestations: {source_epoch: string; target_epoch: string; signing_root: string}[];
  }[];
}

const SEGMENT_NAME_REGEX = /^history\/(\d{10})\/([0-9a-f]{16})-(\d{4})\.json$/;

const EPOCH_DIGITS = 10;
/** `seq` restarts at 0 in every epoch, so it stays small */
const SEQ_DIGITS = 4;

function pad(n: number, digits: number): string {
  return String(n).padStart(digits, "0");
}

/** `history/<epoch, 10 digits>/<instanceId>-<seq, 4 digits>.json` */
export function segmentName(epoch: Epoch, instanceId: string, seq: number): string {
  return `${HISTORY_PREFIX}${pad(Math.max(0, epoch), EPOCH_DIGITS)}/${instanceId}-${pad(seq, SEQ_DIGITS)}.json`;
}

/** Parts of a segment name, or null if the name is not a segment name */
export function parseSegmentName(name: string): {epoch: Epoch; instanceId: string; seq: number} | null {
  const match = SEGMENT_NAME_REGEX.exec(name);
  return match === null ? null : {epoch: Number(match[1]), instanceId: match[2], seq: Number(match[3])};
}

/** Epoch of a segment name, or null if the name is not a segment name */
export function parseSegmentEpoch(name: string): Epoch | null {
  return parseSegmentName(name)?.epoch ?? null;
}

/** Epoch an entry belongs to: the epoch of a block's slot, or an attestation's target epoch */
export function entryEpoch(entry: HistoryEntry): Epoch {
  return entry.type === "block" ? Math.floor(entry.slot / SLOTS_PER_EPOCH) : entry.targetEpoch;
}

/** Entries grouped by `entryEpoch`, groups in ascending epoch order. Input order is not assumed. */
export function groupByEpoch(entries: HistoryEntry[]): [Epoch, HistoryEntry[]][] {
  const groups = new Map<Epoch, HistoryEntry[]>();
  for (const entry of entries) {
    const epoch = entryEpoch(entry);
    const group = groups.get(epoch);
    if (group === undefined) groups.set(epoch, [entry]);
    else group.push(entry);
  }
  return Array.from(groups).sort(([a], [b]) => a - b);
}

/** Order: pubkey; blocks before attestations; slot, or target epoch then source epoch */
function compareEntries(a: HistoryEntry, b: HistoryEntry): number {
  if (a.pubkey !== b.pubkey) return a.pubkey < b.pubkey ? -1 : 1;
  if (a.type === "block") return b.type === "block" ? a.slot - b.slot : -1;
  if (b.type === "block") return 1;
  return a.targetEpoch - b.targetEpoch || a.sourceEpoch - b.sourceEpoch;
}

/** One `data` element per pubkey. Sorted by pubkey, then slot / target epoch, whatever the input order. */
export function buildInterchange(genesisValidatorsRoot: Root, entries: HistoryEntry[]): InterchangeV5 {
  const byPubkey = new Map<PubkeyHex, InterchangeV5["data"][number]>();
  for (const entry of entries.toSorted(compareEntries)) {
    let item = byPubkey.get(entry.pubkey);
    if (item === undefined) {
      item = {pubkey: entry.pubkey, signed_blocks: [], signed_attestations: []};
      byPubkey.set(entry.pubkey, item);
    }
    if (entry.type === "block") {
      item.signed_blocks.push({slot: String(entry.slot), signing_root: toRootHex(entry.signingRoot)});
    } else {
      item.signed_attestations.push({
        source_epoch: String(entry.sourceEpoch),
        target_epoch: String(entry.targetEpoch),
        signing_root: toRootHex(entry.signingRoot),
      });
    }
  }
  return {
    metadata: {
      interchange_format_version: INTERCHANGE_FORMAT_VERSION,
      genesis_validators_root: toRootHex(genesisValidatorsRoot),
    },
    data: Array.from(byPubkey.values()),
  };
}

export function encodeSegment(genesisValidatorsRoot: Root, entries: HistoryEntry[]): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(buildInterchange(genesisValidatorsRoot, entries)));
}
