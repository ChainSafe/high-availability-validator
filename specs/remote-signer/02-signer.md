# 02 — Signer

`Signer` is a library (D20). It signs, and it enforces slashing protection against a store it is given. It knows nothing about bundles, KMS, TEEs, HTTP, CLIs or how many signers exist.

## Layers

| Layer | Package | Responsibility |
| --- | --- | --- |
| `Signer` | `@lodestar/signer` | Key map, sign pipeline, slashing protection (03), history log (03c) |
| Store backends | `@lodestar/signer/slashingStore/stores/*`, `@lodestar/signer/historyStore/stores/*` | One entry point per backend (03, 03c). Never imported by `Signer`. |
| Application | Any | Obtain secrets, decrypt keys, connect stores, then construct and call `Signer` |

Applications:

| Application | How it uses `Signer` |
| --- | --- |
| Remote signer (`@chainsafe/remote-signer`) | Loads bundles (04) on a TEE platform (05), puts the Web3Signer API in front (06) |
| Validator client | Imports the module and calls it in-process. No sidecar, no HTTP. |

Rule: `Signer` receives everything ready to use. No I/O except through the stores passed in.

## Interface

```ts
type PubkeyHex = string; // 0x-prefixed, lowercase

enum KeyScheme {
  bls12381 = "bls12381",
  // post-quantum schemes added later
}

interface PublicKeyInfo {
  pubkey: PubkeyHex;
  scheme: KeyScheme;
}

/** Decrypted key. Keystore decryption is the application's job. */
interface KeyMaterial {
  scheme: KeyScheme;
  secretKey: Uint8Array;
  // No pubkey field: a pubkey from key storage is not used. Signer recomputes it for safety (Keys, below).
}

/**
 * Claims from the caller, as in the Web3Signer API: `fork_info` required where that API requires it,
 * `signingRoot` always optional. Checked, never used to build the signature.
 */
interface ForkInfo {
  fork: phase0.Fork;
  genesisValidatorsRoot: Root;
}

type Signature = Uint8Array;

interface SignerStatus {
  ready: boolean;
  keyCount: number;
}

class Signer {
  /** Reject new calls, final history flush, stop timers. Does not close the stores. */
  close(): Promise<void>;
  status(): SignerStatus;

  /**
   * Derives the public key from the secret.
   * Idempotent for an identical key. Copies the secret; caller zeroes its buffer.
   */
  addKey(key: KeyMaterial): PublicKeyInfo;
  /** Removes the key from memory. Store records are kept. Returns false if unknown. */
  removeKey(pubkey: PubkeyHex): boolean;
  publicKeys(): PublicKeyInfo[];

  // One method per message type. All reject with SignerError. Flows and details: "Signing" below.

  // Slashable
  signBlock(pubkey: PubkeyHex, header: phase0.BeaconBlockHeader, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signAttestation(pubkey: PubkeyHex, data: phase0.AttestationData, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;

  // Guarded
  signExecutionPayloadEnvelope(pubkey: PubkeyHex, envelope: gloas.ExecutionPayloadEnvelope, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signPayloadAttestation(pubkey: PubkeyHex, data: gloas.PayloadAttestationData, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signProposerPreferences(pubkey: PubkeyHex, preferences: gloas.ProposerPreferences, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;

  // Standard
  signAggregationSlot(pubkey: PubkeyHex, slot: Slot, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signAggregateAndProof(pubkey: PubkeyHex, aggregateAndProof: AggregateAndProof, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signRandaoReveal(pubkey: PubkeyHex, epoch: Epoch, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signSyncCommitteeMessage(pubkey: PubkeyHex, slot: Slot, beaconBlockRoot: Root, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signSyncCommitteeSelectionProof(pubkey: PubkeyHex, data: altair.SyncAggregatorSelectionData, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signContributionAndProof(pubkey: PubkeyHex, contributionAndProof: altair.ContributionAndProof, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signInclusionList(pubkey: PubkeyHex, inclusionList: heze.InclusionList, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;

  // Exit
  signVoluntaryExit(pubkey: PubkeyHex, exit: phase0.VoluntaryExit, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;

  // Fixed domain
  signValidatorRegistration(pubkey: PubkeyHex, registration: bellatrix.ValidatorRegistrationV1, signingRoot?: Root): Promise<Signature>;
  signBuilderRequestAuth(pubkey: PubkeyHex, auth: gloas.BuilderRequestAuth, signingRoot?: Root): Promise<Signature>;
  signDeposit(pubkey: PubkeyHex, message: phase0.DepositMessage, genesisForkVersion: Version, signingRoot?: Root): Promise<Signature>;

  /**
   * Did this key attest with target `epoch`, according to the store (03)?
   * One result per pubkey, same order. Unknown pubkey → rejects KEY_NOT_FOUND.
   */
  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]>;
}

enum SignerErrorCode {
  BAD_REQUEST = "BAD_REQUEST", // invalid data, fork info or signing root mismatch, slot guard
  KEY_NOT_FOUND = "KEY_NOT_FOUND",
  /** A slashing rule refused the message */
  SIGNING_REFUSED = "SIGNING_REFUSED",
  /** Slashable message whose slot / target epoch has not started (03 time bound) */
  EARLY_SIGNING_ATTEMPT = "EARLY_SIGNING_ATTEMPT",
  BOOT_FLOOR_REFUSED = "BOOT_FLOOR_REFUSED",
  STORE_UNAVAILABLE = "STORE_UNAVAILABLE",
  TIME_UNAVAILABLE = "TIME_UNAVAILABLE",
  /** Store rollback detected (03 in-memory floor), or a stored record that fails to parse or breaks its invariants */
  STORE_CORRUPTED = "STORE_CORRUPTED",
  INTERNAL = "INTERNAL",
}

// Structured like LodestarError: `type` = code + metadata. Subclasses: TimeoutError (STORE_UNAVAILABLE), RecordDecodeError (STORE_CORRUPTED).
class SignerError<T extends {code: SignerErrorCode} = {code: SignerErrorCode}> extends Error {
  type: T;
  code: SignerErrorCode; // type.code
  getMetadata(): Record<string, string | number | null>;
}
```

