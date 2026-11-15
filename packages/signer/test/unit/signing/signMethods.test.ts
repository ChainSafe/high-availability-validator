import {beforeEach, describe, expect, it} from "vitest";
import {
  DOMAIN_AGGREGATE_AND_PROOF,
  DOMAIN_APPLICATION_BUILDER,
  DOMAIN_BEACON_ATTESTER,
  DOMAIN_BEACON_BUILDER,
  DOMAIN_BEACON_PROPOSER,
  DOMAIN_BUILDER_REQUEST_AUTH,
  DOMAIN_CONTRIBUTION_AND_PROOF,
  DOMAIN_DEPOSIT,
  DOMAIN_INCLUSION_LIST_COMMITTEE,
  DOMAIN_PROPOSER_PREFERENCES,
  DOMAIN_PTC_ATTESTER,
  DOMAIN_RANDAO,
  DOMAIN_SELECTION_PROOF,
  DOMAIN_SYNC_COMMITTEE,
  DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF,
  DOMAIN_VOLUNTARY_EXIT,
  ForkName,
  SLOTS_PER_EPOCH,
} from "@lodestar/params";
import {DomainType, Root, Slot, altair, bellatrix, gloas, heze, phase0, ssz} from "@lodestar/types";
import {SignerCore} from "../../../src/signerCore.js";
import {ForkInfo, KeyScheme, Signature} from "../../../src/types.js";
import {SignerErrorCode} from "../../../src/util/errors.js";
import {
  beaconConfig,
  forkInfoAt,
  forkInfoWithVersion,
  refComputeDomain,
  refSigningRoot,
  verifySignature,
} from "../../utils/lodestar.js";
import {ZERO_ROOT, root} from "../../utils/roots.js";
import {ALL_FORKS_CONFIG, GVR, createTestSigner, secretKeyBytes} from "../../utils/signer.js";

const CURRENT_SLOT = 1000;
const config = beaconConfig(ALL_FORKS_CONFIG);
const EPOCH = Math.floor(CURRENT_SLOT / SLOTS_PER_EPOCH); // 31

// ---- messages ----

const header: phase0.BeaconBlockHeader = {
  slot: CURRENT_SLOT,
  proposerIndex: 7,
  parentRoot: root(1),
  stateRoot: root(2),
  bodyRoot: root(3),
};
const attData: phase0.AttestationData = {
  slot: CURRENT_SLOT,
  index: 0,
  beaconBlockRoot: root(4),
  source: {epoch: EPOCH - 1, root: root(5)},
  target: {epoch: EPOCH, root: root(6)},
};
const envelope: gloas.ExecutionPayloadEnvelope = ssz.gloas.ExecutionPayloadEnvelope.defaultValue();
envelope.payload.slotNumber = CURRENT_SLOT;
envelope.beaconBlockRoot = root(7);
const payloadAttData: gloas.PayloadAttestationData = {
  ...ssz.gloas.PayloadAttestationData.defaultValue(),
  slot: CURRENT_SLOT,
  beaconBlockRoot: root(8),
};
const preferences: gloas.ProposerPreferences = {
  ...ssz.gloas.ProposerPreferences.defaultValue(),
  proposalSlot: CURRENT_SLOT + 1,
  validatorIndex: 3,
};
const aggregateAndProof = ssz.electra.AggregateAndProof.defaultValue();
aggregateAndProof.aggregate.data.slot = CURRENT_SLOT;
aggregateAndProof.aggregatorIndex = 9;
const syncSelection: altair.SyncAggregatorSelectionData = {slot: CURRENT_SLOT, subcommitteeIndex: 2};
const contribution: altair.ContributionAndProof = ssz.altair.ContributionAndProof.defaultValue();
contribution.contribution.slot = CURRENT_SLOT;
contribution.aggregatorIndex = 11;
const inclusionList: heze.InclusionList = {
  ...ssz.heze.InclusionList.defaultValue(),
  slot: CURRENT_SLOT,
  validatorIndex: 4,
};
const voluntaryExit: phase0.VoluntaryExit = {epoch: EPOCH, validatorIndex: 5};
const registration: bellatrix.ValidatorRegistrationV1 = {
  feeRecipient: new Uint8Array(20).fill(0xaa),
  gasLimit: 30_000_000,
  timestamp: 1_700_000_000,
  pubkey: new Uint8Array(48).fill(1),
};
const builderAuth: gloas.BuilderRequestAuth = {data: Uint8Array.from([1, 2, 3]), slot: CURRENT_SLOT};
const depositMessage: phase0.DepositMessage = {
  pubkey: new Uint8Array(48).fill(2),
  withdrawalCredentials: root(9),
  amount: 32_000_000_000,
};
const DEPOSIT_FORK_VERSION = Uint8Array.from([0x10, 0x00, 0x00, 0x38]);

