import {BeaconConfig} from "@lodestar/config";
import {ForkName, ForkSeq} from "@lodestar/params";
import {ForkInfo, IzarExecutionPayloadEnvelope, PubkeyHex, Signature, Signer} from "@lodestar/signer";
import {Root, phase0, ssz, sszTypesFor} from "@lodestar/types";
import {fromHex} from "@lodestar/utils";
import {Role} from "./auth.js";
import {ApiError} from "./errors.js";

// A Web3Signer sign message → one typed `Signer` method call (06, 02 Methods table).
// JSON field names and `version` wrappers mirror lodestar's `externalSignerClient.ts`.

export enum SignableMessageType {
  AGGREGATION_SLOT = "AGGREGATION_SLOT",
  AGGREGATE_AND_PROOF = "AGGREGATE_AND_PROOF",
  AGGREGATE_AND_PROOF_V2 = "AGGREGATE_AND_PROOF_V2",
  ATTESTATION = "ATTESTATION",
  BLOCK_V2 = "BLOCK_V2",
  DEPOSIT = "DEPOSIT",
  RANDAO_REVEAL = "RANDAO_REVEAL",
  RANDAO_VRF = "RANDAO_VRF",
  VOLUNTARY_EXIT = "VOLUNTARY_EXIT",
  SYNC_COMMITTEE_MESSAGE = "SYNC_COMMITTEE_MESSAGE",
  SYNC_COMMITTEE_SELECTION_PROOF = "SYNC_COMMITTEE_SELECTION_PROOF",
  SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF = "SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF",
  VALIDATOR_REGISTRATION = "VALIDATOR_REGISTRATION",
  EXECUTION_PAYLOAD_ENVELOPE = "EXECUTION_PAYLOAD_ENVELOPE",
  PAYLOAD_ATTESTATION_MESSAGE = "PAYLOAD_ATTESTATION_MESSAGE",
  PROPOSER_PREFERENCES = "PROPOSER_PREFERENCES",
  BUILDER_REQUEST_AUTH = "BUILDER_REQUEST_AUTH",
  INCLUSION_LIST = "INCLUSION_LIST",
}

type Json = Record<string, unknown>;
type SignForkName = ForkName | "izar";

export interface SignMessage {
  type: SignableMessageType;
  /** Role a client needs to send this message (06 Roles) */
  role: Role;
  /** Calls the `Signer` method for the message. Rejects with `SignerError`. */
  sign(signer: Signer, pubkey: PubkeyHex): Promise<Signature>;
}

/**
 * Decode a sign message body. Throws `ApiError` 400 for anything that is not a well-formed
 * message of a known type; every other check is `Signer`'s.
 */
export function parseSignMessage(
  config: BeaconConfig,
  body: unknown,
  isPqSlot: (slot: number) => boolean = () => false
): SignMessage {
  if (!isObject(body)) throw new ApiError(400, "Sign message must be a JSON object");
  const type = body.type;
  if (typeof type !== "string" || !Object.hasOwn(SignableMessageType, type)) {
    throw new ApiError(400, `Unknown sign message type: ${show(type)}`);
  }
  const messageType = type as SignableMessageType;
  try {
    const signingRoot = parseSigningRoot(body);
    return {
      type: messageType,
      role: messageType === SignableMessageType.VOLUNTARY_EXIT ? Role.admin : Role.signing,
      sign: buildSign(config, messageType, body, signingRoot, isPqSlot),
    };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // lodestar `fromJson` failures: the message does not have the shape its type requires
    throw new ApiError(400, `Invalid ${type} message: ${(e as Error).message}`);
  }
}

