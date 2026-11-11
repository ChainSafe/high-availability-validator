# 02 — Signer

One interface. The API server (06) and the HA validator depend only on `Signer`.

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

interface SignRequest {
  pubkey: PubkeyHex;
  type: SignType; // table below
  /** Absent for DEPOSIT and VALIDATOR_REGISTRATION */
  forkInfo?: {fork: phase0.Fork; genesisValidatorsRoot: Root};
  /** Typed object for `type` at the fork of `forkInfo` (lodestar types) */
  data: unknown;
  /** Optional claim from the client. Checked, never used. */
  signingRoot?: Root;
}

interface SignResponse {
  signature: Uint8Array;
}

interface SignerStatus {
  ready: boolean;
  keyCount: number;
  tee: string; // "none" | "nitro" | ...
}

interface Signer {
  /** Boot. Resolves when keys are loaded and store is verified. Rejects on any failure. */
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<SignerStatus>;
  publicKeys(): Promise<PublicKeyInfo[]>;
  /** Rejects with SignerError */
  sign(req: SignRequest): Promise<SignResponse>;
  /**
   * Did this key attest with target `epoch`, according to the shared store (03)?
   * One result per pubkey, same order. Unknown pubkey → rejects KEY_NOT_FOUND.
   */
  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]>;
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

## Implementations

| Class | Where | Description |
| --- | --- | --- |
| `SignerCore` | Remote signer process (any `--tee`), or embedded in the HA validator | The real implementation. All security logic. |
| `HttpSigner` | HA validator (later) | Web3Signer API client for a remote signer |

`SignerCore` is identical on every platform. Platform differences live in `TeePlatform` (05) and `KeyRelease` (04).

## SignerCore dependencies

All injected. `SignerCore` imports no TEE- or cloud-specific code directly.

```ts
interface SignerCoreModules {
  platform: TeePlatform; // 05: listen(), dial(), attest()
  secretSource: SecretSource; // 04
  keyRelease: KeyRelease; // 04
  storeFactory: (cfg: StoreConfig, platform: TeePlatform) => SlashingStore; // 03
  historyFactory: (cfg: StoreConfig, platform: TeePlatform) => HistoryStore; // 03c
  logger: Logger;
}

interface LaunchConfig {
  /** Untrusted (CLI flags, 06). Location hints and non-safety options only. */
  tee: string;
  bundleUris: string[];
  /** Nitro: bundle bytes for file:// URIs, read by the forwarder (05) */
  files: {uri: string; bytes: Uint8Array}[];
  api: {host: string; port: number};
  metrics: {enabled: boolean; port: number};
  logLevel: string;
  /** 03c */
  history: {enabled: boolean; retentionDays: number};
}
```

Everything security-relevant (network, store config, policy, API TLS) is read from the decrypted bundle (04).

## start()

1. For each `bundleUri`: `secretSource.fetch` → `keyRelease.unwrap` → decrypt → merge.
2. Load keys into `Map<PubkeyHex, SecretKey>`. Duplicate pubkey across bundles: fail.
3. Build store from bundle `store` config. `store.init()`.
4. Verify store `meta` (03). Mismatch: fail.
5. Apply interchange import if present (Q3).
6. Ready.

## sign() pipeline

1. Lookup key. Missing → `KEY_NOT_FOUND`.
2. Check `type`. Unsupported → `BAD_REQUEST`. `forkInfo.fork.currentVersion` not the current or previous fork (D13) → `BAD_REQUEST`.
3. `forkInfo.genesisValidatorsRoot` must equal bundle network value → else `BAD_REQUEST`.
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
