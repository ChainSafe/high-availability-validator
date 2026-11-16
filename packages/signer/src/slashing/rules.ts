import {Epoch, Root, Slot} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";
import {AttestationRecord, BlockRecord} from "./records.js";
import {AttestedStatus} from "./types.js";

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

export function checkBlockRules(record: BlockRecord | null, slot: Slot, signingRoot: Root): RuleDecision {
  const entries = record?.entries ?? [];
  const sameSlot = entries.find((e) => e.slot === slot);
  // duplicate entry
  if (sameSlot !== undefined && isEqualNonZeroRoot(sameSlot.signingRoot, signingRoot)) {
    return ALLOW_NO_WRITE;
  }
  // double proposal
  if (sameSlot !== undefined) {
    return refuse("double proposal");
  }
  // lower bound
  if (record !== null && record.lowerBound !== null && slot <= record.lowerBound) {
    return refuse("slot at or below lower bound");
  }
  return ALLOW_WRITE;
}

export function checkAttestationRules(
  record: AttestationRecord | null,
  source: Epoch,
  target: Epoch,
  signingRoot: Root
): RuleDecision {
  if (source > target) {
    return refuse("source exceeds target");
  }
  const entries = record?.entries ?? [];
  const sameTarget = entries.find((e) => e.targetEpoch === target);
  // duplicate entry
  if (
    sameTarget !== undefined &&
    sameTarget.sourceEpoch === source &&
    isEqualNonZeroRoot(sameTarget.signingRoot, signingRoot)
  ) {
    return ALLOW_NO_WRITE;
  }
  // double vote
  if (sameTarget !== undefined) {
    return refuse("double vote");
  }
  // lower bound
  const lb = record?.lowerBound ?? null;
  if (lb !== null && (source < lb.sourceEpoch || target <= lb.targetEpoch)) {
    return refuse("source or target below lower bound");
  }
  // new surrounds previous
  if (entries.some((e) => source < e.sourceEpoch && e.targetEpoch < target)) {
    return refuse("surrounds a previous attestation");
  }
  // previous surrounds new
  if (entries.some((e) => e.sourceEpoch < source && target < e.targetEpoch)) {
    return refuse("surrounded by a previous attestation");
  }
  return ALLOW_WRITE;
}

export function attestedInEpoch(record: AttestationRecord | null, epoch: Epoch): AttestedStatus {
  if (record === null) return AttestedStatus.no;
  if (record.entries.some((e) => e.targetEpoch === epoch)) return AttestedStatus.yes;
  if (record.lowerBound !== null && epoch === record.lowerBound.targetEpoch) return AttestedStatus.yes;
  if (record.lowerBound !== null && epoch < record.lowerBound.targetEpoch) return AttestedStatus.unknown;
  return AttestedStatus.no;
}
