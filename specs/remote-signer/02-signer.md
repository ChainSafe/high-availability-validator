# 02 — Signer

`SignerCore` is a library (D20). It signs, and it enforces slashing protection against a store it is given. It knows nothing about bundles, KMS, TEEs, HTTP, CLIs or how many signers exist.

## Layers

| Layer | Package | Responsibility |
| --- | --- | --- |
| `SignerCore` | `@lodestar/signer` | Key map, sign pipeline, slashing protection (03), history log (03c) |
| Store backends | `@lodestar/signer/stores/*` | One entry point per backend (03). Never imported by `SignerCore`. |
| Application | Any | Obtain secrets, decrypt keys, connect stores, then construct and call `SignerCore` |

Applications:

| Application | How it uses `SignerCore` |
| --- | --- |
| Remote signer (`@chainsafe/remote-signer`) | Loads bundles (04) on a TEE platform (05), puts the Web3Signer API in front (06) |
| Validator client | Imports the module and calls it in-process. No sidecar, no HTTP. |

Rule: `SignerCore` receives everything ready to use. No I/O except through the stores passed in.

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
  // No pubkey field: a pubkey from key storage is not used. SignerCore recomputes it for safety (Keys, below).
}

interface SignRequest {
  pubkey: PubkeyHex;
  type: SignType; // table below
  /** Absent for DEPOSIT and VALIDATOR_REGISTRATION */
  forkInfo?: {fork: phase0.Fork; genesisValidatorsRoot: Root};
  /** Typed object for `type` at the fork of `forkInfo` (lodestar types) */
  data: unknown;
  /** Optional claim from the caller. Checked, never used. */
  signingRoot?: Root;
}

interface SignResponse {
  signature: Uint8Array;
}

interface SignerStatus {
  ready: boolean;
  keyCount: number;
}

interface Signer {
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

  /** The only signing method. Rejects with SignerError. */
  sign(req: SignRequest): Promise<SignResponse>;

  /**
   * Did this key attest with target `epoch`, according to the store (03)?
   * One result per pubkey, same order. Unknown pubkey → rejects KEY_NOT_FOUND.
   */
  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]>;

  /** EIP-3076 (03). Import merges into store records. Export covers the given keys. */
  importInterchange(interchange: Interchange): Promise<void>;
  exportInterchange(pubkeys: PubkeyHex[]): Promise<Interchange>;
}

enum SignerErrorCode {
  BAD_REQUEST = "BAD_REQUEST", // malformed, unsupported type, signing root mismatch, wrong network
  KEY_NOT_FOUND = "KEY_NOT_FOUND",
  SLASHING_REFUSED = "SLASHING_REFUSED",
  STORE_UNAVAILABLE = "STORE_UNAVAILABLE",
  INTERNAL = "INTERNAL",
}

class SignerError extends Error {
  code: SignerErrorCode;
}
```

Per-duty helpers (`signBlock`, `signAttestation`, ...) are wrappers written by the application, not part of `Signer`.

## Construction

```ts
interface SignerCoreOptions {
  network: {genesisValidatorsRoot: Root; genesisTime: number; chainConfig: ChainConfig};
  /** Connected and ready (03). Owned by the application. */
  store: SlashingStore;
  /** Optional (03c). Connected and ready. Owned by the application. */
  history?: {store: HistoryStore; retentionDays: number};
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  logger: Logger;
  metrics?: SignerMetrics;
}

