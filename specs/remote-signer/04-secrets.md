# 04 — Secrets

Remote signer only. `Signer` (02) never sees a bundle; the remote signer decrypts it and passes keys, config and stores in.

Without a TEE the signer can also run in plaintext mode: keystores and settings from files and flags, no bundle (06). Everything below is the bundle path.

All secrets live in an encrypted **bundle**. Stored anywhere. Decryptable only by the remote signer process.

## Envelope

- Bundle payload encrypted with a random 256-bit data key, AES-256-GCM.
- Data key encrypted by KMS (or a dev passphrase).
- One KMS call per bundle at boot, regardless of key count.

## Bundle file

```json
{
  "version": 1,
  "keyRelease": {"type": "aws-kms", "keyId": "arn:aws:kms:...", "region": "us-east-1"},
  "encryptedDataKey": "<base64>",
  "nonce": "<base64, 12 bytes>",
  "ciphertext": "<base64, AES-256-GCM(payload) || tag>"
}
```

AAD = UTF-8 of `{"version":1}`. The header is untrusted: tampering only causes decryption failure or use of a key the attacker already controls.

## Payload (plaintext, JSON)

```json
{
  "network": {"genesisValidatorsRoot": "0x..", "genesisTime": 1606824023, "chainConfig": "mainnet"},
  "store": {"type": "postgres", "...": "backend-specific, includes endpoint and credentials"},
  "api": {
    "tls": {"cert": "<PEM chain>", "key": "<PEM>"},
    "auth": {"signing": ["<sha256 hex of token>"], "admin": ["<sha256 hex of token>"]}
  },
  "keys": [
    {"scheme": "bls12381", "secretKey": "0x.."},
    {"scheme": "bls12381", "keystore": {"...": "EIP-2335"}, "password": "..."}
  ],
  "interchange": null
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `network` | Yes | Must match store `meta` and every request's `fork_info`. `chainConfig` = lodestar network name or inline chain config; with `genesisTime` it gives fork versions and slot / epoch start times (03 time bound). |
| `store` | Yes | Type + config + credentials (D4). Schema per backend. Built so far: `{"type": "memory"}`, `{"type": "file", "dir": ".."}` (slashing records in `<dir>/slashing`, history in `<dir>/history`). |
| `api` | In a TEE | `tls`: API server certificate + key. `auth`: SHA-256 of each accepted bearer token per role; a role may be absent or empty (06). Rotation = new bundle + restart. |
| `keys` | Yes | Raw key or keystore + password (Q6) |
| `interchange` | No | EIP-3076 object (Q3). Not built: a non-null value refuses to start. |

Unknown fields anywhere in the payload refuse to start.

Multiple bundles allowed (Secrets Manager caps a secret at 64 KiB). Every payload field is optional in a single bundle. Across all bundles:

- `keys` are merged.
- Network and store appear at least once and agree wherever repeated.
- `api.tls`, `api.auth.signing`, and `api.auth.admin` merge independently; repeated values must agree. Conflicting authorization lists fail rather than expanding access.

Typical split: one or more key bundles + separate TLS and authorization bundles holding the relevant `api` subfields (below). Rotating the certificate then never touches validator keys.

## Interfaces

```ts
interface SecretSource {
  /** Returns raw bundle file bytes. Dispatch on URI scheme. */
  fetch(uri: string): Promise<Uint8Array>;
}

interface KeyRelease {
  type: string;
  /** Evidence formats (05) this release accepts. Empty = no attestation. */
  evidenceFormats: string[];
  /** Returns plaintext data key */
  unwrap(header: BundleHeader["keyRelease"], encryptedDataKey: Uint8Array): Promise<Uint8Array>;
  /** Tooling only (bundle creation), never called by the signer */
  wrap?(header: BundleHeader["keyRelease"], dataKey: Uint8Array): Promise<Uint8Array>;
}
```

## Secret sources

| Scheme | Source |
| --- | --- |
| `file://` | Local file. Nitro (no disk): forwarder reads it and sends the bytes in the launch config (05). |
| `s3://bucket/key` | S3 (planned; not implemented) |
| `awssm://REGION/<secret-id>` | AWS Secrets Manager inner envelope, optional `?version=VERSION_ID` |
| `ssm://REGION/absolute/path` | SSM SecureString containing an inner envelope, optional `?version=NUMBER` |

## Key release

Selected by bundle header `keyRelease.type` + platform:

| Header type | `--tee` | Release used | Mechanism |
| --- | --- | --- | --- |
| `passphrase` | `none`, `mock` | `passphrase` | scrypt(passphrase from env) → unwraps data key. Dev, test. |
| `aws-kms` | `none` | `aws-kms` | `kms:Decrypt`, IAM only. No TEE guarantee. |
| `aws-kms` | `nitro` | `aws-kms-nitro` | Planned `kms:Decrypt` with attestation, below; currently refuses to start |
| later | | | GCP Cloud KMS via Confidential Space, Azure Secure Key Release, key broker (05) |