function buildSign(
  config: BeaconConfig,
  type: SignableMessageType,
  body: Json,
  signingRoot: Root | undefined,
  isPqSlot: (slot: number) => boolean
): SignMessage["sign"] {
  switch (type) {
    case SignableMessageType.AGGREGATION_SLOT: {
      const slot = fromJsonStrict(ssz.Slot, field(body, "aggregation_slot").slot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signAggregationSlot(pubkey, slot, forkInfo, signingRoot);
    }

    case SignableMessageType.AGGREGATE_AND_PROOF: {
      const data = fromJsonStrict(ssz.phase0.AggregateAndProof, field(body, "aggregate_and_proof"));
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signAggregateAndProof(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.AGGREGATE_AND_PROOF_V2: {
      const {fork, data: json} = versioned(field(body, "aggregate_and_proof"));
      if (fork === "izar") throw new ApiError(400, "AGGREGATE_AND_PROOF_V2 is not used in fork izar");
      const data = fromJsonStrict(sszTypesFor(fork).AggregateAndProof, json);
      assertForkAtSlot(config, fork, data.aggregate.data.slot, isPqSlot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signAggregateAndProof(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.ATTESTATION: {
      const data = fromJsonStrict(ssz.phase0.AttestationData, field(body, "attestation"));
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signAttestation(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.BLOCK_V2: {
      const header = parseBlockHeader(config, field(body, "beacon_block"), isPqSlot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signBlock(pubkey, header, forkInfo, signingRoot);
    }

    case SignableMessageType.DEPOSIT: {
      const deposit = field(body, "deposit");
      const message = fromJsonStrict(ssz.phase0.DepositMessage, {
        pubkey: deposit.pubkey,
        withdrawal_credentials: deposit.withdrawal_credentials,
        amount: deposit.amount,
      });
      const genesisForkVersion = fromJsonStrict(ssz.Version, deposit.genesis_fork_version);
      return (signer, pubkey) => signer.signDeposit(pubkey, message, genesisForkVersion, signingRoot);
    }

    case SignableMessageType.RANDAO_REVEAL: {
      const epoch = fromJsonStrict(ssz.Epoch, field(body, "randao_reveal").epoch);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signRandaoReveal(pubkey, epoch, forkInfo, signingRoot);
    }

    case SignableMessageType.RANDAO_VRF: {
      const slot = fromJsonStrict(ssz.Slot, field(body, "randao_vrf").slot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signRandaoVrf(pubkey, slot, forkInfo);
    }

    case SignableMessageType.VOLUNTARY_EXIT: {
      const exit = fromJsonStrict(ssz.phase0.VoluntaryExit, field(body, "voluntary_exit"));
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signVoluntaryExit(pubkey, exit, forkInfo, signingRoot);
    }

    case SignableMessageType.SYNC_COMMITTEE_MESSAGE: {
      const message = field(body, "sync_committee_message");
      const slot = fromJsonStrict(ssz.Slot, message.slot);
      const beaconBlockRoot = fromJsonStrict(ssz.Root, message.beacon_block_root);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signSyncCommitteeMessage(pubkey, slot, beaconBlockRoot, forkInfo, signingRoot);
    }

    case SignableMessageType.SYNC_COMMITTEE_SELECTION_PROOF: {
      const data = fromJsonStrict(
        ssz.altair.SyncAggregatorSelectionData,
        field(body, "sync_aggregator_selection_data")
      );
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signSyncCommitteeSelectionProof(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF: {
      const data = fromJsonStrict(ssz.altair.ContributionAndProof, field(body, "contribution_and_proof"));
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signContributionAndProof(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.VALIDATOR_REGISTRATION: {
      const registration = fromJsonStrict(ssz.bellatrix.ValidatorRegistrationV1, field(body, "validator_registration"));
      return (signer, pubkey) => signer.signValidatorRegistration(pubkey, registration, signingRoot);
    }

    case SignableMessageType.EXECUTION_PAYLOAD_ENVELOPE: {
      const {fork, data: json} = versioned(field(body, "execution_payload_envelope"));
      if (fork === "izar") {
        const envelope = fromJsonStrict(IzarExecutionPayloadEnvelope, json);
        assertForkAtSlot(config, fork, envelope.payload.slotNumber, isPqSlot);
        const forkInfo = parseForkInfo(body);
        return (signer, pubkey) => signer.signIzarExecutionPayloadEnvelope(pubkey, envelope, forkInfo, signingRoot);
      }
      const envelope = fromJsonStrict(ssz.gloas.ExecutionPayloadEnvelope, json);
      assertForkAtSlot(config, fork, envelope.payload.slotNumber, isPqSlot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signExecutionPayloadEnvelope(pubkey, envelope, forkInfo, signingRoot);
    }

    case SignableMessageType.PAYLOAD_ATTESTATION_MESSAGE: {
      const {fork, data: json} = versioned(field(body, "payload_attestation_message"));
      const data = fromJsonStrict(ssz.gloas.PayloadAttestationData, json);
      assertForkAtSlot(config, fork, data.slot, isPqSlot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signPayloadAttestation(pubkey, data, forkInfo, signingRoot);
    }

    case SignableMessageType.PROPOSER_PREFERENCES: {
      const {fork, data: json} = versioned(field(body, "proposer_preferences"));
      const preferences = fromJsonStrict(ssz.gloas.ProposerPreferences, json);
      assertForkAtSlot(config, fork, preferences.proposalSlot, isPqSlot);
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signProposerPreferences(pubkey, preferences, forkInfo, signingRoot);
    }

    case SignableMessageType.BUILDER_REQUEST_AUTH: {
      const {fork, data: json} = versioned(field(body, "builder_request_auth"));
      const auth = fromJsonStrict(ssz.gloas.BuilderRequestAuth, json);
      assertForkAtSlot(config, fork, auth.slot, isPqSlot);
      return (signer, pubkey) => signer.signBuilderRequestAuth(pubkey, auth, signingRoot);
    }

    case SignableMessageType.INCLUSION_LIST: {
      const inclusionList = fromJsonStrict(ssz.heze.InclusionList, field(body, "inclusion_list"));
      const forkInfo = parseForkInfo(body);
      return (signer, pubkey) => signer.signInclusionList(pubkey, inclusionList, forkInfo, signingRoot);
    }
  }
}

/**
 * `beacon_block` carries the header from Bellatrix on and the full block before it
 * (lodestar and Web3Signer both do this). The header is all `Signer` needs.
 */
function parseBlockHeader(
  config: BeaconConfig,
  beaconBlock: Json,
  isPqSlot: (slot: number) => boolean
): phase0.BeaconBlockHeader {
  const fork = parseForkName(beaconBlock.version);
  let header: phase0.BeaconBlockHeader;
  if (beaconBlock.block_header !== undefined && beaconBlock.block !== undefined) {
    throw new ApiError(400, "BLOCK_V2 beacon_block must carry block_header or block, not both");
  }
  if (beaconBlock.block_header !== undefined) {
    header = fromJsonStrict(ssz.phase0.BeaconBlockHeader, beaconBlock.block_header);
  } else if (beaconBlock.block !== undefined) {
    if (fork === "izar" || ForkSeq[fork] >= ForkSeq.bellatrix) {
      throw new ApiError(400, `BLOCK_V2 of fork ${fork} must carry block_header, not block`);
    }
    const types = sszTypesFor(fork);
    const block = fromJsonStrict(types.BeaconBlock, beaconBlock.block);
    header = {
      slot: block.slot,
      proposerIndex: block.proposerIndex,
      parentRoot: block.parentRoot,
      stateRoot: block.stateRoot,
      bodyRoot: types.BeaconBlockBody.hashTreeRoot(block.body),
    };
  } else {
    throw new ApiError(400, "BLOCK_V2 beacon_block needs a block_header or a block");
  }
  assertForkAtSlot(config, fork, header.slot, isPqSlot);
  return header;
}

function parseForkInfo(body: Json): ForkInfo {
  const forkInfo = body.fork_info;
  if (!isObject(forkInfo)) throw new ApiError(400, `Sign message of type ${show(body.type)} requires fork_info`);
  for (const key of Object.keys(forkInfo)) {
    if (key !== "fork" && key !== "genesis_validators_root") {
      throw new ApiError(400, `Sign message field fork_info has an unknown field: ${show(key)}`);
    }
  }
  assertCanonicalJson(forkInfo, "fork_info", 1);
  return {
    fork: fromJsonStrict(ssz.phase0.Fork, forkInfo.fork),
    genesisValidatorsRoot: fromJsonStrict(ssz.Root, forkInfo.genesis_validators_root),
  };
}

/** Web3Signer names the field `signingRoot`; some clients send `signing_root` */
function parseSigningRoot(body: Json): Root | undefined {
  const value = body.signingRoot ?? body.signing_root;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new ApiError(400, "Sign message signingRoot must be 0x-prefixed hex of 32 bytes");
  }
  return fromHex(value);
}

/**
 * A client-supplied value for an error message or the log, cut to 64 characters. The value is
 * whatever the client sent where a short name was expected and can be as large as the body limit
 * (1 MiB); in full, every bad message would be echoed in the response and written to the log.
 * 64 characters hold any valid type, field name or fork version.
 */
function show(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 64 ? `${text.slice(0, 64)}…` : text;
}

/** Wrapper objects the API reads field by field: an unread field would be content nobody checked */
const WRAPPER_FIELDS: Record<string, string[]> = {
  aggregation_slot: ["slot"],
  randao_reveal: ["epoch"],
  randao_vrf: ["slot"],
  sync_committee_message: ["beacon_block_root", "slot"],
  deposit: ["pubkey", "withdrawal_credentials", "amount", "genesis_fork_version"],
  beacon_block: ["version", "block_header", "block"],
  execution_payload_envelope: ["version", "data"],
  payload_attestation_message: ["version", "data"],
  proposer_preferences: ["version", "data"],
  builder_request_auth: ["version", "data"],
};

function field(body: Json, name: string): Json {
  const value = body[name];
  if (!isObject(value)) throw new ApiError(400, `Sign message of type ${show(body.type)} requires ${name}`);
  // `aggregate_and_proof` is a wrapper for the V2 type and the message itself for the old one
  const known =
    body.type === "AGGREGATE_AND_PROOF_V2" && name === "aggregate_and_proof"
      ? ["version", "data"]
      : WRAPPER_FIELDS[name];
  if (known !== undefined) {
    for (const key of Object.keys(value)) {
      if (!known.includes(key))
        throw new ApiError(400, `Sign message field ${name} has an unknown field: ${show(key)}`);
    }
  }
  for (const [key, entry] of Object.entries(value)) {
    // `version` of a versioned wrapper is a fork name, checked by `parseForkName`
    if (key !== "version") assertCanonicalJson(entry, `${name}.${key}`, 1);
  }
  return value;
}

interface JsonType<T> {
  fromJson(json: unknown): T;
  toJson(value: T): unknown;
}

/**
 * Decode, then require that encoding the result gives the message back. lodestar's `fromJson`
 * reads numbers with `parseInt`, so `"0x88.."`, `"12abc"` and `"-1"` all decode to *something*
 * (0, 12, -1): without this check the signer would sign a value the message never stated.
 * Unknown fields fail too: every byte of the message is accounted for or it is refused.
 * Only two spellings are accepted beyond lodestar's own: unsigned JSON integers for decimal
 * strings, and uppercase hex digits.
 */
function fromJsonStrict<T>(type: JsonType<T>, json: unknown): T {
  const value = type.fromJson(json);
  const mismatch = findMismatch(json, type.toJson(value), "");
  if (mismatch !== null) {
    throw new ApiError(400, `Sign message field ${mismatch.replace(/^\./, "")} is not in canonical form`);
  }
  return value;
}

/** Path of the first place where `input` and its canonical re-encoding differ, or null */
function findMismatch(input: unknown, canonical: unknown, path: string): string | null {
  if (typeof canonical === "string") {
    if (typeof input === "number") return String(input) === canonical ? null : path || "value";
    if (typeof input !== "string") return path || "value";
    const same = canonical.startsWith("0x") ? input.toLowerCase() === canonical.toLowerCase() : input === canonical;
    return same ? null : path || "value";
  }
  if (Array.isArray(canonical)) {
    if (!Array.isArray(input) || input.length !== canonical.length) return path || "value";
    for (let i = 0; i < canonical.length; i++) {
      const mismatch = findMismatch(input[i], canonical[i], `${path}[${i}]`);
      if (mismatch !== null) return mismatch;
    }
    return null;
  }
  if (isObject(canonical)) {
    if (!isObject(input)) return path || "value";
    const keys = Object.keys(canonical);
    for (const key of Object.keys(input)) {
      if (!Object.hasOwn(canonical, key)) return `${path}.${key}`;
    }
    for (const key of keys) {
      if (!Object.hasOwn(input, key)) return `${path}.${key}`;
      const mismatch = findMismatch(input[key], canonical[key], `${path}.${key}`);
      if (mismatch !== null) return mismatch;
    }
    return null;
  }
  // booleans, null
  return input === canonical ? null : path || "value";
}

const HEX_STRING = /^0x([0-9a-fA-F]{2})*$/;
const UINT_STRING = /^(0|[1-9][0-9]*)$/;
const MAX_JSON_DEPTH = 16;

/**
 * lodestar's `fromJson` is lenient with numbers: `"-1"`, `"12abc"`, `1.5` and `" 7"` all decode.
 * A message that does not say exactly one thing is refused here instead: every scalar must be
 * 0x-hex, an unsigned decimal string without leading zeros, an unsigned safe integer or a boolean.
 */
function assertCanonicalJson(value: unknown, path: string, depth: number): void {
  if (depth > MAX_JSON_DEPTH) throw new ApiError(400, `Sign message field ${path} is nested too deeply`);
  if (typeof value === "string") {
    if (!HEX_STRING.test(value) && !UINT_STRING.test(value)) {
      throw new ApiError(400, `Sign message field ${path} must be 0x-hex or an unsigned decimal`);
    }
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ApiError(400, `Sign message field ${path} must be an unsigned integer`);
    }
  } else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) assertCanonicalJson(item, `${path}[${i}]`, depth + 1);
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) assertCanonicalJson(item, `${path}.${key}`, depth + 1);
  } else if (typeof value !== "boolean") {
    // null
    throw new ApiError(400, `Sign message field ${path} has an unsupported JSON type`);
  }
}

function versioned(wrapper: Json): {fork: SignForkName; data: unknown} {
  return {fork: parseForkName(wrapper.version), data: wrapper.data};
}

function parseForkName(version: unknown): SignForkName {
  const fork = typeof version === "string" ? version.toLowerCase() : "";
  if (fork === "izar") return "izar";
  if (!Object.hasOwn(ForkSeq, fork)) throw new ApiError(400, `Unknown fork version in sign message: ${show(version)}`);
  return fork as ForkName;
}

/** The message's `version` must be the fork the network is in at the message's slot */
function assertForkAtSlot(
  config: BeaconConfig,
  fork: SignForkName,
  slot: number,
  isPqSlot: (slot: number) => boolean
): void {
  const expected: SignForkName = isPqSlot(slot) ? "izar" : config.getForkName(slot);
  if (expected !== fork) {
    throw new ApiError(400, `Sign message version ${fork} does not match fork ${expected} at slot ${slot}`);
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
