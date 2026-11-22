import {
  DOMAIN_AGGREGATE_AND_PROOF,
  DOMAIN_APPLICATION_BUILDER,
  DOMAIN_BEACON_BUILDER,
  DOMAIN_BUILDER_REQUEST_AUTH,
  DOMAIN_CONTRIBUTION_AND_PROOF,
  DOMAIN_DEPOSIT,
  DOMAIN_INCLUSION_LIST_COMMITTEE,
  DOMAIN_PROPOSER_PREFERENCES,
  DOMAIN_PTC_ATTESTER,
  DOMAIN_SELECTION_PROOF,
  DOMAIN_SYNC_COMMITTEE,
  DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF,
} from "@lodestar/params";
import {ssz, sszTypesFor} from "@lodestar/types";
import {toHex} from "@lodestar/utils";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  TestMessage,
  attestationMessage,
  blockMessage,
  config,
  exitMessage,
  forkInfoJson,
  randaoMessage,
} from "./node.js";

// One well-formed message of every type the API accepts, valid "now" on the test network,
// in the JSON form a Web3Signer client sends. Built here, with no validator client code.

type SszType<T> = {hashTreeRoot(value: T): Uint8Array; toJson(value: T): unknown; defaultValue(): T};

function root<T>(type: SszType<T>, value: T, domain: Uint8Array): Uint8Array {
  return ssz.phase0.SigningData.hashTreeRoot({objectRoot: type.hashTreeRoot(value), domain});
}

/** `compute_domain` of the consensus spec for a fixed fork version and a zero genesis validators root */
function fixedDomain(domainType: Uint8Array, forkVersion: Uint8Array): Uint8Array {
  const forkDataRoot = ssz.phase0.ForkData.hashTreeRoot({
    currentVersion: forkVersion,
    genesisValidatorsRoot: new Uint8Array(32),
  });
  const domain = new Uint8Array(32);
  domain.set(domainType, 0);
  domain.set(forkDataRoot.subarray(0, 28), 4);
  return domain;
}

function message(type: string, payload: Record<string, unknown>, signingRoot: Uint8Array, slot?: number): TestMessage {
  return {
    body: {
      type,
      ...(slot === undefined ? {} : {fork_info: forkInfoJson(slot)}),
      signingRoot: toHex(signingRoot),
      ...payload,
    },
    signingRoot,
  };
}

const VERSION = config.getForkName(CURRENT_SLOT).toUpperCase();

