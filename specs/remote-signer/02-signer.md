# 02 — Signer

One interface, several flavors. Host code and the HA validator depend only on `Signer`.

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

## Flavors

| Class | Where | Description |
| --- | --- | --- |
| `SignerCore` | In TEE, or in-process | The real implementation. All security logic. |
| `RpcSigner` | Host | Forwards every method over a `Channel` to a `SignerCore` behind an `RpcServer`. |

Composition:

| Mode | Host holds | Core location |
| --- | --- | --- |
| `--tee none` | `SignerCore` | Same process |
| `--tee mock` | `RpcSigner` | Child process, unix socket. Exercises RPC + proxy path without a TEE. |
| `--tee nitro` | `RpcSigner` | Nitro enclave, vsock |
| HA validator, embedded | `SignerCore` | Validator process |

`RpcSigner` is TEE-agnostic. TEE differences live in the TEE backend (05), not in signer classes.

## SignerCore dependencies

All injected. Core imports no TEE- or cloud-specific code directly.

```ts
interface SignerCoreModules {
  platform: TeePlatform; // 05: dial(), attest()
  secretSource: SecretSource; // 04
  keyRelease: KeyRelease; // 04
  storeFactory: (cfg: StoreConfig, platform: TeePlatform) => SlashingStore; // 03
  historyFactory: (cfg: StoreConfig, platform: TeePlatform) => HistoryStore; // 03c
  logger: Logger;
}

interface HostConfig {
  /** Untrusted. Location hints and non-safety options only. */
  bundleUris: string[];
  /** 03c */
  history: {enabled: boolean; retentionDays: number};
}
```

Everything security-relevant (network, store config, policy) is read from the decrypted bundle (04).

## start()

1. For each `bundleUri`: `secretSource.fetch` → `keyRelease.unwrap` → decrypt → merge.
2. Load keys into `Map<PubkeyHex, SecretKey>`. Duplicate pubkey across bundles: fail.
3. Build store from bundle `store` config. `store.init()`.
4. Verify store `meta` (03). Mismatch: fail.
5. Apply interchange import if present (Q3).
6. Ready.

## sign() pipeline

1. Lookup key. Missing → `KEY_NOT_FOUND`.
2. Check `type`. Unsupported → `BAD_REQUEST`.
3. `forkInfo.genesisValidatorsRoot` must equal bundle network value → else `BAD_REQUEST`.
4. Compute signing root from `data` + `forkInfo`. If `signingRoot` is present and different → `BAD_REQUEST`.
5. Policy check (Q1).
6. If slashable: `slashing.checkAndSet(...)` (03). Refused → `SLASHING_REFUSED`. Store error → `STORE_UNAVAILABLE`.
7. Sign the computed root.
8. If slashable and a new entry was written: append it to the history buffer (03c). Never awaited.
9. Return.

Supported `type` values:

| Type | Slashable |
| --- | --- |
| `BLOCK_V2` | Yes |
| `ATTESTATION` | Yes |
| `AGGREGATION_SLOT`, `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2` | No |
| `RANDAO_REVEAL` | No |
| `SYNC_COMMITTEE_MESSAGE`, `SYNC_COMMITTEE_SELECTION_PROOF`, `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF` | No |
| `VALIDATOR_REGISTRATION` | No (policy, Q1) |
| `VOLUNTARY_EXIT` | No (policy, Q1) |
| `DEPOSIT` | No |

Types, domains and signing-root computation reuse `@lodestar/types`, `@lodestar/config`, `@lodestar/state-transition`.

## RPC

Binary, SSZ. No JSON crosses the trust boundary.

Transport: one persistent `Channel` (duplex byte stream), host connects, core listens.

Frame: `u32 big-endian length` + SSZ-serialized `RpcFrame`. Max frame 1 MiB.

