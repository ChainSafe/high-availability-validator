import {describe, expect, it} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {
  HistoryEntry,
  encodeSegment,
  entryEpoch,
  groupByEpoch,
  parseSegmentEpoch,
  segmentName,
} from "../../../src/historyStore/segment.js";
import {PUBKEY_A, PUBKEY_B, fromUtf8, root} from "../../utils/roots.js";

describe("historyStore / segment", () => {
  it("names segments with a 10 digit epoch and a 4 digit seq", () => {
    expect(segmentName(3007, "0123456789abcdef", 0)).toBe("history/0000003007/0123456789abcdef-0000.json");
    expect(segmentName(12, "0123456789abcdef", 42)).toBe("history/0000000012/0123456789abcdef-0042.json");
  });

  it("names sort by epoch, then seq", () => {
    const names = [
      segmentName(10, "ffffffffffffffff", 0),
      segmentName(9, "0000000000000000", 5),
      segmentName(10, "ffffffffffffffff", 11),
      segmentName(10, "ffffffffffffffff", 2),
    ];
    expect([...names].sort()).toEqual([names[1], names[0], names[3], names[2]]);
  });

  it("parses the epoch back, null for other names", () => {
    expect(parseSegmentEpoch(segmentName(3007, "0123456789abcdef", 1))).toBe(3007);
    expect(parseSegmentEpoch("history/abc")).toBeNull();
    expect(parseSegmentEpoch("block/0x00")).toBeNull();
  });

  it("encodes a valid EIP-3076 v5 interchange, grouped by pubkey", () => {
    const entries: HistoryEntry[] = [
      {type: "block", pubkey: PUBKEY_A, slot: 81952, signingRoot: root(1)},
      {type: "attestation", pubkey: PUBKEY_B, sourceEpoch: 2290, targetEpoch: 3007, signingRoot: root(2)},
      {type: "attestation", pubkey: PUBKEY_A, sourceEpoch: 1, targetEpoch: 2, signingRoot: root(3)},
    ];
    const json = JSON.parse(fromUtf8(encodeSegment(root(9), entries)));
    expect(json).toEqual({
      metadata: {interchange_format_version: "5", genesis_validators_root: "0x" + "09".repeat(32)},
      data: [
        {
          pubkey: PUBKEY_A,
          signed_blocks: [{slot: "81952", signing_root: "0x" + "01".repeat(32)}],
          signed_attestations: [{source_epoch: "1", target_epoch: "2", signing_root: "0x" + "03".repeat(32)}],
        },
        {
          pubkey: PUBKEY_B,
          signed_blocks: [],
          signed_attestations: [{source_epoch: "2290", target_epoch: "3007", signing_root: "0x" + "02".repeat(32)}],
        },
      ],
    });
  });
  it("entry epoch: epoch of a block's slot, target epoch of an attestation", () => {
    expect(entryEpoch({type: "block", pubkey: PUBKEY_A, slot: SLOTS_PER_EPOCH * 5 - 1, signingRoot: root(1)})).toBe(4);
    expect(entryEpoch({type: "block", pubkey: PUBKEY_A, slot: SLOTS_PER_EPOCH * 5, signingRoot: root(1)})).toBe(5);
    expect(
      entryEpoch({type: "attestation", pubkey: PUBKEY_A, sourceEpoch: 6, targetEpoch: 7, signingRoot: root(1)})
    ).toBe(7);
  });

  it("groups entries by epoch in ascending order, whatever the input order", () => {
    const block = (slot: number): HistoryEntry => ({type: "block", pubkey: PUBKEY_A, slot, signingRoot: root(1)});
    const att: HistoryEntry = {
      type: "attestation",
      pubkey: PUBKEY_B,
      sourceEpoch: 1,
      targetEpoch: 2,
      signingRoot: root(2),
    };
    const groups = groupByEpoch([block(SLOTS_PER_EPOCH * 9), att, block(SLOTS_PER_EPOCH * 2 + 3), block(0)]);
    expect(groups.map(([epoch, entries]) => [epoch, entries.length])).toEqual([
      [0, 1],
      [2, 2],
      [9, 1],
    ]);
  });

  it("sorts by pubkey, then slot / target epoch, whatever the input order", () => {
    const entries: HistoryEntry[] = [
      {type: "attestation", pubkey: PUBKEY_B, sourceEpoch: 4, targetEpoch: 5, signingRoot: root(2)},
      {type: "block", pubkey: PUBKEY_A, slot: 9, signingRoot: root(1)},
      {type: "attestation", pubkey: PUBKEY_B, sourceEpoch: 2, targetEpoch: 3, signingRoot: root(2)},
      {type: "block", pubkey: PUBKEY_A, slot: 4, signingRoot: root(1)},
    ];
    const json = JSON.parse(fromUtf8(encodeSegment(root(9), entries)));
    expect(json.data.map((d: {pubkey: string}) => d.pubkey)).toEqual([PUBKEY_A, PUBKEY_B]);
    expect(json.data[0].signed_blocks.map((b: {slot: string}) => b.slot)).toEqual(["4", "9"]);
    expect(json.data[1].signed_attestations.map((a: {target_epoch: string}) => a.target_epoch)).toEqual(["3", "5"]);
  });
});
