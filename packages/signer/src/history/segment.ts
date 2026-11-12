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

const SEGMENT_NAME_REGEX = /^history\/(\d{10})\/([0-9a-f]{16})-(\d{10})\.json$/;

function pad10(n: number): string {
  return String(n).padStart(10, "0");
}

/** `history/<epoch, 10 digits>/<instanceId>-<seq, 10 digits>.json` */
export function segmentName(epoch: Epoch, instanceId: string, seq: number): string {
  return `${HISTORY_PREFIX}${pad10(Math.max(0, epoch))}/${instanceId}-${pad10(seq)}.json`;
}

/** Epoch of a segment name, or null if the name is not a segment name */
export function parseSegmentEpoch(name: string): Epoch | null {
  const match = SEGMENT_NAME_REGEX.exec(name);
  return match === null ? null : Number(match[1]);
}

/** One `data` element per pubkey, in first-seen order; entries in buffer order. */
export function buildInterchange(genesisValidatorsRoot: Root, entries: HistoryEntry[]): InterchangeV5 {
  const byPubkey = new Map<PubkeyHex, InterchangeV5["data"][number]>();
  for (const entry of entries) {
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
