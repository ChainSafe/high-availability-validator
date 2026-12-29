import {describe, expect, it} from "vitest";
import {Signer} from "@lodestar/signer";
import {ssz, sszTypesFor} from "@lodestar/types";
import {Role} from "../../../src/api/auth.js";
import {ApiError} from "../../../src/api/errors.js";
import {SignableMessageType, parseSignMessage} from "../../../src/api/signMessage.js";
import {config, forkInfoJson} from "../../utils/node.js";

// Bodies are built the way lodestar's `externalSignerClient.ts` serializes them.
// Every fork is active from genesis in the test config, so slot 0 is in heze.
const FORK = config.getForkName(0);
const VERSION = FORK.toUpperCase();
const forkInfo = forkInfoJson(0);

const bodies: Record<SignableMessageType, {method: keyof Signer; body: Record<string, unknown>}> = {
  AGGREGATION_SLOT: {method: "signAggregationSlot", body: {fork_info: forkInfo, aggregation_slot: {slot: "0"}}},
  AGGREGATE_AND_PROOF: {
    method: "signAggregateAndProof",
    body: {
      fork_info: forkInfo,
      aggregate_and_proof: ssz.phase0.AggregateAndProof.toJson(ssz.phase0.AggregateAndProof.defaultValue()),
    },
  },
  AGGREGATE_AND_PROOF_V2: {
    method: "signAggregateAndProof",
    body: {
      fork_info: forkInfo,
      aggregate_and_proof: {
        version: VERSION,
        data: sszTypesFor(FORK).AggregateAndProof.toJson(sszTypesFor(FORK).AggregateAndProof.defaultValue()),
      },
    },
  },
  ATTESTATION: {
    method: "signAttestation",
    body: {
      fork_info: forkInfo,
      attestation: ssz.phase0.AttestationData.toJson(ssz.phase0.AttestationData.defaultValue()),
    },
  },
  BLOCK_V2: {
    method: "signBlock",
    body: {
      fork_info: forkInfo,
      beacon_block: {
        version: VERSION,
        block_header: ssz.phase0.BeaconBlockHeader.toJson(ssz.phase0.BeaconBlockHeader.defaultValue()),
      },
    },
  },
  DEPOSIT: {
    method: "signDeposit",
    body: {
      deposit: {
        pubkey: `0x${"00".repeat(48)}`,
        withdrawal_credentials: `0x${"00".repeat(32)}`,
        amount: "32000000000",
        genesis_fork_version: "0x00000000",
      },
    },
  },
  RANDAO_REVEAL: {method: "signRandaoReveal", body: {fork_info: forkInfo, randao_reveal: {epoch: "0"}}},
  RANDAO_VRF: {method: "signRandaoVrf", body: {fork_info: forkInfo, randao_vrf: {slot: "0"}}},
  VOLUNTARY_EXIT: {
    method: "signVoluntaryExit",
    body: {fork_info: forkInfo, voluntary_exit: {epoch: "0", validator_index: "0"}},
  },
  SYNC_COMMITTEE_MESSAGE: {
    method: "signSyncCommitteeMessage",
    body: {fork_info: forkInfo, sync_committee_message: {beacon_block_root: `0x${"00".repeat(32)}`, slot: "0"}},
  },
  SYNC_COMMITTEE_SELECTION_PROOF: {
    method: "signSyncCommitteeSelectionProof",
    body: {fork_info: forkInfo, sync_aggregator_selection_data: {slot: "0", subcommittee_index: "0"}},
  },
  SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF: {
    method: "signContributionAndProof",
    body: {
      fork_info: forkInfo,
      contribution_and_proof: ssz.altair.ContributionAndProof.toJson(ssz.altair.ContributionAndProof.defaultValue()),
    },
  },
  VALIDATOR_REGISTRATION: {
    method: "signValidatorRegistration",
    body: {
      validator_registration: ssz.bellatrix.ValidatorRegistrationV1.toJson(
        ssz.bellatrix.ValidatorRegistrationV1.defaultValue()
      ),
    },
  },
  EXECUTION_PAYLOAD_ENVELOPE: {
    method: "signExecutionPayloadEnvelope",
    body: {
      fork_info: forkInfo,
      execution_payload_envelope: {
        version: VERSION,
        data: ssz.gloas.ExecutionPayloadEnvelope.toJson(ssz.gloas.ExecutionPayloadEnvelope.defaultValue()),
      },
    },
  },
  PAYLOAD_ATTESTATION_MESSAGE: {
    method: "signPayloadAttestation",
    body: {
      fork_info: forkInfo,
      payload_attestation_message: {
        version: VERSION,
        data: ssz.gloas.PayloadAttestationData.toJson(ssz.gloas.PayloadAttestationData.defaultValue()),
      },
    },
  },
  PROPOSER_PREFERENCES: {
    method: "signProposerPreferences",
    body: {
      fork_info: forkInfo,
      proposer_preferences: {
        version: VERSION,
        data: ssz.gloas.ProposerPreferences.toJson(ssz.gloas.ProposerPreferences.defaultValue()),
      },
    },
  },
  BUILDER_REQUEST_AUTH: {
    method: "signBuilderRequestAuth",
    body: {
      builder_request_auth: {
        version: VERSION,
        data: ssz.gloas.BuilderRequestAuth.toJson(ssz.gloas.BuilderRequestAuth.defaultValue()),
      },
    },
  },
  INCLUSION_LIST: {
    method: "signInclusionList",
    body: {fork_info: forkInfo, inclusion_list: ssz.heze.InclusionList.toJson(ssz.heze.InclusionList.defaultValue())},
  },
};

