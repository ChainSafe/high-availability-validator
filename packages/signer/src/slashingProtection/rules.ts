import {Epoch, Root, Slot} from "@lodestar/types";
import {isEqualNonZeroRoot} from "../util/roots.js";
import {AttestationRecord, BlockRecord, XmssLeafRecord} from "./records.js";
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

export type XmssRuleDecision =
  | {result: RuleResult.refuse; reason: string}
  | {result: RuleResult.allowNoWrite; leaf: number}
  | {result: RuleResult.allowWrite; leaf: number};

/**
 * Commit-before-sign OTS leaf allocation rules for `leanXMSS`:
 * - Uninitialized record → refuse (never reset a key whose leaf counter may have been lost).
 * - Key leaf-range mismatch → refuse (record belongs to a different key generation).
 * - Same duty with identical non-zero `signingRoot` → idempotent reuse of the SAME leaf (zero new leaf consumed).
 * - Same duty with divergent `signingRoot` → hard refuse (prevents double-signing & OTS leaf reuse).
 * - Otherwise allocate `max(lastUsedLeaf + 1, firstLeaf)` if `<= lastLeaf`, else refuse (exhausted).
 */
export function checkXmssLeafRules(
  record: XmssLeafRecord | null,
  duty: string,
  signingRoot: Root,
  firstLeaf: number,
  lastLeaf: number
): XmssRuleDecision {
  if (record === null) {
    return {result: RuleResult.refuse, reason: "XMSS leaf record not initialized"};
  }
  if (record.firstLeaf !== firstLeaf || record.lastLeaf !== lastLeaf) {
    return {
      result: RuleResult.refuse,
      reason: `XMSS leaf range mismatch: store has ${record.firstLeaf}:${record.lastLeaf}, key has ${firstLeaf}:${lastLeaf}`,
    };
  }
  const existing = record.entries.find((e) => e.duty === duty);
  if (existing !== undefined) {
    if (isEqualNonZeroRoot(existing.signingRoot, signingRoot)) {
      return {result: RuleResult.allowNoWrite, leaf: existing.leaf};
    }
    return {result: RuleResult.refuse, reason: "divergent signing root for XMSS duty"};
  }
  const nextLeaf = Math.max(record.lastUsedLeaf + 1, firstLeaf);
  if (nextLeaf > lastLeaf) {
    return {result: RuleResult.refuse, reason: `XMSS key leaves exhausted at leaf ${lastLeaf}`};
  }
  return {result: RuleResult.allowWrite, leaf: nextLeaf};
}