// ---- method table ----

interface SlotCase {
  name: string;
  kind: "slot";
  signingSlot: Slot;
  domainType: DomainType;
  /** Domain the signer must use (independent computation) */
  domain: () => Uint8Array;
  /** fork_info as Lodestar's client sends it */
  forkInfo: () => ForkInfo;
  expectedRoot: (domain: Uint8Array) => Root;
  call: (s: SignerCore, pubkey: string, forkInfo: ForkInfo, signingRoot?: Root) => Promise<Signature>;
}

interface FixedCase {
  name: string;
  kind: "fixed";
  domain: () => Uint8Array;
  expectedRoot: (domain: Uint8Array) => Root;
  call: (s: SignerCore, pubkey: string, signingRoot?: Root) => Promise<Signature>;
}

function slotCase(
  c: Omit<SlotCase, "kind" | "domain" | "forkInfo"> & Partial<Pick<SlotCase, "domain" | "forkInfo">>
): SlotCase {
  return {
    kind: "slot",
    domain: () => config.getDomain(c.signingSlot, c.domainType),
    forkInfo: () => forkInfoAt(config, c.signingSlot),
    ...c,
  };
}

const capellaVersion = config.forks[ForkName.capella].version;

const SLOT_CASES: SlotCase[] = [
  slotCase({
    name: "signBlock",
    signingSlot: header.slot,
    domainType: DOMAIN_BEACON_PROPOSER,
    expectedRoot: (d) => refSigningRoot(ssz.phase0.BeaconBlockHeader, header, d),
    call: (s, pk, fi, sr) => s.signBlock(pk, header, fi, sr),
  }),
  slotCase({
    name: "signAttestation",
    signingSlot: attData.target.epoch * SLOTS_PER_EPOCH,
    domainType: DOMAIN_BEACON_ATTESTER,
    expectedRoot: (d) => refSigningRoot(ssz.phase0.AttestationData, attData, d),
    call: (s, pk, fi, sr) => s.signAttestation(pk, attData, fi, sr),
  }),
  slotCase({
    name: "signExecutionPayloadEnvelope",
    signingSlot: envelope.payload.slotNumber,
    domainType: DOMAIN_BEACON_BUILDER,
    expectedRoot: (d) => refSigningRoot(ssz.gloas.ExecutionPayloadEnvelope, envelope, d),
    call: (s, pk, fi, sr) => s.signExecutionPayloadEnvelope(pk, envelope, fi, sr),
  }),
  slotCase({
    name: "signPayloadAttestation",
    signingSlot: payloadAttData.slot,
    domainType: DOMAIN_PTC_ATTESTER,
    expectedRoot: (d) => refSigningRoot(ssz.gloas.PayloadAttestationData, payloadAttData, d),
    call: (s, pk, fi, sr) => s.signPayloadAttestation(pk, payloadAttData, fi, sr),
  }),
  slotCase({
    name: "signProposerPreferences",
    signingSlot: preferences.proposalSlot,
    domainType: DOMAIN_PROPOSER_PREFERENCES,
    expectedRoot: (d) => refSigningRoot(ssz.gloas.ProposerPreferences, preferences, d),
    call: (s, pk, fi, sr) => s.signProposerPreferences(pk, preferences, fi, sr),
  }),
  slotCase({
    name: "signAggregationSlot",
    signingSlot: CURRENT_SLOT,
    domainType: DOMAIN_SELECTION_PROOF,
    expectedRoot: (d) => refSigningRoot(ssz.Slot, CURRENT_SLOT, d),
    call: (s, pk, fi, sr) => s.signAggregationSlot(pk, CURRENT_SLOT, fi, sr),
  }),
  slotCase({
    name: "signAggregateAndProof",
    signingSlot: aggregateAndProof.aggregate.data.slot,
    domainType: DOMAIN_AGGREGATE_AND_PROOF,
    expectedRoot: (d) => refSigningRoot(ssz.electra.AggregateAndProof, aggregateAndProof, d),
    call: (s, pk, fi, sr) => s.signAggregateAndProof(pk, aggregateAndProof, fi, sr),
  }),
  slotCase({
    name: "signRandaoReveal",
    signingSlot: EPOCH * SLOTS_PER_EPOCH,
    domainType: DOMAIN_RANDAO,
    expectedRoot: (d) => refSigningRoot(ssz.Epoch, EPOCH, d),
    call: (s, pk, fi, sr) => s.signRandaoReveal(pk, EPOCH, fi, sr),
  }),
  slotCase({
    name: "signSyncCommitteeMessage",
    signingSlot: CURRENT_SLOT,
    domainType: DOMAIN_SYNC_COMMITTEE,
    expectedRoot: (d) => refSigningRoot(ssz.Root, root(12), d),
    call: (s, pk, fi, sr) => s.signSyncCommitteeMessage(pk, CURRENT_SLOT, root(12), fi, sr),
  }),
  slotCase({
    name: "signSyncCommitteeSelectionProof",
    signingSlot: syncSelection.slot,
    domainType: DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF,
    expectedRoot: (d) => refSigningRoot(ssz.altair.SyncAggregatorSelectionData, syncSelection, d),
    call: (s, pk, fi, sr) => s.signSyncCommitteeSelectionProof(pk, syncSelection, fi, sr),
  }),
  slotCase({
    name: "signContributionAndProof",
    signingSlot: contribution.contribution.slot,
    domainType: DOMAIN_CONTRIBUTION_AND_PROOF,
    expectedRoot: (d) => refSigningRoot(ssz.altair.ContributionAndProof, contribution, d),
    call: (s, pk, fi, sr) => s.signContributionAndProof(pk, contribution, fi, sr),
  }),
  slotCase({
    name: "signInclusionList",
    signingSlot: inclusionList.slot,
    domainType: DOMAIN_INCLUSION_LIST_COMMITTEE,
    expectedRoot: (d) => refSigningRoot(ssz.heze.InclusionList, inclusionList, d),
    call: (s, pk, fi, sr) => s.signInclusionList(pk, inclusionList, fi, sr),
  }),
  slotCase({
    name: "signVoluntaryExit",
    signingSlot: voluntaryExit.epoch * SLOTS_PER_EPOCH,
    domainType: DOMAIN_VOLUNTARY_EXIT,
    // Deneb active: EIP-7044 fixes the exit domain to Capella
    domain: () => refComputeDomain(DOMAIN_VOLUNTARY_EXIT, capellaVersion, GVR),
    forkInfo: () => forkInfoWithVersion(capellaVersion),
    expectedRoot: (d) => refSigningRoot(ssz.phase0.VoluntaryExit, voluntaryExit, d),
    call: (s, pk, fi, sr) => s.signVoluntaryExit(pk, voluntaryExit, fi, sr),
  }),
];