Any other combination: refuse to start. AWS KMS authorization enforces attestation; the application must also implement recipient decryption. The infrastructure combines a fixed key policy with a protected IAM policy comparing the measurement to a publisher-owned key tag. See [the infrastructure design](../../infrastructure/infrastructure.md).

Cloud API credentials (KMS, secret source): from the instance metadata service through `platform.dial`. Not secret from the operator; useless without the attestation. Store credentials are different: bundle only (D4).

### `passphrase`

Dev and test. Whoever has the passphrase and the bundle has the keys.

- Header: `{"type": "passphrase", "kdf": "scrypt", "salt": "<base64, 32 bytes>", "logN": 17, "r": 8, "p": 1}`.
- Wrapping key = scrypt(NFKC(passphrase), salt, N = 2^logN, r, p) → 32 bytes. The header is untrusted: `logN` outside 14..20, `r` ≠ 8 or `p` ≠ 1 is refused.
- `encryptedDataKey` = nonce (12 bytes) ‖ AES-256-GCM(data key) ‖ tag, same AAD as the bundle.
- Passphrase from the environment variable `REMOTE_SIGNER_PASSPHRASE`.

### `aws-kms` offline creation and trusted-host release

Implemented header: `{"type":"aws-kms","keyArn":"arn:aws:kms:REGION:ACCOUNT:key/UUID","encryptionAlgorithm":"RSAES_OAEP_SHA_256"}`. Offline creation uses an exported RSA-4096 public key, verified against an independently obtained SPKI DER SHA-256 fingerprint, to wrap a fresh AES-256 data key. No AWS request is made while creating the envelope. Trusted-host release calls KMS with the exact key ARN and algorithm. This release is never selected for Nitro or mock TEE mode.

SSM and Secrets Manager remove only outer service encryption. Their returned values must still be valid inner envelopes. Public-key encryption is not publisher authentication; custodian-signed manifests, cross-object binding and replay protection remain unimplemented HSE prerequisites.

### `aws-kms-nitro` (planned)

1. Signer generates ephemeral RSA-2048 keypair.
2. `platform.attest({publicKey})` → signed attestation document (05).
3. `kms:Decrypt` with `Recipient = {AttestationDocument, KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256}`.
4. KMS returns `CiphertextForRecipient` (CMS enveloped). Signer decrypts with the ephemeral private key.
5. Discard keypair.

Illustrative static-measurement key-policy statement (not the publisher-managed tag policy used by the infrastructure):

```json
{
  "Effect": "Allow",
  "Principal": {"AWS": "<instance role>"},
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {"StringEqualsIgnoreCase": {"kms:RecipientAttestation:ImageSha384": "<PCR0 of released EIF>"}}
}
```

No other principal may have `kms:Decrypt`.

## Memory handling

- Data key and payload buffers zeroed after load.
- Secret keys held only in the key map. Never logged, never serialized, never in errors.

## Tooling

Run on an operator machine, not on the signer machine. Bundles are write-only for the operator: with an attestation-gated KMS key only a signer can decrypt, so tools create new bundles and never modify existing ones.

`remote-signer bundle create` (06): takes keystores/passwords or raw keys + store config, generates data key, wraps via `KeyRelease.wrap`, writes bundle file.

`remote-signer bundle tls` (06): obtains a certificate + private key from a provider and writes a TLS bundle (payload = `api` only), wrapped with the same `KeyRelease` as the key bundles.

```ts
interface TlsMaterial {
  /** PEM, leaf first, then intermediates */
  cert: string;
  /** PEM, PKCS#8, unencrypted */
  key: string;
}

interface CertProvider {
  name: string;
  obtain(opts: CertProviderOptions): Promise<TlsMaterial>;
}
```

| `--provider` | Key generated | Mechanism |
| --- | --- | --- |
| `file` | Elsewhere | Read PEM files |
| `aws-acm` | By AWS | `acm:ExportCertificate` on an exportable certificate. Key arrives encrypted under a one-time random passphrase; decrypted locally. |
| `aws-pca` | Locally (ECDSA P-256) | CSR → `acm-pca:IssueCertificate` → `GetCertificate` |
| `gcp-cas` | Locally (ECDSA P-256) | CSR → Certificate Authority Service `certificates.create` |
| `azure-keyvault` | By Azure | Download the certificate's secret (exportable key policy required) |

Provider API details not verified against provider docs.

- The private key is in plaintext in the tool's memory only; never written to disk outside the bundle.
- Checks before writing: key matches the leaf certificate; leaf is not expired; print subject, SANs and expiry.
- Managed load-balancer certificates (non-exportable ACM, Google-managed) cannot be used: TLS ends in the signer (D6).
