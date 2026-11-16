import {describe, expect, it} from "vitest";
import {AttestationRecord, BlockRecord} from "../../../src/slashing/records.js";
import {
  RuleResult,
  attestedInEpoch,
  checkAttestationRules,
  checkBlockRules,
  isEqualNonZeroRoot,
} from "../../../src/slashing/rules.js";
import {AttestedStatus} from "../../../src/slashing/types.js";
import {ZERO_ROOT, root} from "../../utils/roots.js";

const R1 = root(1);
const R2 = root(2);

describe("slashing / rules", () => {
  it("isEqualNonZeroRoot", () => {
    expect(isEqualNonZeroRoot(R1, root(1))).toBe(true);
    expect(isEqualNonZeroRoot(R1, R2)).toBe(false);
    expect(isEqualNonZeroRoot(ZERO_ROOT, ZERO_ROOT)).toBe(false);
  });

  describe("block rules", () => {
    const record: BlockRecord = {
      lowerBound: 10,
      entries: [
        {slot: 12, signingRoot: R1},
        {slot: 14, signingRoot: ZERO_ROOT},
      ],
    };

    const cases: {name: string; record: BlockRecord | null; slot: number; root: Uint8Array; expected: RuleResult}[] = [
      {name: "no record → allow, write", record: null, slot: 0, root: R1, expected: RuleResult.allowWrite},
      {
        name: "empty record → allow, write",
        record: {lowerBound: null, entries: []},
        slot: 5,
        root: R1,
        expected: RuleResult.allowWrite,
      },
      {name: "1: identical entry → allow, no write", record, slot: 12, root: R1, expected: RuleResult.allowNoWrite},
      {name: "2: same slot, different root → refuse", record, slot: 12, root: R2, expected: RuleResult.refuse},
      {name: "2: zero-root entry never matches", record, slot: 14, root: ZERO_ROOT, expected: RuleResult.refuse},
      {name: "2: zero-root entry vs real root", record, slot: 14, root: R1, expected: RuleResult.refuse},
      {name: "3: slot == lowerBound → refuse", record, slot: 10, root: R1, expected: RuleResult.refuse},
      {name: "3: slot < lowerBound → refuse", record, slot: 3, root: R1, expected: RuleResult.refuse},
      {name: "4: slot == lowerBound + 1 → allow, write", record, slot: 11, root: R1, expected: RuleResult.allowWrite},
      {name: "4: slot between entries → allow, write", record, slot: 13, root: R1, expected: RuleResult.allowWrite},
      {name: "4: new highest slot → allow, write", record, slot: 20, root: R1, expected: RuleResult.allowWrite},
      {
        name: "1 precedes 3: identical entry at or below a raised bound is still allowed",
        record: {lowerBound: 12, entries: [{slot: 12, signingRoot: R1}]},
        slot: 12,
        root: R1,
        expected: RuleResult.allowNoWrite,
      },
    ];

    it.each(cases)("$name", ({record, slot, root, expected}) => {
      expect(checkBlockRules(record, slot, root).result).toBe(expected);
    });

    it("refusals carry a reason", () => {
      const d = checkBlockRules(record, 12, R2);
      expect(d).toEqual({result: RuleResult.refuse, reason: "double proposal"});
    });
  });

  describe("attestation rules", () => {
    const record: AttestationRecord = {
      lowerBound: {sourceEpoch: 2, targetEpoch: 5},
      entries: [
        {sourceEpoch: 5, targetEpoch: 6, signingRoot: R1},
        {sourceEpoch: 6, targetEpoch: 10, signingRoot: R1},
        {sourceEpoch: 10, targetEpoch: 11, signingRoot: ZERO_ROOT},
      ],
    };

    const cases: {
      name: string;
      record: AttestationRecord | null;
      source: number;
      target: number;
      root: Uint8Array;
      expected: RuleResult;
    }[] = [
      {name: "no record → allow, write", record: null, source: 0, target: 0, root: R1, expected: RuleResult.allowWrite},
      {
        name: "1: source > target → refuse (even with no record)",
        record: null,
        source: 3,
        target: 2,
        root: R1,
        expected: RuleResult.refuse,
      },
      {
        name: "2: identical → allow, no write",
        record,
        source: 6,
        target: 10,
        root: R1,
        expected: RuleResult.allowNoWrite,
      },
      {
        name: "3: same target, different root → double vote",
        record,
        source: 6,
        target: 10,
        root: R2,
        expected: RuleResult.refuse,
      },
      {
        name: "3: same target and root, different source → double vote",
        record,
        source: 7,
        target: 10,
        root: R1,
        expected: RuleResult.refuse,
      },
      {
        name: "3: zero-root entry never matches",
        record,
        source: 10,
        target: 11,
        root: ZERO_ROOT,
        expected: RuleResult.refuse,
      },
      {
        name: "4: target == lowerBound.target → refuse",
        record,
        source: 3,
        target: 5,
        root: R1,
        expected: RuleResult.refuse,
      },
      {
        name: "4: target < lowerBound.target → refuse",
        record,
        source: 2,
        target: 4,
        root: R1,
        expected: RuleResult.refuse,
      },
      {
        name: "4: source < lowerBound.source → refuse",
        record,
        source: 1,
        target: 12,
        root: R1,
        expected: RuleResult.refuse,
      },
      {
        name: "4 edge: source == lowerBound.source and target == lowerBound.target + 1 → not refused by 4",
        record: {lowerBound: {sourceEpoch: 2, targetEpoch: 5}, entries: []},
        source: 2,
        target: 6,
        root: R1,
        expected: RuleResult.allowWrite,
      },
      {name: "5: new surrounds previous (5,6)", record, source: 4, target: 7, root: R1, expected: RuleResult.refuse},
      {name: "5: new surrounds previous (6,10)", record, source: 5, target: 12, root: R1, expected: RuleResult.refuse},
      {name: "6: previous (6,10) surrounds new", record, source: 7, target: 9, root: R1, expected: RuleResult.refuse},
      {
        name: "7: equal source, inner target is not a surround",
        record,
        source: 6,
        target: 8,
        root: R1,
        expected: RuleResult.allowWrite,
      },
      {name: "7: next epoch → allow, write", record, source: 11, target: 12, root: R1, expected: RuleResult.allowWrite},
      {
        name: "7: source == target → allow, write",
        record,
        source: 12,
        target: 12,
        root: R1,
        expected: RuleResult.allowWrite,
      },
    ];

    it.each(cases)("$name", ({record, source, target, root, expected}) => {
      expect(checkAttestationRules(record, source, target, root).result).toBe(expected);
    });

    it("evaluates rules in order: double vote is reported before surround", () => {
      const d = checkAttestationRules(record, 4, 10, R2);
      expect(d).toEqual({result: RuleResult.refuse, reason: "double vote"});
    });

    it("surround reasons distinguish both directions", () => {
      expect(checkAttestationRules(record, 5, 12, R1)).toEqual({
        result: RuleResult.refuse,
        reason: "surrounds a previous attestation",
      });
      expect(checkAttestationRules(record, 7, 9, R1)).toEqual({
        result: RuleResult.refuse,
        reason: "surrounded by a previous attestation",
      });
    });
  });

  describe("attestedInEpoch", () => {
    const record: AttestationRecord = {
      lowerBound: {sourceEpoch: 1, targetEpoch: 5},
      entries: [
        {sourceEpoch: 5, targetEpoch: 7, signingRoot: R1},
        {sourceEpoch: 7, targetEpoch: 9, signingRoot: ZERO_ROOT},
      ],
    };

    it.each([
      {name: "no record → no", record: null, epoch: 3, expected: AttestedStatus.no},
      {name: "1: entry → yes", record, epoch: 7, expected: AttestedStatus.yes},
      {name: "1: zero-root entry → yes", record, epoch: 9, expected: AttestedStatus.yes},
      {name: "2: epoch == lowerBound.target → yes", record, epoch: 5, expected: AttestedStatus.yes},
      {name: "3: epoch < lowerBound.target → unknown", record, epoch: 4, expected: AttestedStatus.unknown},
      {name: "4: gap inside window → no", record, epoch: 6, expected: AttestedStatus.no},
      {name: "4: above window → no", record, epoch: 10, expected: AttestedStatus.no},
      {
        name: "4: no lower bound, below entries → no",
        record: {lowerBound: null, entries: record.entries},
        epoch: 1,
        expected: AttestedStatus.no,
      },
    ])("$name", ({record, epoch, expected}) => {
      expect(attestedInEpoch(record, epoch)).toBe(expected);
    });
  });
});
