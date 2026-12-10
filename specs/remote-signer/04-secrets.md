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
  "clock": {
    "sources": [{"operator": "netnod", "host": "nts.netnod.se", "port": 4460, "ntpServers": ["*:4123"], "ca": "<PEM>"}]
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
| `store` | Yes | Type + config + credentials (D4). Schema per backend. Built so far: `{"type": "memory"}`, `{"type": "file", "dir": ".."}` (slashing records in `<dir>/slashing`, history in `<dir>/history`), `dynamodb` (below). |
| `api` | In a TEE | `tls`: API server certificate + key. `auth`: SHA-256 of each accepted bearer token per role; a role may be absent or empty (06). Rotation = new bundle + restart. |
| `clock` | No | Time sources (08 "Time sources"): 4 to 16, one per `operator`. `port` (4460), `ntpServers` (`host:123`) and `ca` (public roots) are optional. Present: the signer takes time from these on any platform. Absent: host clock on a trusted host, built-in defaults in a TEE. In the bundle because whoever chooses the sources chooses the time: the launch configuration is not trusted. |
| `keys` | Yes | Raw key or keystore + password (Q6) |
| `interchange` | No | EIP-3076 object (Q3). Not built: a non-null value refuses to start. |

Unknown fields anywhere in the payload refuse to start.

### `store`, type `dynamodb`

```json
{
  "type": "dynamodb",
  "region": "eu-west-1",
  "slashingTable": "remote-signer-slashing",
  "historyTable": "remote-signer-history",
  "endpoint": "https://vpce-0123-abcd.dynamodb.eu-west-1.vpce.amazonaws.com",
  "ca": "<PEM roots>",
  "credentials": {"accessKeyId": "AKIA..", "secretAccessKey": "..", "sessionToken": ".."}
}
```

| Field | Required | Validation | Notes |
| --- | --- | --- | --- |
| `region` | Yes | `^[a-z]{2,4}(-[a-z]{1,16}){1,3}-[0-9]{1,2}$` | Requests are signed for it. Chooses the default endpoint (03). |
| `slashingTable` | Yes | 3 to 255 of `A-Z a-z 0-9 _ . -` [D1] | A table ARN is refused: the SDK would take an endpoint from it [S2 of 03]. |
| `historyTable` | Yes | Same, and another table than `slashingTable` (compared without letter case) | Records and history are never in one table (03 "`dynamodb` in the application"). |
| `endpoint` | No | `https://host[:port]` or `http://host[:port]`. No user name, path, query or fragment. Stored as the URL origin. | VPC endpoint, DynamoDB Local. `http://`: refused in a TEE; on a trusted host loopback only, unless `--dangerously-insecure` (06). |
| `ca` | No | PEM certificates. Refused with an `http://` endpoint. | Replaces the roots built into Node.js for this store. |
| `credentials.accessKeyId` | Yes | 16 to 128 of `A-Z a-z 0-9 _` [S3] | |
| `credentials.secretAccessKey` | Yes | 1 to 8192 printable ASCII, no space | The IAM model gives it no pattern [S3]. |
| `credentials.sessionToken` | No | Same | Temporary credentials: the signer warns at boot and stops signing when they expire. |

- Validation errors name the field, never its value.
- Static keys of an identity that has the store policy of 06 and nothing else (Q8). Never the instance role: its credentials are read once at boot and expire.
- Rotation = new bundle + restart.
- TLS to the store always verifies the server: certificate chain to `ca` or the built-in roots, name = endpoint host. No option turns it off; `NODE_TLS_REJECT_UNAUTHORIZED` is ignored.

| # | Source. Fetched 2026-11-24. |
| --- | --- |
| D1 | DynamoDB API Reference, TableDescription (`TableName` length and pattern) — https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TableDescription.html |
| S3 | IAM API model shipped in AWS CLI 2.42.1 (`botocore/data/iam/2010-05-08/service-2.json`): `accessKeyIdType` min 16, max 128, pattern `[\w]+`; `accessKeySecretType` has no constraint |

Multiple bundles allowed (Secrets Manager caps a secret at 64 KiB). Every payload field is optional in a single bundle. Across all bundles:

- `keys` are merged.
- Every other required field appears at least once, and is identical wherever it appears.

Typical split: one or more key bundles + one TLS bundle holding only `api` (below). Rotating the certificate then never touches validator keys.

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
| `s3://bucket/key` | S3 |
| `awssm://<secret-id>` | AWS Secrets Manager |

## Key release

Selected by bundle header `keyRelease.type` + platform:

| Header type | `--tee` | Release used | Mechanism |
| --- | --- | --- | --- |
| `passphrase` | `none`: any platform whose host is trusted (05 `hostTrusted`) | `passphrase` | scrypt(passphrase from env) → unwraps data key. Dev, test. |
| `aws-kms` | `none` | `aws-kms` | `kms:Decrypt`, IAM only. No TEE guarantee. |
| `aws-kms` | `nitro` | `aws-kms-nitro` | `kms:Decrypt` with attestation, below |
| later | | | GCP Cloud KMS via Confidential Space, Azure Secure Key Release, key broker (05) |

Any other combination: refuse to start. The KMS key policy, not the signer, is what enforces attestation.

Cloud API credentials (KMS, secret source): on Nitro the forwarder reads the instance-role credentials and passes them in `LaunchConfig.credentials` (05a, 06); the signer gives them to each client explicitly. Default credential chains and metadata clients are never used. Not secret from the operator; useless without the attestation. Store credentials are different: bundle only (D4), static keys for now (Q8).

### `passphrase`

Dev and test. Whoever has the passphrase and the bundle has the keys.

- Header: `{"type": "passphrase", "kdf": "scrypt", "salt": "<base64, 32 bytes>", "logN": 17, "r": 8, "p": 1}`.
- Wrapping key = scrypt(NFKC(passphrase), salt, N = 2^logN, r, p) → 32 bytes. The header is untrusted: `logN` outside 14..20, `r` ≠ 8 or `p` ≠ 1 is refused.
- `encryptedDataKey` = nonce (12 bytes) ‖ AES-256-GCM(data key) ‖ tag, same AAD as the bundle.
- Passphrase from the environment variable `REMOTE_SIGNER_PASSPHRASE`.

### `aws-kms-nitro`

1. Signer generates ephemeral RSA-2048 keypair.
2. `platform.attest({publicKey})` → signed attestation document (05).
3. `kms:Decrypt` with `Recipient = {AttestationDocument, KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256}`.
4. KMS returns `CiphertextForRecipient` (CMS enveloped). Signer decrypts with the ephemeral private key.
5. Discard keypair.

KMS key policy (operator-managed, required):

```json
{
  "Effect": "Allow",
  "Principal": {"AWS": "<instance role>"},
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {
    "StringEqualsIgnoreCase": {
      "kms:RecipientAttestation:ImageSha384": "<PCR0 of released EIF>",
      "kms:RecipientAttestation:PCR1": "<PCR1>",
      "kms:RecipientAttestation:PCR2": "<PCR2>",
      "kms:RecipientAttestation:PCR3": "<PCR3: parent instance role>"
    }
  }
}
```

PCR0–2 identify the image, PCR3 the parent's IAM role (05a). No other principal may have `kms:Decrypt`.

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
