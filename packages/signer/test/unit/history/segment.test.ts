import {describe, expect, it} from "vitest";
import {HistoryEntry, encodeSegment, parseSegmentEpoch, segmentName} from "../../../src/history/segment.js";
import {PUBKEY_A, PUBKEY_B, fromUtf8, root} from "../../utils/roots.js";

describe("history / segment", () => {
  it("names segments with 10 digit epoch and seq", () => {
    expect(segmentName(3007, "0123456789abcdef", 0)).toBe("history/0000003007/0123456789abcdef-0000000000.json");
    expect(segmentName(12, "0123456789abcdef", 42)).toBe("history/0000000012/0123456789abcdef-0000000042.json");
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
});