const FIXED_CASES: FixedCase[] = [
  {
    name: "signValidatorRegistration",
    kind: "fixed",
    domain: () => refComputeDomain(DOMAIN_APPLICATION_BUILDER, ALL_FORKS_CONFIG.GENESIS_FORK_VERSION, ZERO_ROOT),
    expectedRoot: (d) => refSigningRoot(ssz.bellatrix.ValidatorRegistrationV1, registration, d),
    call: (s, pk, sr) => s.signValidatorRegistration(pk, registration, sr),
  },
  {
    name: "signBuilderRequestAuth",
    kind: "fixed",
    domain: () => refComputeDomain(DOMAIN_BUILDER_REQUEST_AUTH, ALL_FORKS_CONFIG.GENESIS_FORK_VERSION, ZERO_ROOT),
    expectedRoot: (d) => refSigningRoot(ssz.gloas.BuilderRequestAuth, builderAuth, d),
    call: (s, pk, sr) => s.signBuilderRequestAuth(pk, builderAuth, sr),
  },
  {
    name: "signDeposit",
    kind: "fixed",
    domain: () => refComputeDomain(DOMAIN_DEPOSIT, DEPOSIT_FORK_VERSION, ZERO_ROOT),
    expectedRoot: (d) => refSigningRoot(ssz.phase0.DepositMessage, depositMessage, d),
    call: (s, pk, sr) => s.signDeposit(pk, depositMessage, DEPOSIT_FORK_VERSION, sr),
  },
];

const UNKNOWN_PUBKEY = "0x" + "00".repeat(48);