/** Records which `Signer` method a message reaches */
function recordingSigner(): {signer: Signer; calls: string[]} {
  const calls: string[] = [];
  const signer = new Proxy({} as Signer, {
    get: (_target, method: string) => async () => {
      calls.push(method);
      return new Uint8Array(96);
    },
  });
  return {signer, calls};
}

describe("parseSignMessage", () => {
  it.each(Object.entries(bodies))("routes %s to its Signer method", async (type, {method, body}) => {
    const message = parseSignMessage(config, {type, ...body});
    expect(message.type).toBe(type);
    expect(message.role).toBe(type === "VOLUNTARY_EXIT" ? Role.admin : Role.signing);
    const {signer, calls} = recordingSigner();
    await message.sign(signer, "0x00");
    expect(calls).toEqual([method]);
  });

  it("covers every type lodestar can send", () => {
    expect(Object.keys(bodies).sort()).toEqual(Object.keys(SignableMessageType).sort());
  });

  it("requires fork_info exactly where lodestar sends it", () => {
    for (const [type, {body}] of Object.entries(bodies)) {
      if (body.fork_info === undefined) continue;
      const {fork_info: _, ...rest} = body;
      expect(() => parseSignMessage(config, {type, ...rest}), type).toThrow("requires fork_info");
    }
  });

  it("converts a pre-Bellatrix full block into its header", async () => {
    const block = ssz.phase0.BeaconBlock.defaultValue();
    const body = {
      type: "BLOCK_V2",
      fork_info: forkInfo,
      beacon_block: {version: "PHASE0", block: ssz.phase0.BeaconBlock.toJson(block)},
    };
    // The test network is past phase0 at slot 0, so the version check refuses it after the conversion
    expect(() => parseSignMessage(config, body)).toThrow("does not match fork");
    const postMerge = {...body, beacon_block: {version: VERSION, block: {}}};
    expect(() => parseSignMessage(config, postMerge)).toThrow("must carry block_header");
  });

  it.each([
    ["negative decimal", "-1"],
    ["decimal with a suffix", "12abc"],
    ["fraction", "1.5"],
    ["exponent", "1e3"],
    ["leading zero", "007"],
    ["padded decimal", " 7"],
    ["empty string", ""],
    ["odd-length hex", "0x123"],
    ["negative number", -1],
    ["fractional number", 1.5],
    ["number beyond 2^53", 2 ** 60],
    ["null", null],
  ])("refuses a %s as a scalar", (_name, epoch) => {
    const body = {type: "RANDAO_REVEAL", fork_info: forkInfo, randao_reveal: {epoch}};
    expect(() => parseSignMessage(config, body)).toThrow(/randao_reveal\.epoch (must be|has an unsupported)/);
  });

  it("applies the scalar rule at any depth and to fork_info", () => {
    const attestation = bodies.ATTESTATION.body.attestation as {source: object};
    const nested = {...bodies.ATTESTATION.body, attestation: {...attestation, source: {epoch: "-1", root: "0x00"}}};
    expect(() => parseSignMessage(config, {type: "ATTESTATION", ...nested})).toThrow("attestation.source.epoch");
    const badFork = {
      ...bodies.RANDAO_REVEAL.body,
      fork_info: {...forkInfo, fork: {...(forkInfo.fork as object), epoch: "x"}},
    };
    expect(() => parseSignMessage(config, {type: "RANDAO_REVEAL", ...badFork})).toThrow("fork_info.fork.epoch");
    let deep: unknown = "0";
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(() =>
      parseSignMessage(config, {type: "RANDAO_REVEAL", fork_info: forkInfo, randao_reveal: {epoch: deep}})
    ).toThrow("nested too deeply");
  });

  // Found by fuzzing a live signer: `parseInt("0x88..", 10)` is 0, so a hex string in a number
  // field decoded to slot 0 and a block header for slot 0 was signed.
  it.each([
    ["hex string in a number field", {slot: `0x${"88".repeat(31)}`}, "field slot"],
    ["short hex string in a number field", {proposer_index: "0x01"}, "field proposer_index"],
    ["unknown field", {extra: "1"}, "field extra"],
  ])("refuses a block header with a %s", (_name, override, field) => {
    const beaconBlock = bodies.BLOCK_V2.body.beacon_block as {version: string; block_header: object};
    const body = {
      ...bodies.BLOCK_V2.body,
      type: "BLOCK_V2",
      beacon_block: {...beaconBlock, block_header: {...beaconBlock.block_header, ...override}},
    };
    expect(() => parseSignMessage(config, body)).toThrow(`${field} is not in canonical form`);
  });

  it("refuses hex in fork_info numbers and unknown fork_info fields", () => {
    const fork = forkInfo.fork as object;
    const hexEpoch = {...bodies.RANDAO_REVEAL.body, fork_info: {...forkInfo, fork: {...fork, epoch: "0x00"}}};
    expect(() => parseSignMessage(config, {type: "RANDAO_REVEAL", ...hexEpoch})).toThrow("not in canonical form");
    const extra = {...bodies.RANDAO_REVEAL.body, fork_info: {...forkInfo, fork: {...fork, extra: "0"}}};
    expect(() => parseSignMessage(config, {type: "RANDAO_REVEAL", ...extra})).toThrow("not in canonical form");
  });

  it("refuses a number in a bytes field and a decimal that only parses as a prefix", () => {
    const root = {
      type: "SYNC_COMMITTEE_MESSAGE",
      fork_info: forkInfo,
      sync_committee_message: {beacon_block_root: 7, slot: "0"},
    };
    expect(() => parseSignMessage(config, root)).toThrow(ApiError);
    const epoch = {type: "RANDAO_REVEAL", fork_info: forkInfo, randao_reveal: {epoch: "0x"}};
    expect(() => parseSignMessage(config, epoch)).toThrow(ApiError);
  });

  it.each([
    ["aggregation_slot", "AGGREGATION_SLOT"],
    ["randao_reveal", "RANDAO_REVEAL"],
    ["sync_committee_message", "SYNC_COMMITTEE_MESSAGE"],
    ["deposit", "DEPOSIT"],
    ["beacon_block", "BLOCK_V2"],
    ["aggregate_and_proof", "AGGREGATE_AND_PROOF_V2"],
    ["builder_request_auth", "BUILDER_REQUEST_AUTH"],
  ] as const)("refuses an unread field next to the ones it reads in %s", (wrapper, type) => {
    const base = bodies[type].body;
    const body = {type, ...base, [wrapper]: {...(base[wrapper] as object), extra: "1"}};
    expect(() => parseSignMessage(config, body)).toThrow(`${wrapper} has an unknown field: extra`);
  });

  it("refuses unknown fork_info fields and a block given in both forms", () => {
    const extra = {...bodies.RANDAO_REVEAL.body, fork_info: {...forkInfo, extra: "1"}};
    expect(() => parseSignMessage(config, {type: "RANDAO_REVEAL", ...extra})).toThrow("fork_info has an unknown field");
    const beaconBlock = bodies.BLOCK_V2.body.beacon_block as object;
    const both = {...bodies.BLOCK_V2.body, type: "BLOCK_V2", beacon_block: {...beaconBlock, block: {}}};
    expect(() => parseSignMessage(config, both)).toThrow("not both");
  });

  it("never echoes more than a few characters of a client's value", () => {
    try {
      parseSignMessage(config, {type: "x".repeat(100_000)});
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message.length).toBeLessThan(200);
    }
  });

  it("accepts unsigned JSON numbers and uppercase hex", () => {
    const root = `0x${"AB".repeat(32)}`;
    const body = {
      type: "SYNC_COMMITTEE_MESSAGE",
      fork_info: forkInfo,
      sync_committee_message: {beacon_block_root: root, slot: 7},
    };
    expect(() => parseSignMessage(config, body)).not.toThrow();
  });

  it.each([
    ["not an object", [], "must be a JSON object"],
    ["unknown type", {type: "BLOCK"}, "Unknown sign message type"],
    ["inherited property as type", {type: "toString"}, "Unknown sign message type"],
    ["missing payload field", {type: "ATTESTATION", fork_info: forkInfo}, "requires attestation"],
    [
      "malformed payload",
      {
        type: "SYNC_COMMITTEE_MESSAGE",
        fork_info: forkInfo,
        sync_committee_message: {beacon_block_root: "0x12", slot: "0"},
      },
      "Invalid SYNC_COMMITTEE_MESSAGE",
    ],
    ["short signing root", {...bodies.RANDAO_REVEAL.body, type: "RANDAO_REVEAL", signingRoot: "0x00"}, "signingRoot"],
    [
      "unknown fork version",
      {type: "BLOCK_V2", fork_info: forkInfo, beacon_block: {version: "FUTURE", block_header: {}}},
      "Unknown fork",
    ],
    [
      "version of another fork",
      {
        ...bodies.BLOCK_V2.body,
        type: "BLOCK_V2",
        beacon_block: {...(bodies.BLOCK_V2.body.beacon_block as object), version: "DENEB"},
      },
      "does not match fork",
    ],
  ])("refuses %s with 400", (_name, body, message) => {
    try {
      parseSignMessage(config, body);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(400);
      expect((e as ApiError).message).toContain(message);
    }
  });
});
