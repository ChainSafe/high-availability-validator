import {
  ByteVectorType,
  ContainerType,
  ProgressiveByteListType,
  ProgressiveContainerType,
  ProgressiveListCompositeType,
  ProgressiveSerializedListType,
  ValueOf,
  VectorCompositeType,
} from "@chainsafe/ssz";
import {
  MAX_CONSOLIDATION_REQUESTS_PER_PAYLOAD,
  MAX_TRANSACTIONS_PER_PAYLOAD,
  MAX_WITHDRAWALS_PER_PAYLOAD,
  MAX_WITHDRAWAL_REQUESTS_PER_PAYLOAD,
} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {VRF_TREE_DEPTH, VRF_VALUE_SIZE, XMSS_PUBKEY_SIZE} from "./constants.js";

// Exact SSZ definitions for Izar (`orb-devnet-0`, ChainSafe/lodestar@970401c) objects
// whose layout changed relative to `@lodestar/types` 1.51.0 (progressive containers + PQ requests).
// Kept isolated in `src/pq/` so adopting upstream `@lodestar/types` with Izar deletes this file.

const MAX_BUILDER_DEPOSIT_REQUESTS_PER_PAYLOAD = 64;
const MAX_BUILDER_EXIT_REQUESTS_PER_PAYLOAD = 16;
const MAX_VALIDATOR_PQ_REGISTRATION_REQUESTS_PER_PAYLOAD = 1024;
const MAX_BUILDER_PQ_REGISTRATION_REQUESTS_PER_PAYLOAD = 1024;
const MAX_VALIDATOR_PREREGISTRATION_REQUESTS_PER_PAYLOAD = 64;
const MAX_BUILDER_PREREGISTRATION_REQUESTS_PER_PAYLOAD = 4;
const MAX_VOLUNTARY_EXIT_REQUESTS_PER_PAYLOAD = 16;

function activeFields(count: number, gaps: number[] = []): boolean[] {
  return Array.from({length: count}, (_, index) => !gaps.includes(index));
}

export const Bytes40 = new ByteVectorType(40);
export const Bytes80 = new ByteVectorType(80);
export const IzarXMSSPubkey = new ByteVectorType(XMSS_PUBKEY_SIZE);
export const IzarVRFValue = new ByteVectorType(VRF_VALUE_SIZE);
export const IzarVRFProof = new VectorCompositeType(IzarVRFValue, VRF_TREE_DEPTH + 1);

const IzarTransaction = new ProgressiveByteListType({typeName: "Transaction"});
const IzarTransactions = new ProgressiveSerializedListType(IzarTransaction, {
  typeName: "Transactions",
  limit: MAX_TRANSACTIONS_PER_PAYLOAD,
});
const IzarWithdrawals = new ProgressiveListCompositeType(ssz.capella.Withdrawal, {
  typeName: "Withdrawals",
  limit: MAX_WITHDRAWALS_PER_PAYLOAD,
});
const IzarBlockAccessList = new ProgressiveByteListType({typeName: "BlockAccessList"});

export const IzarExecutionPayload = new ProgressiveContainerType(
  {
    ...ssz.electra.ExecutionPayload.fields,
    transactions: IzarTransactions,
    withdrawals: IzarWithdrawals,
    blockAccessList: IzarBlockAccessList,
    slotNumber: ssz.Slot,
  },
  activeFields(19),
  {typeName: "ExecutionPayload", jsonCase: "eth2"}
);

const IzarDepositRequests = new ProgressiveListCompositeType(ssz.electra.DepositRequest, {
  typeName: "DepositRequests",
});
const IzarWithdrawalRequests = new ProgressiveListCompositeType(ssz.electra.WithdrawalRequest, {
  typeName: "WithdrawalRequests",
  limit: MAX_WITHDRAWAL_REQUESTS_PER_PAYLOAD,
});
const IzarConsolidationRequests = new ProgressiveListCompositeType(ssz.electra.ConsolidationRequest, {
  typeName: "ConsolidationRequests",
  limit: MAX_CONSOLIDATION_REQUESTS_PER_PAYLOAD,
});

const IzarBuilderDepositRequest = new ContainerType(
  {
    pubkey: ssz.BLSPubkey,
    withdrawalCredentials: ssz.Bytes32,
    amount: ssz.UintNum64,
    signature: ssz.BLSSignature,
  },
  {typeName: "BuilderDepositRequest", jsonCase: "eth2"}
);
const IzarBuilderDepositRequests = new ProgressiveListCompositeType(IzarBuilderDepositRequest, {
  typeName: "BuilderDepositRequests",
  limit: MAX_BUILDER_DEPOSIT_REQUESTS_PER_PAYLOAD,
});

