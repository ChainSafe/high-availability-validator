# 04 — Secrets

All secrets live in an encrypted **bundle**. Stored anywhere. Decryptable only by the core.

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
  "policy": {"feeRecipients": ["0x.."], "allowVoluntaryExit": false},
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
| `store` | Yes | Type + config + credentials (D4). Schema per backend. |
| `policy` | Q1 | |
| `keys` | Yes | Raw key or keystore + password (Q6) |
| `interchange` | No | EIP-3076 object (Q3) |

Multiple bundles allowed (Secrets Manager caps a secret at 64 KiB). `network`, `store`, `policy` must be identical across bundles; `keys` are merged.

## Interfaces

```ts
interface SecretSource {
  /** Returns raw bundle file bytes. Dispatch on URI scheme. */
  fetch(uri: string): Promise<Uint8Array>;
}

interface KeyRelease {
  type: string;
  /** Returns plaintext data key. Core-only. */
  unwrap(header: BundleHeader["keyRelease"], encryptedDataKey: Uint8Array): Promise<Uint8Array>;
  /** Tooling only (bundle creation), never called by the core */
  wrap?(header: BundleHeader["keyRelease"], dataKey: Uint8Array): Promise<Uint8Array>;
}
```

## Secret sources

| Scheme | Source |
| --- | --- |
| `file://` | Local file. In a TEE with no disk: host reads and sends bytes with `init` (Q5). |
| `s3://bucket/key` | S3 |
| `awssm://<secret-id>` | AWS Secrets Manager |

## Key release

| Type | Use | Mechanism |
| --- | --- | --- |
| `passphrase` | Dev, test | scrypt(passphrase from env) → unwraps data key |
| `aws-kms` | `--tee none` on AWS | `kms:Decrypt`, IAM only. No TEE guarantee. |
| `aws-kms-nitro` | `--tee nitro` | `kms:Decrypt` with attestation, below |
| later | GCP Confidential Space, Azure SKR, on-prem HSM | |

A bundle header with `aws-kms` is unwrapped via `aws-kms-nitro` when running in Nitro; the KMS key policy is what enforces attestation.

### `aws-kms-nitro`

1. Core generates ephemeral RSA-2048 keypair.
2. `platform.attest({publicKey})` → signed attestation document (05).
3. `kms:Decrypt` with `Recipient = {AttestationDocument, KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256}`.
4. KMS returns `CiphertextForRecipient` (CMS enveloped). Core decrypts with the ephemeral private key.
5. Discard keypair.

KMS key policy (operator-managed, required):

```json
{
  "Effect": "Allow",
  "Principal": {"AWS": "<instance role>"},
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {"StringEqualsIgnoreCase": {"kms:RecipientAttestation:ImageSha384": "<PCR0 of released EIF>"}}
}
```

No other principal may have `kms:Decrypt`. AWS API credentials for KMS and secret source = instance role credentials passed by the host; they are useless without the attestation.

## Memory handling

- Data key and payload buffers zeroed after load.
- Secret keys held only in the key map. Never logged, never serialized, never in errors.

## Tooling

`remote-signer bundle create` (06): takes keystores/passwords or raw keys + store config + policy, generates data key, wraps via `KeyRelease.wrap`, writes bundle file. Runs on an operator machine, not on the signer host.