/** Every message type except `VOLUNTARY_EXIT`, which needs the admin role */
export function signingRoleMessages(): Record<string, TestMessage> {
  const slot = CURRENT_SLOT;
  const fork = config.getForkName(slot);

  const aggregateType = sszTypesFor(fork).AggregateAndProof as unknown as SszType<{
    aggregate: {data: {slot: number}};
  }>;
  const aggregate = aggregateType.defaultValue();
  aggregate.aggregate.data.slot = slot;

  const selection = {slot, subcommitteeIndex: 1};

  const contribution = ssz.altair.ContributionAndProof.defaultValue();
  contribution.contribution.slot = slot;

  const registration = ssz.bellatrix.ValidatorRegistrationV1.defaultValue();
  registration.gasLimit = 30_000_000;
  registration.timestamp = 1_700_000_000;

  const deposit = {pubkey: new Uint8Array(48).fill(1), withdrawalCredentials: new Uint8Array(32).fill(2), amount: 32e9};
  const depositForkVersion = config.GENESIS_FORK_VERSION;

  const envelope = ssz.gloas.ExecutionPayloadEnvelope.defaultValue();
  envelope.payload.slotNumber = slot;

  const payloadAttestation = ssz.gloas.PayloadAttestationData.defaultValue();
  payloadAttestation.slot = slot;

  const preferences = ssz.gloas.ProposerPreferences.defaultValue();
  // Future only: the current slot is refused
  preferences.proposalSlot = slot + 2;

  const builderAuth = ssz.gloas.BuilderRequestAuth.defaultValue();
  builderAuth.slot = slot;
  builderAuth.data = new Uint8Array([1, 2, 3]);

  const inclusionList = ssz.heze.InclusionList.defaultValue();
  inclusionList.slot = slot;

  const blockRoot = new Uint8Array(32).fill(9);

  return {
    ATTESTATION: attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH),
    BLOCK_V2: blockMessage(slot),
    RANDAO_REVEAL: randaoMessage(CURRENT_EPOCH),
    AGGREGATION_SLOT: message(
      "AGGREGATION_SLOT",
      {aggregation_slot: {slot: String(slot)}},
      root(ssz.Slot, slot, config.getDomain(slot, DOMAIN_SELECTION_PROOF)),
      slot
    ),
    AGGREGATE_AND_PROOF_V2: message(
      "AGGREGATE_AND_PROOF_V2",
      {aggregate_and_proof: {version: VERSION, data: aggregateType.toJson(aggregate)}},
      root(aggregateType, aggregate, config.getDomain(slot, DOMAIN_AGGREGATE_AND_PROOF)),
      slot
    ),
    SYNC_COMMITTEE_MESSAGE: message(
      "SYNC_COMMITTEE_MESSAGE",
      {sync_committee_message: {beacon_block_root: toHex(blockRoot), slot: String(slot)}},
      root(ssz.Root, blockRoot, config.getDomain(slot, DOMAIN_SYNC_COMMITTEE)),
      slot
    ),
    SYNC_COMMITTEE_SELECTION_PROOF: message(
      "SYNC_COMMITTEE_SELECTION_PROOF",
      {sync_aggregator_selection_data: ssz.altair.SyncAggregatorSelectionData.toJson(selection)},
      root(
        ssz.altair.SyncAggregatorSelectionData,
        selection,
        config.getDomain(slot, DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF)
      ),
      slot
    ),
    SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF: message(
      "SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF",
      {contribution_and_proof: ssz.altair.ContributionAndProof.toJson(contribution)},
      root(ssz.altair.ContributionAndProof, contribution, config.getDomain(slot, DOMAIN_CONTRIBUTION_AND_PROOF)),
      slot
    ),
    VALIDATOR_REGISTRATION: message(
      "VALIDATOR_REGISTRATION",
      {validator_registration: ssz.bellatrix.ValidatorRegistrationV1.toJson(registration)},
      root(
        ssz.bellatrix.ValidatorRegistrationV1,
        registration,
        fixedDomain(DOMAIN_APPLICATION_BUILDER, config.GENESIS_FORK_VERSION)
      )
    ),
    DEPOSIT: message(
      "DEPOSIT",
      {
        deposit: {
          pubkey: toHex(deposit.pubkey),
          withdrawal_credentials: toHex(deposit.withdrawalCredentials),
          amount: String(deposit.amount),
          genesis_fork_version: toHex(depositForkVersion),
        },
      },
      root(ssz.phase0.DepositMessage, deposit, fixedDomain(DOMAIN_DEPOSIT, depositForkVersion))
    ),
    EXECUTION_PAYLOAD_ENVELOPE: message(
      "EXECUTION_PAYLOAD_ENVELOPE",
      {execution_payload_envelope: {version: VERSION, data: ssz.gloas.ExecutionPayloadEnvelope.toJson(envelope)}},
      root(ssz.gloas.ExecutionPayloadEnvelope, envelope, config.getDomain(slot, DOMAIN_BEACON_BUILDER)),
      slot
    ),
    PAYLOAD_ATTESTATION_MESSAGE: message(
      "PAYLOAD_ATTESTATION_MESSAGE",
      {
        payload_attestation_message: {
          version: VERSION,
          data: ssz.gloas.PayloadAttestationData.toJson(payloadAttestation),
        },
      },
      root(ssz.gloas.PayloadAttestationData, payloadAttestation, config.getDomain(slot, DOMAIN_PTC_ATTESTER)),
      slot
    ),
    PROPOSER_PREFERENCES: message(
      "PROPOSER_PREFERENCES",
      {proposer_preferences: {version: VERSION, data: ssz.gloas.ProposerPreferences.toJson(preferences)}},
      root(
        ssz.gloas.ProposerPreferences,
        preferences,
        config.getDomain(preferences.proposalSlot, DOMAIN_PROPOSER_PREFERENCES)
      ),
      preferences.proposalSlot
    ),
    BUILDER_REQUEST_AUTH: message(
      "BUILDER_REQUEST_AUTH",
      {builder_request_auth: {version: VERSION, data: ssz.gloas.BuilderRequestAuth.toJson(builderAuth)}},
      root(
        ssz.gloas.BuilderRequestAuth,
        builderAuth,
        fixedDomain(DOMAIN_BUILDER_REQUEST_AUTH, config.GENESIS_FORK_VERSION)
      )
    ),
    INCLUSION_LIST: message(
      "INCLUSION_LIST",
      {inclusion_list: ssz.heze.InclusionList.toJson(inclusionList)},
      root(ssz.heze.InclusionList, inclusionList, config.getDomain(slot, DOMAIN_INCLUSION_LIST_COMMITTEE)),
      slot
    ),
  };
}

export {exitMessage};
