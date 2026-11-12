import {Epoch, Root, Slot} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";
import {ATTESTATION_WINDOW, BLOCK_WINDOW} from "../constants.js";
import {AttestationEntry, AttestationRecord, BlockEntry, BlockRecord} from "./records.js";
import {AttestedStatus} from "./types.js";

// Slashing rules (03 "Rules"). Pure functions; evaluated top to bottom, first match wins.

export enum RuleResult {
  refuse = "refuse",
  allowNoWrite = "allowNoWrite",
  allowWrite = "allowWrite",
}

export type RuleDecision =
  | {result: RuleResult.refuse; reason: string}
  | {result: Exclude<RuleResult, RuleResult.refuse>};

const ALLOW_NO_WRITE: RuleDecision = {result: RuleResult.allowNoWrite};
const ALLOW_WRITE: RuleDecision = {result: RuleResult.allowWrite};

function refuse(reason: string): RuleDecision {
  return {result: RuleResult.refuse, reason};
}

function isZeroRoot(root: Root): boolean {
  return root.every((b) => b === 0);
}

/** Equal and non-zero. A zero root means "signed something unknown" and never matches. */
export function isEqualNonZeroRoot(a: Root, b: Root): boolean {
  return !isZeroRoot(a) && byteArrayEquals(a, b);
}

/** Block rules 1-4 */
export function checkBlockRules(record: BlockRecord | null, slot: Slot, signingRoot: Root): RuleDecision {
  const entries = record?.entries ?? [];
  const sameSlot = entries.find((e) => e.slot === slot);
  // 1. identical entry
  if (sameSlot !== undefined && isEqualNonZeroRoot(sameSlot.signingRoot, signingRoot)) {
    return ALLOW_NO_WRITE;
  }
  // 2. double proposal
  if (sameSlot !== undefined) {
    return refuse("double proposal");
  }
  // 3. lower bound
  if (record !== null && record.lowerBound !== null && slot <= record.lowerBound) {
    return refuse("slot at or below lower bound");
  }
  // 4.
  return ALLOW_WRITE;
}

/** Attestation rules 1-7 */
export function checkAttestationRules(
  record: AttestationRecord | null,
  source: Epoch,
  target: Epoch,
  signingRoot: Root
): RuleDecision {
  // 1.
  if (source > target) {
    return refuse("source exceeds target");
  }
  const entries = record?.entries ?? [];
  const sameTarget = entries.find((e) => e.targetEpoch === target);
  // 2. identical entry
  if (
    sameTarget !== undefined &&
    sameTarget.sourceEpoch === source &&
    isEqualNonZeroRoot(sameTarget.signingRoot, signingRoot)
  ) {
    return ALLOW_NO_WRITE;
  }
  // 3. double vote
  if (sameTarget !== undefined) {
    return refuse("double vote");
  }
  // 4. lower bound
  const lb = record?.lowerBound ?? null;
  if (lb !== null && (source < lb.sourceEpoch || target <= lb.targetEpoch)) {
    return refuse("source or target below lower bound");
  }
  // 5. new surrounds previous
  if (entries.some((e) => source < e.sourceEpoch && e.targetEpoch < target)) {
    return refuse("surrounds a previous attestation");
  }
  // 6. previous surrounds new
  if (entries.some((e) => e.sourceEpoch < source && target < e.targetEpoch)) {
    return refuse("surrounded by a previous attestation");
  }
  // 7.
  return ALLOW_WRITE;
}

/** Write + prune for blocks. Returns a new record; the input is not mutated. */
export function insertBlockEntry(record: BlockRecord | null, entry: BlockEntry, window = BLOCK_WINDOW): BlockRecord {
  const entries = [...(record?.entries ?? []), entry].sort((a, b) => a.slot - b.slot);
  let lowerBound = record?.lowerBound ?? null;
  while (entries.length > window) {
    const pruned = entries.shift();
    if (pruned === undefined) break;
    lowerBound = lowerBound === null ? pruned.slot : Math.max(lowerBound, pruned.slot);
  }
  return {lowerBound, entries};
}

/** Write + prune for attestations. Returns a new record; the input is not mutated. */
export function insertAttestationEntry(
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

/** `hasAttestedInEpoch` table (03 Algorithm) */
export function attestedInEpoch(record: AttestationRecord | null, epoch: Epoch): AttestedStatus {
  if (record === null) return AttestedStatus.no;
  // 1.
  if (record.entries.some((e) => e.targetEpoch === epoch)) return AttestedStatus.yes;
  // 2.
  if (record.lowerBound !== null && epoch === record.lowerBound.targetEpoch) return AttestedStatus.yes;
  // 3.
  if (record.lowerBound !== null && epoch < record.lowerBound.targetEpoch) return AttestedStatus.unknown;
  // 4.
  return AttestedStatus.no;
}