There is no generic `sign(type, data)`. Mapping the Web3Signer `type` field to a method is the API server's job (06).

## Construction

```ts
interface SignerOptions {
  network: {genesisValidatorsRoot: Root; genesisTime: number; chainConfig: ChainConfig};
  /** Connected and ready (03). Owned by the application. */
  store: ISlashingStore;
  /** Optional (03c). Connected and ready. Owned by the application. */
  history?: {store: IHistoryStore; retentionDays: number};
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  /** Ready synchronous clock, the only time authority. Owned by the application: start before init, close after the signer. Required, no default. */
  clock: Clock;
  logger: Logger;
  metrics?: SignerMetrics;
}

class Signer {
  /** Verifies the store (03 `meta`) before returning an instance. Rejects on any failure. */
  static init(opts: SignerOptions): Promise<Signer>;
  private constructor(opts: SignerOptions);
}
```

- Which store, where it runs, who else writes to it, and its credentials are application concerns. `Signer` sees only the `ISlashingStore` interface.
- The application creates, connects and closes the stores.
- `Signer` holds no configuration about TEEs, high availability or deployment.
- `Signer` does not know where time comes from. The application selects the `Clock` per platform (08).

## Lifecycle

1. Application builds and connects the stores and creates the clock for its platform (08) and starts it, where it has a `start()`.
2. `await Signer.init(opts)`: read store `meta` (03); must equal `network.genesisValidatorsRoot`, else reject. Check that `clock.nowIntervalMs()` is available synchronously. Start the history flush timer. An instance exists only for a verified store and a usable clock.
3. `addKey` / `removeKey` / `sign*` / `attested`: any time until `close()`.
4. `close()`: reject new calls with `INTERNAL`, wait for in-flight calls, final history flush, stop owned timers. The clock remains application-owned.
5. Application closes the clock after all its consumers stop, then its transports and the stores.