```ts
// uses @chainsafe/ssz
const RpcFrame = new ContainerType({
  id: UintNum64, // request id; 0 for notifications
  kind: UintNum8, // FrameKind
  code: UintNum8, // Method (request, notification) | Status (response)
  payload: new ByteListType(1_048_576), // SSZ of the type in the tables below
});

enum FrameKind {request = 0, response = 1, notification = 2}
enum Method {init = 0, status = 1, publicKeys = 2, sign = 3, stop = 4, log = 5, attested = 6}
enum Status {ok = 0, badRequest = 1, keyNotFound = 2, slashingRefused = 3, policyRefused = 4, storeUnavailable = 5, internal = 6}
```

| Method | Request payload | Response payload (`Status.ok`) |
| --- | --- | --- |
| `init` | `InitRequest {rpcVersion: uint16, bundleUris: List[ByteList[2048], 16], historyEnabled: boolean, historyRetentionDays: uint32}` | empty |
| `status` | empty | `StatusResponse {ready: boolean, keyCount: uint32, tee: ByteList[32]}` |
| `publicKeys` | empty | `List[PublicKeyEntry {scheme: uint8, pubkey: ByteList[4096]}, 4096]` |
| `sign` | `SignRequestSsz` | `ByteList[65536]` (signature) |
| `stop` | empty | empty |
| `attested` | `AttestedRequest {epoch: uint64, pubkeys: List[ByteList[4096], 4096]}` | `List[uint8, 4096]` (`AttestedStatus`) |
| `log` (notification, core → host) | `LogEntry {level: uint8, message: ByteList[4096]}` | — |

Response with `code != ok`: payload = UTF-8 error message, `ByteList[1024]`.

```ts
const SignRequestSsz = new ContainerType({
  pubkey: new ByteListType(4096),
  type: UintNum8, // SignType
  hasForkInfo: BooleanType,
  fork: ssz.phase0.Fork, // zeroed if !hasForkInfo
  genesisValidatorsRoot: Root, // zeroed if !hasForkInfo
  hasSigningRoot: BooleanType,
  signingRoot: Root, // zeroed if !hasSigningRoot
  data: new ByteListType(1_048_576), // SSZ of the lodestar type for (type, fork)
});
```

`data` schema per `type` (fork-dependent types resolved from `fork.currentVersion` via the bundle network config):

| `SignType` | `data` SSZ type |
| --- | --- |
| `BLOCK_V2` | `BeaconBlockHeader` |
| `ATTESTATION` | `AttestationData` |
| `AGGREGATION_SLOT` | `Slot` |
| `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2` | `AggregateAndProof` (fork-dependent) |
| `RANDAO_REVEAL` | `Epoch` |
| `SYNC_COMMITTEE_MESSAGE` | `{beaconBlockRoot: Root, slot: Slot}` |
| `SYNC_COMMITTEE_SELECTION_PROOF` | `SyncAggregatorSelectionData` |
| `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF` | `ContributionAndProof` |
| `VALIDATOR_REGISTRATION` | `ValidatorRegistrationV1` |
| `VOLUNTARY_EXIT` | `VoluntaryExit` |
| `DEPOSIT` | `{depositMessage: DepositMessage, genesisForkVersion: Version}` |

Rules:

- Concurrent requests multiplexed by `id`. Response echoes request `id`.
- Byte fields are length-capped lists so the scheme is not BLS-specific (D12).
- `init` maps to `SignerCore.start()`. Called exactly once.
- Channel close: host fails all pending requests with `INTERNAL`, reports not ready, exits (supervisor restarts).
- Core rejects any frame that fails SSZ deserialization, has an unknown `kind` / `code`, or trailing bytes → `badRequest`.
- Forks supported: current and previous only (D13). Any other `fork.currentVersion` → `badRequest`.
- Host and core must run the same `RPC_VERSION` (currently `1`). Mismatch → `init` fails with `badRequest`. No cross-version compatibility: the host launches a specific core image.
