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
  POLICY_REFUSED = "POLICY_REFUSED", // Q1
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
  /** Q1 */
  policy: SignerPolicy;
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
- Persistence of the key set across restarts is the application's job.
- The remote signer calls `addKey` only at boot and does not expose `addKey` / `removeKey` on its API (README, non-goals).

## sign() pipeline

1. Lookup key. Missing → `KEY_NOT_FOUND`.
2. Check `type`. Unsupported → `BAD_REQUEST`. `forkInfo.fork.currentVersion` not the current or previous fork (D13) → `BAD_REQUEST`.
3. `forkInfo.genesisValidatorsRoot` must equal `network.genesisValidatorsRoot` → else `BAD_REQUEST`.
4. Compute signing root from `data` + `forkInfo`. If `signingRoot` is present and different → `BAD_REQUEST`.
5. Policy check (Q1).
6. If slashable: `slashing.checkAndSet(...)` (03). Refused → `SLASHING_REFUSED`. Store error → `STORE_UNAVAILABLE`.
7. Sign the computed root.
8. If slashable and a new entry was written: append it to the history buffer (03c). Never awaited.
9. Return.

Supported `type` values:

| Type | `data` (lodestar type) | Slashable |
| --- | --- | --- |
| `BLOCK_V2` | `BeaconBlockHeader` | Yes |
| `ATTESTATION` | `AttestationData` | Yes |
| `AGGREGATION_SLOT` | `Slot` | No |
| `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2` | `AggregateAndProof` (fork-dependent) | No |
| `RANDAO_REVEAL` | `Epoch` | No |
| `SYNC_COMMITTEE_MESSAGE` | `{beaconBlockRoot: Root, slot: Slot}` | No |
| `SYNC_COMMITTEE_SELECTION_PROOF` | `SyncAggregatorSelectionData` | No |
| `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF` | `ContributionAndProof` | No |
| `VALIDATOR_REGISTRATION` | `ValidatorRegistrationV1` | No (policy, Q1) |
| `VOLUNTARY_EXIT` | `VoluntaryExit` | No (policy, Q1) |
| `DEPOSIT` | `{depositMessage: DepositMessage, genesisForkVersion: Version}` | No |

Types, domains and signing-root computation reuse `@lodestar/types`, `@lodestar/config`, `@lodestar/state-transition`.