`status().ready` is false when closed or when the clock cannot supply a valid interval. Checking status performs no network I/O.

## Keys

- Held only in `Map<PubkeyHex, SecretKey>`. Never logged, never serialized, never in errors.
- The public key is always derived in `addKey`, never taken from the caller. Slashing records are keyed by pubkey: a secret registered under a wrong pubkey would sign outside its own record. Cost: one scalar multiplication per key, once.
- Same key added twice → no-op.
- `removeKey` during an in-flight `sign*` call for that key: the in-flight call completes.
- The remote signer calls `addKey` only at boot and does not expose `addKey` / `removeKey` on its API (README, todos).

## Signing

Mirrors the Lodestar validator (`validatorStore.ts`, `unstable` @ `b74e8e576d`).

Every method uses exactly one of five flows. Each flow is listed in full. First failure ends the request.

### Flow: Slashable

Methods: `signBlock`, `signAttestation`.

1. Look up the key. Missing → `KEY_NOT_FOUND`.
2. Compute the domain: `config.getDomain(signingSlot, domainType)`.
3. Check `forkInfo` against the domain (below). Mismatch → `BAD_REQUEST`.
4. Compute the signing root from the message + domain. `signingRoot` present and different → `BAD_REQUEST`.
5. `{wrote} = slashing.checkAndSet(...)` (03): time bound, immutable boot floor, slashing rules, store write. Boot floor fails → `BOOT_FLOOR_REFUSED`. Time bound fails → `EARLY_SIGNING_ATTEMPT`. Rule refuses → `SIGNING_REFUSED`. Store error → `STORE_UNAVAILABLE`. Rollback detected or invalid record → `STORE_CORRUPTED`.
6. Sign the signing root.
7. If `wrote`: append the entry to the history buffer (03c). Never awaited; a history failure never fails the request.
8. Return the signature.

### Flow: Guarded

Methods: `signExecutionPayloadEnvelope`, `signPayloadAttestation`, `signProposerPreferences`.

1. Look up the key. Missing → `KEY_NOT_FOUND`.
2. Compute the domain: `config.getDomain(signingSlot, domainType)`.
3. Check `forkInfo` against the domain (below). Mismatch → `BAD_REQUEST`.
4. Compute the signing root from the message + domain. `signingRoot` present and different → `BAD_REQUEST`.
5. Slot guard for the type (below). Fails → `BAD_REQUEST`.
6. Sign the signing root.
7. Return the signature.

### Flow: Standard

Methods: `signAggregationSlot`, `signAggregateAndProof`, `signRandaoReveal`, `signSyncCommitteeMessage`, `signSyncCommitteeSelectionProof`, `signContributionAndProof`, `signInclusionList`.

1. Look up the key. Missing → `KEY_NOT_FOUND`.
2. Compute the domain: `config.getDomain(signingSlot, domainType)`.
3. Check `forkInfo` against the domain (below). Mismatch → `BAD_REQUEST`.
4. Compute the signing root from the message + domain. `signingRoot` present and different → `BAD_REQUEST`.
5. Sign the signing root.
6. Return the signature.

### Flow: Exit

Methods: `signVoluntaryExit`.

1. Look up the key. Missing → `KEY_NOT_FOUND`.
2. Compute the domain: `config.getDomainForVoluntaryExit(signingSlot)`.
3. Check `forkInfo` against the domain (below). Mismatch → `BAD_REQUEST`.
4. Compute the signing root from the message + domain. `signingRoot` present and different → `BAD_REQUEST`.
5. Sign the signing root.
6. Return the signature.

### Flow: Fixed domain