describe("SignerCore / sign methods", () => {
  let signer: SignerCore;
  let pubkey: string;

  beforeEach(async () => {
    ({signer} = await createTestSigner({atSlot: CURRENT_SLOT}));
    ({pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey: secretKeyBytes(1)}));
  });

  it("covers all 16 sign methods", () => {
    expect(SLOT_CASES.length + FIXED_CASES.length).toBe(16);
  });

  describe.each(SLOT_CASES)("$name", (c) => {
    it("signature verifies against the independently computed signing root", async () => {
      const expected = c.expectedRoot(c.domain());
      const sig = await c.call(signer, pubkey, c.forkInfo());
      expect(sig).toHaveLength(96);
      expect(verifySignature(pubkey, expected, sig)).toBe(true);
    });

    it("matching signingRoot claim → same signature", async () => {
      const expected = c.expectedRoot(c.domain());
      const sig = await c.call(signer, pubkey, c.forkInfo(), expected);
      expect(verifySignature(pubkey, expected, sig)).toBe(true);
    });

    it("mismatching signingRoot claim → BAD_REQUEST", async () => {
      await expect(c.call(signer, pubkey, c.forkInfo(), root(0xee))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("wrong fork version in forkInfo → BAD_REQUEST", async () => {
      const fi = c.forkInfo();
      const wrong = forkInfoWithVersion(Uint8Array.from([0xde, 0xad, 0xbe, 0xef]), fi.genesisValidatorsRoot);
      await expect(c.call(signer, pubkey, wrong)).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });

    it("wrong genesis validators root in forkInfo → BAD_REQUEST", async () => {
      const fi = c.forkInfo();
      await expect(c.call(signer, pubkey, {...fi, genesisValidatorsRoot: root(0x99)})).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("forkInfo.fork.epoch and previousVersion are not checked", async () => {
      const fi = c.forkInfo();
      const loose: ForkInfo = {
        fork: {...fi.fork, epoch: 123456, previousVersion: Uint8Array.from([9, 9, 9, 9])},
        genesisValidatorsRoot: fi.genesisValidatorsRoot,
      };
      await expect(c.call(signer, pubkey, loose)).resolves.toHaveLength(96);
    });

    it("missing forkInfo → BAD_REQUEST", async () => {
      await expect(c.call(signer, pubkey, undefined as unknown as ForkInfo)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("unknown key → KEY_NOT_FOUND", async () => {
      await expect(c.call(signer, UNKNOWN_PUBKEY, c.forkInfo())).rejects.toMatchObject({
        code: SignerErrorCode.KEY_NOT_FOUND,
      });
    });
  });

  describe.each(FIXED_CASES)("$name", (c) => {
    it("signature verifies against the fixed-domain signing root", async () => {
      const expected = c.expectedRoot(c.domain());
      const sig = await c.call(signer, pubkey);
      expect(verifySignature(pubkey, expected, sig)).toBe(true);
    });

    it("matching signingRoot claim is accepted, mismatching → BAD_REQUEST", async () => {
      const expected = c.expectedRoot(c.domain());
      expect(verifySignature(pubkey, expected, await c.call(signer, pubkey, expected))).toBe(true);
      await expect(c.call(signer, pubkey, root(0xee))).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });

    it("unknown key → KEY_NOT_FOUND", async () => {
      await expect(c.call(signer, UNKNOWN_PUBKEY)).rejects.toMatchObject({code: SignerErrorCode.KEY_NOT_FOUND});
    });
  });

  describe("fixed domain details", () => {
    it("registration domain uses the genesis fork version, not the current fork", async () => {
      const currentForkDomain = refComputeDomain(
        DOMAIN_APPLICATION_BUILDER,
        config.getForkInfo(CURRENT_SLOT).version,
        ZERO_ROOT
      );
      const sig = await signer.signValidatorRegistration(pubkey, registration);
      const rootAtCurrentFork = refSigningRoot(ssz.bellatrix.ValidatorRegistrationV1, registration, currentForkDomain);
      expect(verifySignature(pubkey, rootAtCurrentFork, sig)).toBe(false);
    });

    it("builder request auth data length bounds", async () => {
      await expect(signer.signBuilderRequestAuth(pubkey, {data: new Uint8Array(0), slot: 1})).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signBuilderRequestAuth(pubkey, {data: new Uint8Array(4097), slot: 1})).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signBuilderRequestAuth(pubkey, {data: new Uint8Array(1), slot: 1})).resolves.toHaveLength(96);
      await expect(signer.signBuilderRequestAuth(pubkey, {data: new Uint8Array(4096), slot: 1})).resolves.toHaveLength(
        96
      );
    });

    it("deposit with an invalid fork version → BAD_REQUEST", async () => {
      await expect(signer.signDeposit(pubkey, depositMessage, new Uint8Array(3))).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });
  });

  describe("invalid data", () => {
    it("message that fails SSZ hashing → BAD_REQUEST", async () => {
      // pre-electra AggregateAndProof (no committeeBits) at an electra+ slot
      const phase0Aggregate = ssz.phase0.AggregateAndProof.defaultValue();
      phase0Aggregate.aggregate.data.slot = CURRENT_SLOT;
      await expect(
        signer.signAggregateAndProof(pubkey, phase0Aggregate, forkInfoAt(config, CURRENT_SLOT))
      ).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });

    it("negative or non-integer signing slot → BAD_REQUEST", async () => {
      const fi = forkInfoAt(config, CURRENT_SLOT);
      await expect(signer.signAggregationSlot(pubkey, -1, fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
      await expect(signer.signAggregationSlot(pubkey, 1.5, fi)).rejects.toMatchObject({
        code: SignerErrorCode.BAD_REQUEST,
      });
    });

    it("signingRoot claim of the wrong length → BAD_REQUEST", async () => {
      await expect(
        signer.signAggregationSlot(pubkey, CURRENT_SLOT, forkInfoAt(config, CURRENT_SLOT), new Uint8Array(31))
      ).rejects.toMatchObject({code: SignerErrorCode.BAD_REQUEST});
    });
  });
});
