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
  /** Web3Signer `/api/v1/eth2/sign` request body, parsed JSON, unmodified */
  body: Web3SignerSignBody;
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
  logger: Logger;
}

interface HostConfig {
  /** Untrusted. Location hints only. */
  bundleUris: string[];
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
2. Parse `body.type`. Unsupported → `BAD_REQUEST`.
3. `body.fork_info.genesis_validators_root` must equal bundle network value → else `BAD_REQUEST`.
4. Compute `signingRoot` from the typed payload + `fork_info`. Never trust `body.signingRoot`; if present and different → `BAD_REQUEST`.
5. Policy check (Q1).
6. If slashable: `slashing.checkAndSet(...)` (03). Refused → `SLASHING_REFUSED`. Store error → `STORE_UNAVAILABLE`.
7. Sign `signingRoot`. Return.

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

Transport: one persistent `Channel` (duplex byte stream), host connects, core listens.

Frame: `u32 big-endian length` + UTF-8 JSON. Max frame 16 MiB.

```ts
type RpcRequest = {id: number; method: "init" | "status" | "publicKeys" | "sign" | "stop"; params: unknown};
type RpcResponse = {id: number; result: unknown} | {id: number; error: {code: SignerErrorCode; message: string}};
```

- Concurrent requests multiplexed by `id`.
- `Uint8Array` encoded as 0x-hex strings.
- `init` params = `HostConfig`; maps to `SignerCore.start()`. Called exactly once.
- Channel close: host fails all pending requests with `INTERNAL`, reports not ready, exits (supervisor restarts).
- Core validates every field of every request. Unknown method → error.