Methods: `signValidatorRegistration`, `signBuilderRequestAuth`, `signDeposit`.

1. Look up the key. Missing → `KEY_NOT_FOUND`.
2. `signBuilderRequestAuth` only: `auth.data` length must be 1..`MAX_BUILDER_AUTH_DATA_SIZE`, else `BAD_REQUEST`.
3. Compute the domain: `computeDomain(domainType, forkVersion, zero root)`. These methods take no `forkInfo`.
4. Compute the signing root from the message + domain. `signingRoot` present and different → `BAD_REQUEST`.
5. Sign the signing root.
6. Return the signature.

### Methods

| Method | Web3Signer `type` | Flow | Domain type | Signing slot | Flow parameter |
| --- | --- | --- | --- | --- | --- |
| `signBlock` | `BLOCK_V2` | Slashable | `DOMAIN_BEACON_PROPOSER` | `header.slot` | Block rules (03) |
| `signAttestation` | `ATTESTATION` | Slashable | `DOMAIN_BEACON_ATTESTER` | First slot of `data.target.epoch` | Attestation rules (03) |
| `signExecutionPayloadEnvelope` | `EXECUTION_PAYLOAD_ENVELOPE` | Guarded | `DOMAIN_BEACON_BUILDER` | `envelope.payload.slotNumber` | Guard: not future |
| `signPayloadAttestation` | `PAYLOAD_ATTESTATION_MESSAGE` | Guarded | `DOMAIN_PTC_ATTESTER` | `data.slot` | Guard: not future |
| `signProposerPreferences` | `PROPOSER_PREFERENCES` | Guarded | `DOMAIN_PROPOSER_PREFERENCES` | `preferences.proposalSlot` | Guard: future only |
| `signAggregationSlot` | `AGGREGATION_SLOT` | Standard | `DOMAIN_SELECTION_PROOF` | `slot` | — |
| `signAggregateAndProof` | `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2` | Standard | `DOMAIN_AGGREGATE_AND_PROOF` | `aggregateAndProof.aggregate.data.slot` | SSZ type from the fork at the signing slot |
| `signRandaoReveal` | `RANDAO_REVEAL` | Standard | `DOMAIN_RANDAO` | First slot of `epoch` | — |
| `signSyncCommitteeMessage` | `SYNC_COMMITTEE_MESSAGE` | Standard | `DOMAIN_SYNC_COMMITTEE` | `slot` | Signs `beaconBlockRoot` |
| `signSyncCommitteeSelectionProof` | `SYNC_COMMITTEE_SELECTION_PROOF` | Standard | `DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF` | `data.slot` | — |
| `signContributionAndProof` | `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF` | Standard | `DOMAIN_CONTRIBUTION_AND_PROOF` | `contributionAndProof.contribution.slot` | — |
| `signInclusionList` | `INCLUSION_LIST` | Standard | `DOMAIN_INCLUSION_LIST_COMMITTEE` | `inclusionList.slot` | — |
| `signVoluntaryExit` | `VOLUNTARY_EXIT` | Exit | `DOMAIN_VOLUNTARY_EXIT` | First slot of `exit.epoch` | — |
| `signValidatorRegistration` | `VALIDATOR_REGISTRATION` | Fixed domain | `DOMAIN_APPLICATION_BUILDER` | — | Fork version: genesis |
| `signBuilderRequestAuth` | `BUILDER_REQUEST_AUTH` | Fixed domain | `DOMAIN_BUILDER_REQUEST_AUTH` | — | Fork version: genesis |
| `signDeposit` | `DEPOSIT` | Fixed domain | `DOMAIN_DEPOSIT` | — | Fork version: `genesisForkVersion` argument |

### Shared definitions

`forkInfo` check (Slashable, Guarded, Standard, Exit):

