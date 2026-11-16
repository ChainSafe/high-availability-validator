import {describe, expect, it} from "vitest";
import {ATTESTATION_WINDOW, BLOCK_WINDOW} from "../../../src/constants.js";
import {
  AttestationRecord,
  BlockRecord,
  attestationKey,
  attestationRecordHigh,
  blockKey,
  blockRecordHigh,
  decodeAttestationRecord,
  decodeBlockRecord,
  decodeMetaRecord,
  encodeAttestationRecord,
  encodeBlockRecord,
  encodeMetaRecord,
  updateAttestationRecord,
  updateBlockRecord,
} from "../../../src/slashingProtection/records.js";
import {RuleResult, checkAttestationRules} from "../../../src/slashingProtection/rules.js";
import {RecordDecodeError} from "../../../src/util/errors.js";
import {PUBKEY_A, fromUtf8, root, utf8} from "../../utils/roots.js";

const ROOT_1_HEX = "0x" + "01".repeat(32);
const R1 = root(1);
const R2 = root(2);

describe("slashingProtection / records", () => {
  it("keys", () => {
    expect(blockKey(PUBKEY_A)).toBe(`block/${PUBKEY_A}`);
    expect(attestationKey(PUBKEY_A)).toBe(`attestation/${PUBKEY_A}`);
  });

  describe("meta", () => {
    it("round trips with the documented JSON encoding", () => {
      const bytes = encodeMetaRecord({version: 1, genesisValidatorsRoot: root(1)});
      expect(JSON.parse(fromUtf8(bytes))).toEqual({version: 1, genesisValidatorsRoot: ROOT_1_HEX});
      expect(decodeMetaRecord(bytes)).toEqual({version: 1, genesisValidatorsRoot: root(1)});
    });

    it.each([
      ["wrong version", `{"version":2,"genesisValidatorsRoot":"${ROOT_1_HEX}"}`],
      ["version as string", `{"version":"1","genesisValidatorsRoot":"${ROOT_1_HEX}"}`],
      ["short root", `{"version":1,"genesisValidatorsRoot":"0x0101"}`],
      ["missing field", `{"version":1}`],
      ["extra field", `{"version":1,"genesisValidatorsRoot":"${ROOT_1_HEX}","x":1}`],
      ["not json", "nope"],
      ["array", "[]"],
    ])("rejects %s", (_name, json) => {
      expect(() => decodeMetaRecord(utf8(json))).toThrow(RecordDecodeError);
    });

    it("rejects invalid utf-8", () => {
      expect(() => decodeMetaRecord(new Uint8Array([0xff, 0xfe]))).toThrow(RecordDecodeError);
    });
  });

  describe("block", () => {
    it("round trips with decimal strings and 0x roots", () => {
      const record: BlockRecord = {
        lowerBound: 5,
        entries: [
          {slot: 6, signingRoot: root(1)},
          {slot: 9, signingRoot: root(0)},
        ],
      };
      const bytes = encodeBlockRecord(record);
      expect(JSON.parse(fromUtf8(bytes))).toEqual({
        lowerBound: "5",
        entries: [
          {slot: "6", signingRoot: ROOT_1_HEX},
          {slot: "9", signingRoot: "0x" + "00".repeat(32)},
        ],
      });
      expect(decodeBlockRecord(bytes)).toEqual(record);
    });

    it("round trips a null lowerBound and no entries", () => {
      const record: BlockRecord = {lowerBound: null, entries: []};
      expect(decodeBlockRecord(encodeBlockRecord(record))).toEqual(record);
    });

    it("accepts exactly BLOCK_WINDOW entries", () => {
      const record: BlockRecord = {
        lowerBound: null,
        entries: Array.from({length: BLOCK_WINDOW}, (_, i) => ({slot: i, signingRoot: root(1)})),
      };
      expect(decodeBlockRecord(encodeBlockRecord(record))).toEqual(record);
    });

    const entry = (slot: string): string => `{"slot":"${slot}","signingRoot":"${ROOT_1_HEX}"}`;
    it.each([
      ["descending entries", `{"lowerBound":null,"entries":[${entry("2")},${entry("1")}]}`],
      ["duplicate slot", `{"lowerBound":null,"entries":[${entry("2")},${entry("2")}]}`],
      [
        "window exceeded",
        `{"lowerBound":null,"entries":[${Array.from({length: BLOCK_WINDOW + 1}, (_, i) => entry(String(i))).join(",")}]}`,
      ],
      ["numeric slot", `{"lowerBound":null,"entries":[{"slot":1,"signingRoot":"${ROOT_1_HEX}"}]}`],
      ["negative slot", `{"lowerBound":null,"entries":[${entry("-1")}]}`],
      ["leading zero", `{"lowerBound":"01","entries":[]}`],
      ["unsafe integer", `{"lowerBound":"9007199254740993","entries":[]}`],
      ["bad root", `{"lowerBound":null,"entries":[{"slot":"1","signingRoot":"0xzz"}]}`],
      ["missing entries", `{"lowerBound":null}`],
      ["entries not array", `{"lowerBound":null,"entries":{}}`],
      ["extra entry field", `{"lowerBound":null,"entries":[{"slot":"1","signingRoot":"${ROOT_1_HEX}","x":1}]}`],
    ])("rejects %s", (_name, json) => {
      expect(() => decodeBlockRecord(utf8(json))).toThrow(RecordDecodeError);
    });
  });

  describe("attestation", () => {
    it("round trips", () => {
      const record: AttestationRecord = {
        lowerBound: {sourceEpoch: 2, targetEpoch: 3},
        entries: [
          {sourceEpoch: 3, targetEpoch: 4, signingRoot: root(1)},
          {sourceEpoch: 4, targetEpoch: 5, signingRoot: root(2)},
        ],
      };
      const bytes = encodeAttestationRecord(record);
      expect(JSON.parse(fromUtf8(bytes))).toEqual({
        lowerBound: {sourceEpoch: "2", targetEpoch: "3"},
        entries: [
          {sourceEpoch: "3", targetEpoch: "4", signingRoot: ROOT_1_HEX},
          {sourceEpoch: "4", targetEpoch: "5", signingRoot: "0x" + "02".repeat(32)},
        ],
      });
      expect(decodeAttestationRecord(bytes)).toEqual(record);
    });

    const entry = (s: string, t: string): string =>
      `{"sourceEpoch":"${s}","targetEpoch":"${t}","signingRoot":"${ROOT_1_HEX}"}`;
    it.each([
      ["descending targets", `{"lowerBound":null,"entries":[${entry("1", "3")},${entry("1", "2")}]}`],
      ["duplicate target", `{"lowerBound":null,"entries":[${entry("1", "2")},${entry("0", "2")}]}`],
      [
        "window exceeded",
        `{"lowerBound":null,"entries":[${Array.from({length: ATTESTATION_WINDOW + 1}, (_, i) => entry("0", String(i))).join(",")}]}`,
      ],
      ["lowerBound missing target", `{"lowerBound":{"sourceEpoch":"1"},"entries":[]}`],
      ["lowerBound not object", `{"lowerBound":"1","entries":[]}`],
    ])("rejects %s", (_name, json) => {
      expect(() => decodeAttestationRecord(utf8(json))).toThrow(RecordDecodeError);
    });
  });

  describe("high", () => {
    it("block", () => {
      expect(blockRecordHigh(null)).toBeNull();
      expect(blockRecordHigh({lowerBound: null, entries: []})).toBeNull();
      expect(blockRecordHigh({lowerBound: 7, entries: []})).toBe(7);
      expect(blockRecordHigh({lowerBound: 7, entries: [{slot: 9, signingRoot: root(1)}]})).toBe(9);
      expect(blockRecordHigh({lowerBound: null, entries: [{slot: 3, signingRoot: root(1)}]})).toBe(3);
    });

    it("attestation", () => {
      expect(attestationRecordHigh(null)).toBeNull();
      expect(attestationRecordHigh({lowerBound: null, entries: []})).toBeNull();
      expect(attestationRecordHigh({lowerBound: {sourceEpoch: 1, targetEpoch: 8}, entries: []})).toBe(8);
      expect(
        attestationRecordHigh({
          lowerBound: {sourceEpoch: 1, targetEpoch: 2},
          entries: [{sourceEpoch: 4, targetEpoch: 10, signingRoot: root(1)}],
        })
      ).toBe(10);
    });
  });

  describe("block write + prune", () => {
    it("inserts in slot order without mutating the input", () => {
      const record: BlockRecord = {lowerBound: null, entries: [{slot: 5, signingRoot: R1}]};
      const next = updateBlockRecord(record, {slot: 3, signingRoot: R2});
      expect(next.entries.map((e) => e.slot)).toEqual([3, 5]);
      expect(record.entries).toHaveLength(1);
    });

    it("creates a record from null", () => {
      expect(updateBlockRecord(null, {slot: 1, signingRoot: R1})).toEqual({
        lowerBound: null,
        entries: [{slot: 1, signingRoot: R1}],
      });
    });

    it("keeps exactly BLOCK_WINDOW entries without raising the bound", () => {
      let record: BlockRecord | null = null;
      for (let s = 0; s < BLOCK_WINDOW; s++) record = updateBlockRecord(record, {slot: s, signingRoot: R1});
      expect(record?.entries).toHaveLength(BLOCK_WINDOW);
      expect(record?.lowerBound).toBeNull();
    });

    it("prunes the lowest entry above the window and raises the bound to its slot", () => {
      let record: BlockRecord | null = null;
      for (let s = 10; s < 10 + BLOCK_WINDOW + 2; s++) record = updateBlockRecord(record, {slot: s, signingRoot: R1});
      expect(record?.entries).toHaveLength(BLOCK_WINDOW);
      expect(record?.entries[0].slot).toBe(12);
      expect(record?.lowerBound).toBe(11);
    });

    it("lowerBound never decreases", () => {
      const full: BlockRecord = {
        lowerBound: 100,
        entries: Array.from({length: BLOCK_WINDOW}, (_, i) => ({slot: 101 + i, signingRoot: R1})),
      };
      // An entry lower than the bound can only be inserted by a caller that skipped the rules;
      // pruning must still not decrease the bound.
      const next = updateBlockRecord(full, {slot: 50, signingRoot: R1});
      expect(next.lowerBound).toBe(100);
      expect(next.entries[0].slot).toBe(101);
    });
  });

  describe("attestation write + prune", () => {
    it("inserts in target order", () => {
      const record: AttestationRecord = {
        lowerBound: null,
        entries: [{sourceEpoch: 1, targetEpoch: 5, signingRoot: R1}],
      };
      const next = updateAttestationRecord(record, {sourceEpoch: 1, targetEpoch: 3, signingRoot: R1});
      expect(next.entries.map((e) => e.targetEpoch)).toEqual([3, 5]);
      expect(record.entries).toHaveLength(1);
    });

    it("prunes the lowest entry and raises both bounds", () => {
      let record: AttestationRecord | null = null;
      for (let t = 1; t <= ATTESTATION_WINDOW + 1; t++) {
        record = updateAttestationRecord(record, {sourceEpoch: t - 1, targetEpoch: t, signingRoot: R1});
      }
      expect(record?.entries).toHaveLength(ATTESTATION_WINDOW);
      expect(record?.entries[0].targetEpoch).toBe(2);
      expect(record?.lowerBound).toEqual({sourceEpoch: 0, targetEpoch: 1});
    });

    it("raises each bound component with max", () => {
      const full: AttestationRecord = {
        lowerBound: {sourceEpoch: 9, targetEpoch: 1},
        entries: Array.from({length: ATTESTATION_WINDOW}, (_, i) => ({
          sourceEpoch: 9,
          targetEpoch: 2 + i,
          signingRoot: R1,
        })),
      };
      const next = updateAttestationRecord(full, {
        sourceEpoch: 9,
        targetEpoch: 2 + ATTESTATION_WINDOW,
        signingRoot: R1,
      });
      // pruned (9, 2): source stays 9, target rises to 2
      expect(next.lowerBound).toEqual({sourceEpoch: 9, targetEpoch: 2});
    });

    it("pruned history still refuses a double vote and surrounds below the window", () => {
      let record: AttestationRecord | null = null;
      for (let t = 1; t <= ATTESTATION_WINDOW + 5; t++) {
        record = updateAttestationRecord(record, {sourceEpoch: t - 1, targetEpoch: t, signingRoot: R1});
      }
      // targets 1..5 pruned; bound = (4, 5)
      expect(record?.lowerBound).toEqual({sourceEpoch: 4, targetEpoch: 5});
      expect(checkAttestationRules(record, 2, 3, R2).result).toBe(RuleResult.refuse); // double vote with pruned
      expect(checkAttestationRules(record, 0, 100, R2).result).toBe(RuleResult.refuse); // surrounds pruned
      expect(checkAttestationRules(record, 4, 5, R1).result).toBe(RuleResult.refuse); // identical re-sign below window
    });
  });
});