class SignerCore implements Signer {
  /** Verifies the store (03 `meta`) before returning an instance. Rejects on any failure. */
  static init(opts: SignerCoreOptions): Promise<SignerCore>;
  private constructor(opts: SignerCoreOptions);
}
```

- Which store, where it runs, who else writes to it, and its credentials are application concerns. `SignerCore` sees only the `SlashingStore` interface.
- The application creates, connects and closes the stores.
- `SignerCore` holds no configuration about TEEs, high availability or deployment.

## Lifecycle

1. Application builds and connects the stores.
2. `await SignerCore.init(opts)`: read store `meta` (03); must equal `network.genesisValidatorsRoot`, else reject. Start the history flush timer. An instance exists only for a verified store.
3. `addKey` / `removeKey` / `importInterchange` / `sign` / `attested`: any time until `close()`.
4. `close()`: reject new calls with `INTERNAL`, wait for in-flight calls, final history flush, stop timers.
5. Application closes the stores.

## Keys

- Held only in `Map<PubkeyHex, SecretKey>`. Never logged, never serialized, never in errors.
- The public key is always derived in `addKey`, never taken from the caller. Slashing records are keyed by pubkey: a secret registered under a wrong pubkey would sign outside its own record. Cost: one scalar multiplication per key, once.
- Same key added twice → no-op.
- `removeKey` during an in-flight `sign` for that key: the in-flight call completes.
- The remote signer calls `addKey` only at boot and does not expose `addKey` / `removeKey` on its API (README, todos).

## sign() pipeline

Mirrors the Lodestar validator (`validatorStore.ts`, `unstable` @ `b74e8e576d`): domain from own config → signing root → slashing check and insert → sign.

1. Lookup key. Missing → `KEY_NOT_FOUND`.
2. Check `type` (table below). Unsupported → `BAD_REQUEST`.
3. Domain: computed from `network` config with lodestar `BeaconConfig`, using the domain type and signing slot in the table. Never taken from the request. Signing slot in a fork older than the previous fork (D13) → `BAD_REQUEST`.
4. Fork info claim, for types that carry `forkInfo`: `computeDomain(domainType, forkInfo.fork.currentVersion, forkInfo.genesisValidatorsRoot)` must equal the domain of step 3 → else `BAD_REQUEST`. One check covers wrong network and wrong fork for every type.
5. Compute signing root from `data` + domain. If `signingRoot` is present and different → `BAD_REQUEST`.
6. Slot guard (table below). Fails → `BAD_REQUEST`. Slashable types: part of step 7 (03 time bound).
7. If slashable: `slashing.checkAndSet(...)` (03). Refused → `SLASHING_REFUSED`. Store error → `STORE_UNAVAILABLE`.
8. Sign the computed root.
9. If slashable and a new entry was written: append it to the history buffer (03c). Never awaited.
10. Return.

Supported `type` values:

| Type | `data` (lodestar type) | Domain type | Signing slot | `forkInfo` | Slot guard | Slashable |
| --- | --- | --- | --- | --- | --- | --- |
| `BLOCK_V2` | `BeaconBlockHeader` | `DOMAIN_BEACON_PROPOSER` | `slot` | Yes | Not future (03) | Yes |
| `ATTESTATION` | `AttestationData` | `DOMAIN_BEACON_ATTESTER` | First slot of `target.epoch` | Yes | Not future (03) | Yes |
| `AGGREGATION_SLOT` | `{slot}` | `DOMAIN_SELECTION_PROOF` | `slot` | Yes | — | No |
| `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2` | `AggregateAndProof` (fork-dependent) | `DOMAIN_AGGREGATE_AND_PROOF` | `aggregate.data.slot` | Yes | — | No |
| `RANDAO_REVEAL` | `{epoch}` | `DOMAIN_RANDAO` | First slot of `epoch` | Yes | — | No |
| `SYNC_COMMITTEE_MESSAGE` | `{beaconBlockRoot, slot}`; signs `beaconBlockRoot` | `DOMAIN_SYNC_COMMITTEE` | `slot` | Yes | — | No |
| `SYNC_COMMITTEE_SELECTION_PROOF` | `SyncAggregatorSelectionData` | `DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF` | `slot` | Yes | — | No |
| `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF` | `ContributionAndProof` | `DOMAIN_CONTRIBUTION_AND_PROOF` | `contribution.slot` | Yes | — | No |
| `VOLUNTARY_EXIT` | `VoluntaryExit` | `DOMAIN_VOLUNTARY_EXIT` via `getDomainForVoluntaryExit` | First slot of `epoch` | Yes | — | No |
| `VALIDATOR_REGISTRATION` | `ValidatorRegistrationV1` | `DOMAIN_APPLICATION_BUILDER`, genesis fork version, zero root | — | No | — | No |
| `DEPOSIT` | `{pubkey, withdrawalCredentials, amount, genesisForkVersion}` | `DOMAIN_DEPOSIT`, `genesisForkVersion`, zero root | — | No | — | No |
| `EXECUTION_PAYLOAD_ENVELOPE` | `ExecutionPayloadEnvelope` | `DOMAIN_BEACON_BUILDER` | `payload.slotNumber` | Yes | Not future | No |
| `PAYLOAD_ATTESTATION_MESSAGE` | `PayloadAttestationData` | `DOMAIN_PTC_ATTESTER` | `slot` | Yes | Not future | No |
| `PROPOSER_PREFERENCES` | `ProposerPreferences` | `DOMAIN_PROPOSER_PREFERENCES` | `proposalSlot` | Yes | Future only | No |
| `BUILDER_REQUEST_AUTH` | `BuilderRequestAuth`; `data` length 1..`MAX_BUILDER_AUTH_DATA_SIZE` | `DOMAIN_BUILDER_REQUEST_AUTH`, genesis fork version, zero root | — | No | — | No |
| `INCLUSION_LIST` | `InclusionList` | `DOMAIN_INCLUSION_LIST_COMMITTEE` | `slot` | Yes | — | No |

- Domain column: `config.getDomain(signingSlot, domainType)` unless stated. The fork a message is signed under is whatever these lodestar functions return; the signer has no fork rules of its own.
- `forkInfo.fork.epoch` and `previousVersion` are not checked (Lodestar's client sends the message epoch, not the fork epoch).
- `DEPOSIT` is not signed by Lodestar's validator store; domain per the consensus spec.
- `SignerCore` signs any supported type for any caller. Who may request which type (for example, voluntary exits) is the application's access control (06).
- Checks Lodestar makes with duty or beacon-node context (duty slot, committee index, validator index, doppelganger status) belong to the application.

Slot guards for non-slashable types:

| Guard | Refuse if |
| --- | --- |
| Not future | `startTimeMs(slot) > now + FUTURE_TOLERANCE_MS` |
| Future only | `startTimeMs(slot) <= now - FUTURE_TOLERANCE_MS` |

`now` for these guards: latest store time sample + monotonic time elapsed since it. Every store read gives a sample (03); `init()` gives the first. Sample older than `TIME_SAMPLE_MAX_AGE_MS` (60000) → read `meta` to refresh; failure → `STORE_UNAVAILABLE`. Slashable types always use a fresh sample (03).

Types, domains and signing-root computation reuse `@lodestar/types`, `@lodestar/config`, `@lodestar/state-transition`.