- Required argument, as `fork_info` is required for these types in the Web3Signer API. Fixed-domain methods have no `forkInfo`, as in that API.
- `computeDomain(domainType, forkInfo.fork.currentVersion, forkInfo.genesisValidatorsRoot)` must equal the domain the signer computed.
- Rejects a request made for another network or another fork. Nothing in the request selects the fork; the signer's `network` config does.
- `forkInfo.fork.epoch` and `previousVersion` are not checked (Lodestar's client sends the message epoch, not the fork epoch).

`signingRoot` (all flows): optional, as in the Web3Signer API. Present → must equal the computed signing root.

Fork range (flows with a signing slot): signing slot in a fork older than the previous fork (D13) → `BAD_REQUEST`. Current fork = the fork active at the midpoint of `clock.nowIntervalMs()`. All reads are synchronous. An unavailable interval → the clock's error (`TIME_UNAVAILABLE`, or `STORE_UNAVAILABLE` from a `StoreClock`); only the clock itself can restore it.

Slot guards (Guarded):

| Guard | Refuse if |
| --- | --- |
| Not future | `startTimeMs(slot) > now + FUTURE_TOLERANCE_MS` |
| Future only | `slot <= currentSlot`, where `currentSlot` = the slot containing `now`. No tolerance: the current slot is always refused, as in Lodestar (`proposalSlot <= currentSlot`). |

`now` for slot guards: synchronous `clock.nowIntervalMs()` (08), validated as finite, ordered, nonnegative Unix milliseconds, width <= 2000 ms. Not future uses its lower endpoint and Future only uses its upper endpoint. A `SignerError` is passed on; `ClockUnavailableError` or a malformed interval maps to `TIME_UNAVAILABLE`; other errors → `INTERNAL`. The Slashable flow reads the lower endpoint synchronously inside every CAS attempt, before writing (03). Store time is not a signing input, except through a `StoreClock`.

| Clock | Platform | `nowIntervalMs()` | `estimateNowMs()` |
| --- | --- | --- | --- |
| `SystemClock` | Trusted host, no TEE | `Date.now()`, zero width. No startup, no I/O. | `Date.now()` |
| `StoreClock` | Single-source compatibility | Zero width at the latest store time sample + monotonic time elapsed since it. Every signer store read gives a sample (03); `init()` gives the first. After `start()`, background polling verifies `meta` every 30 s. An expired sample (default 60 s) fails immediately with `STORE_UNAVAILABLE`; a failed refresh preserves its error until a successful refresh. | Latest sample + elapsed, any age; null after a failed refresh or close |
| `QuorumClock` | Untrusted host (TEE) | Authenticated-source interval with radius <= 1000 ms. Never queries sources on a read. | Midpoint while usable, otherwise null |

`nowMs()` is the midpoint of `nowIntervalMs()`. A zero-width interval is an assertion of trust by the application, not a measurement: neither `SystemClock` nor `StoreClock` makes a ±1 s accuracy claim. `StoreClock` publishes a refresh sample only after successful metadata validation. Its former `trustElapsed: false` option is rejected: synchronous reads require elapsed-time extrapolation. `QuorumClock` requires application-supplied authenticated source adapters and an elapsed counter accepted by the platform policy; Nitro accepts its counter under the [provider trust decision](./08-clock.md#nitro-elapsed-time-decision). Its lifecycle, implementation and conditional guarantee are specified in 08.

### Notes

- `signDeposit` has no counterpart in Lodestar's validator store; domain per the consensus spec.
- `INCLUSION_LIST` is not in the Web3Signer spec yet; `forkInfo` is required for it because Lodestar's client sends it.
- `Signer` signs for any caller. Who may call which method (for example, `signVoluntaryExit`) is the application's access control (06).
- Checks Lodestar makes with duty or beacon-node context (duty slot, committee index, validator index, doppelganger status) belong to the application.
- Types, domains and signing-root computation reuse `@lodestar/types`, `@lodestar/config`, `@lodestar/state-transition`.