const IzarBuilderExitRequest = new ContainerType(
  {
    sourceAddress: ssz.ExecutionAddress,
    pubkey: ssz.BLSPubkey,
  },
  {typeName: "BuilderExitRequest", jsonCase: "eth2"}
);
const IzarBuilderExitRequests = new ProgressiveListCompositeType(IzarBuilderExitRequest, {
  typeName: "BuilderExitRequests",
  limit: MAX_BUILDER_EXIT_REQUESTS_PER_PAYLOAD,
});

const IzarValidatorPQRegistrationRequest = new ContainerType(
  {
    sourceAddress: ssz.ExecutionAddress,
    validatorPubkey: ssz.BLSPubkey,
    pqData: Bytes80,
  },
  {typeName: "ValidatorPQRegistrationRequest", jsonCase: "eth2"}
);
const IzarValidatorPQRegistrationRequests = new ProgressiveListCompositeType(IzarValidatorPQRegistrationRequest, {
  typeName: "ValidatorPQRegistrationRequests",
  limit: MAX_VALIDATOR_PQ_REGISTRATION_REQUESTS_PER_PAYLOAD,
});

const IzarBuilderPQRegistrationRequest = new ContainerType(
  {
    sourceAddress: ssz.ExecutionAddress,
    builderPubkey: ssz.BLSPubkey,
    pqData: Bytes40,
  },
  {typeName: "BuilderPQRegistrationRequest", jsonCase: "eth2"}
);
const IzarBuilderPQRegistrationRequests = new ProgressiveListCompositeType(IzarBuilderPQRegistrationRequest, {
  typeName: "BuilderPQRegistrationRequests",
  limit: MAX_BUILDER_PQ_REGISTRATION_REQUESTS_PER_PAYLOAD,
});

export const IzarValidatorPreregistrationRequest = new ContainerType(
  {
    pubkey: IzarXMSSPubkey,
    withdrawalCredentials: ssz.Bytes32,
    vrfRoot: IzarVRFValue,
  },
  {typeName: "ValidatorPreregistrationRequest", jsonCase: "eth2"}
);
const IzarValidatorPreregistrationRequests = new ProgressiveListCompositeType(IzarValidatorPreregistrationRequest, {
  typeName: "ValidatorPreregistrationRequests",
  limit: MAX_VALIDATOR_PREREGISTRATION_REQUESTS_PER_PAYLOAD,
});

export const IzarBuilderPreregistrationRequest = new ContainerType(
  {
    pubkey: IzarXMSSPubkey,
    withdrawalCredentials: ssz.Bytes32,
  },
  {typeName: "BuilderPreregistrationRequest", jsonCase: "eth2"}
);
const IzarBuilderPreregistrationRequests = new ProgressiveListCompositeType(IzarBuilderPreregistrationRequest, {
  typeName: "BuilderPreregistrationRequests",
  limit: MAX_BUILDER_PREREGISTRATION_REQUESTS_PER_PAYLOAD,
});

export const IzarVoluntaryExitRequest = new ContainerType(
  {
    pubkey: IzarXMSSPubkey,
  },
  {typeName: "VoluntaryExitRequest", jsonCase: "eth2"}
);
const IzarVoluntaryExitRequests = new ProgressiveListCompositeType(IzarVoluntaryExitRequest, {
  typeName: "VoluntaryExitRequests",
  limit: MAX_VOLUNTARY_EXIT_REQUESTS_PER_PAYLOAD,
});

export const IzarExecutionRequests = new ProgressiveContainerType(
  {
    deposits: IzarDepositRequests,
    withdrawals: IzarWithdrawalRequests,
    consolidations: IzarConsolidationRequests,
    builderDeposits: IzarBuilderDepositRequests,
    builderExits: IzarBuilderExitRequests,
    validatorPqRegistrations: IzarValidatorPQRegistrationRequests,
    builderPqRegistrations: IzarBuilderPQRegistrationRequests,
    validatorPreregistrations: IzarValidatorPreregistrationRequests,
    builderPreregistrations: IzarBuilderPreregistrationRequests,
    voluntaryExits: IzarVoluntaryExitRequests,
  },
  activeFields(10),
  {typeName: "ExecutionRequests", jsonCase: "eth2"}
);

export const IzarExecutionPayloadEnvelope = new ProgressiveContainerType(
  {
    payload: IzarExecutionPayload,
    executionRequests: IzarExecutionRequests,
    builderIndex: ssz.gloas.ExecutionPayloadEnvelope.fields.builderIndex,
    beaconBlockRoot: ssz.Root,
    parentBeaconBlockRoot: ssz.Root,
  },
  activeFields(5),
  {typeName: "ExecutionPayloadEnvelope", jsonCase: "eth2", cachePermanentRootStruct: true}
);

export type IzarExecutionPayloadEnvelopeValue = ValueOf<typeof IzarExecutionPayloadEnvelope>;

/** Serialize a `VRFProof` (33 × 40-byte chunks) into its canonical 1320-byte SSZ representation. */
export function serializeVrfProof(proof: Uint8Array[]): Uint8Array {
  return IzarVRFProof.serialize(proof);
}
