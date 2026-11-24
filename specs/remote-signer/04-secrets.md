# 04 — Secrets

Remote signer only. `Signer` (02) never sees a bundle; the remote signer decrypts it and passes keys, config and stores in.

Without a TEE the signer can also run in plaintext mode: keystores and settings from files and flags, no bundle (06). Everything below is the bundle path.

All secrets live in an encrypted **bundle**. Stored anywhere. Decryptable only by the remote signer process.

## Envelope

- Bundle payload encrypted with a random 256-bit data key, AES-256-GCM.
- Data key encrypted to a KMS key's public key (or under a dev passphrase).
- One KMS call at boot, regardless of key count.

## Bundle file

```json
{
  "version": 1,
  "keyRelease": {"type": "aws-kms", "keyArn": "arn:aws:kms:...", "encryptionAlgorithm": "RSAES_OAEP_SHA_256"},
  "encryptedDataKey": "<base64>",
  "nonce": "<base64, 12 bytes>",
  "ciphertext": "<base64, AES-256-GCM(payload) || tag>"
}
```

AAD = UTF-8 of `{"version":1}`. The header is untrusted: tampering only causes decryption failure or use of a key the attacker already controls. Who can make a bundle a signer opens = who can wrap a data key: with `passphrase`, whoever has the passphrase; with `aws-kms`, anyone who has the KMS key's public key ("One bundle", below).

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
| `store` | Yes | Type + config + credentials (D4). Schema per backend. Built so far: `{"type": "memory"}`, `{"type": "file", "dir": ".."}` (slashing records in `<dir>/slashing`, history in `<dir>/history`). |
| `api` | In a TEE | `tls`: API server certificate + key. `auth`: SHA-256 of each accepted bearer token per role; a role may be absent or empty (06). Rotation = new bundle + restart. |
| `clock` | No | Time sources (08 "Time sources"): 4 to 16, one per `operator`. `port` (4460), `ntpServers` (`host:123`) and `ca` (public roots) are optional. Present: the signer takes time from these on any platform. Absent: host clock on a trusted host, built-in defaults in a TEE. In the bundle because whoever chooses the sources chooses the time: the launch configuration is not trusted. |
| `keys` | Yes | Raw key or keystore + password (Q6) |
| `interchange` | No | EIP-3076 object (Q3). Not built: a non-null value refuses to start. |

Unknown fields anywhere in the payload refuse to start.

Multiple bundles are allowed only with a key release that authenticates who made them (`passphrase`). Every payload field is optional in a single bundle. Across all bundles:

- `keys` are merged.
- Every other required field appears at least once, and is identical wherever it appears.

Typical split there: one or more key bundles + one TLS bundle holding only `api` (below).

### One bundle

With `aws-kms` a signer is started with exactly one bundle, which holds everything.

- Reason: the bundle is made offline with the KMS key's public key, and a public key is not a secret. Anyone who has it, the untrusted parent instance included, can make a bundle that KMS releases to the enclave. The list of bundles comes from the untrusted launch configuration and payloads are merged, so a second bundle could not be told from one the parent added to supply `api` (its own tokens) or `store` (its own empty store).
- One bundle alone is safe: it is the operator's, complete, or somebody else's, with none of the operator's keys in it.
- Rule (`loadBundles`): `KeyRelease.authenticatesMaker` false on any bundle and more than one bundle → refuse, before any key release is called. On a trusted host too.
- Cost: changing the certificate or a token means making the whole bundle again on the air-gapped machine. A bundle source with a size cap (Secrets Manager, 64 KiB) caps the number of keys.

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
  /** Wrapping needs a secret, so a bundle proves who made it. False: one bundle per start. */
  authenticatesMaker: boolean;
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

| Header type | Platform | Release used | Authenticates maker | Mechanism |
| --- | --- | --- | --- | --- |
| `passphrase` | Host trusted (05 `hostTrusted`): `none` | `passphrase` | Yes | scrypt(passphrase from env) → unwraps data key. Dev, test. |
| `aws-kms` | Host trusted: `none` | `aws-kms` | No | `kms:Decrypt`, IAM only. No TEE guarantee. |
| `aws-kms` | Host not trusted, evidence format `nitro-cose`: `nitro` | `aws-kms-nitro` | No | `kms:Decrypt` with attestation, below |
| `aws-kms` | Host not trusted, any other evidence format | — | — | Refused before KMS is contacted |
| later | | | | GCP Cloud KMS via Confidential Space, Azure Secure Key Release, key broker (05) |

Any other combination: refuse to start. The KMS key policy, not the signer, is what enforces attestation.

- Selection uses `hostTrusted` and the evidence format, never the platform's name (`selectKeyRelease`).
- Built: `passphrase`, `aws-kms`, `aws-kms-nitro` (`bundle/keyRelease.ts`, `bundle/awsKms.ts`, `bundle/cms.ts`, `bundle/awsKmsOffline.ts`). `aws-kms-nitro` has run against a fake KMS only (05a O2, O15).

Cloud API credentials (KMS, secret source), always passed to each client explicitly. Default credential chains and metadata clients are never used by the signer.

| Where | Source |
| --- | --- |
| Nitro | The forwarder reads the instance-role credentials and passes them in `LaunchConfig.credentials` (05a, 06). Not secret from the operator; useless without the attestation. |
| `--tee none` | Environment variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`, read by the signer itself and erased from its environment once the bundles are open. They release the data key by themselves: as sensitive as a passphrase. No profile, no instance role lookup. |
| `bundle create` (air-gapped machine) | None. No AWS call, no network. |

- The KMS client is given every setting in code. It reads no AWS environment variable that could redirect it and opens neither `~/.aws/config` nor `~/.aws/credentials` (tested: `awsKms.test.ts`, `awsKmsConfigFiles.test.ts`). One setting, `disableClockSkewCorrection`, is looked up by the SDK only when the first request is signed.

Store credentials are different: bundle only (D4), static keys for now (Q8).

### `passphrase`

Dev and test. Whoever has the passphrase and the bundle has the keys.

- Header: `{"type": "passphrase", "kdf": "scrypt", "salt": "<base64, 32 bytes>", "logN": 17, "r": 8, "p": 1}`.
- Wrapping key = scrypt(NFKC(passphrase), salt, N = 2^logN, r, p) → 32 bytes. The header is untrusted: `logN` outside 14..20, `r` ≠ 8 or `p` ≠ 1 is refused.
- `encryptedDataKey` = nonce (12 bytes) ‖ AES-256-GCM(data key) ‖ tag, same AAD as the bundle.
- Passphrase from the environment variable `REMOTE_SIGNER_PASSPHRASE`.

### `aws-kms`

The data key is encrypted to the public key of an asymmetric KMS key. The private key never leaves KMS; `Decrypt` is the only way to unwrap. Both releases use it. The model (decided 2026-11-24): validator keys are generated and bundled on an air-gapped machine, which gets nothing from AWS but the public key.

```mermaid
flowchart LR
  subgraph online["Connected machine"]
    C["aws kms create-key, get-public-key"]
    U["upload bundle"]
  end
  subgraph airgap["Air-gapped machine"]
    B["generate keys, bundle create"]
  end
  C -- "public key file (removable medium)" --> B
  B -- "bundle (removable medium)" --> U
  U --> S["signer: Decrypt with attestation"]
```

Header, all fields required, unknown fields refused:

```json
{"type": "aws-kms", "keyArn": "arn:aws:kms:<region>:<account>:key/<key id>", "encryptionAlgorithm": "RSAES_OAEP_SHA_256"}
```

| Field | Rule |
| --- | --- |
| `keyArn` | Key ARN, partition `aws`, ≤ 256 characters. `<key id>` = UUID, or `mrk-` + 32 hex digits (multi-Region key) [K16]. No alias, no bare key ID. The signer connects to `kms.<region>.amazonaws.com:443` [K17], region taken from the ARN, and to nothing else. |
| `encryptionAlgorithm` | `RSAES_OAEP_SHA_256` only |
| `encryptedDataKey` (bundle field) | Exactly 512 bytes: an RSA-4096 ciphertext |

| Fact | Source |
| --- | --- |
| RSA key specs for encryption: `RSA_2048`, `RSA_3072`, `RSA_4096`. Algorithms: `RSAES_OAEP_SHA_1`, `RSAES_OAEP_SHA_256`. | [K24] [K14] |
| `RSAES_OAEP_SHA_256`: "RSA encryption with OAEP Padding using SHA-256 for both the hash and in the MGF1 mask generation function along with an empty label" | [K24] |
| Largest plaintext with `RSAES_OAEP_SHA_256`: 190 / 318 / 446 bytes for `RSA_2048` / `RSA_3072` / `RSA_4096`. The data key is 32. | [K14] |
| `Decrypt` with an asymmetric key: `KeyId` and `EncryptionAlgorithm` are required; KMS "only uses the KMS key you specify". "The `Decrypt` operation also decrypts ciphertext that was encrypted outside of AWS KMS by the public key in an AWS KMS asymmetric KMS key." | [K1] |
| Encryption context: "You cannot specify an encryption context in a cryptographic operation with an asymmetric KMS key". None is sent. | [K15] |
| `GetPublicKey` returns `PublicKey`: "a DER-encoded X.509 public key, also known as `SubjectPublicKeyInfo` (SPKI) … When you use the HTTP API or the AWS CLI, the value is Base64-encoded", with `KeyId` (key ARN), `KeySpec`, `KeyUsage`, `EncryptionAlgorithms` | [K25] |
| Outside KMS the public key has no "authentication, authorization, and logging"; CloudTrail does "not record the use of the public key outside of AWS KMS" | [K25] [K26] |

| Choice | Value | Reason |
| --- | --- | --- |
| Key spec | `RSA_4096`, key usage `ENCRYPT_DECRYPT` | As `feat/aws-infrastructure`. Other sizes are refused at `bundle create` and by the 512-byte check. |
| Algorithm | `RSAES_OAEP_SHA_256`, in the header and sent on `Decrypt` | The stronger of the two KMS offers |
| Wrapping | Offline: `node:crypto` RSA-OAEP with SHA-256 (hash and MGF1), empty label, to the public key from a file | No network, no AWS credentials (06) |
| Public key file | The JSON output of `aws kms get-public-key`, as printed, and no other form. `KeyId` (a key ARN) becomes the header's `keyArn`; `KeySpec`, `KeyUsage`, `EncryptionAlgorithms` are checked; `PublicKey` must be an RSA-4096 `SubjectPublicKeyInfo`. ≤ 64 KiB. | One file carries the key and names it: one flag on `bundle create` [K25] [K27] |
| Public key authenticity | Not checked (decided 2026-11-24). The file is used as it arrives. | Simplicity. Accepted risk: whoever replaces the file between the connected and the air-gapped machine gets a bundle encrypted to a key of their own, and reads every validator key in it. Carrying the file safely is the operator's part. |
| `KeyId` on `Decrypt` | Always sent; the response's `KeyId` must equal it | [K1] |
| Bundles per start | One ("One bundle", above) | The release does not authenticate the maker |

Trusted host (`aws-kms`): `Decrypt` without `Recipient`; the response `Plaintext` is the data key. A key policy with the attestation conditions below denies it.

### `aws-kms-nitro`

1. Signer generates an ephemeral RSA-2048 key pair.
2. `platform.attest({publicKey})`, `publicKey` = DER `SubjectPublicKeyInfo` → signed attestation document (05). The evidence format must be `nitro-cose`, else stop.
3. `kms:Decrypt` with `KeyId`, `CiphertextBlob`, `EncryptionAlgorithm: RSAES_OAEP_SHA_256` and `Recipient = {AttestationDocument, KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256}`. No encryption context.
4. KMS returns `CiphertextForRecipient` (CMS, below). Signer parses it strictly and decrypts with the private key. Result must be 32 bytes.
5. Discard the key pair.

Refused: a response with a non-empty `Plaintext` (the answer is not bound to the enclave); no `CiphertextForRecipient`; another `KeyId`.

**Not verified: attestation with an asymmetric KMS key (05a O15).** AWS's documentation does not say whether `Decrypt` accepts `Recipient` when the KMS key is asymmetric, nor whether the `kms:RecipientAttestation:*` condition keys are evaluated for it. It does not restrict either to symmetric keys.

| Evidence | Source |
| --- | --- |
| `Decrypt` is documented for symmetric and asymmetric keys, and "also supports AWS Nitro Enclaves" through `Recipient`, with no key type named | [K1] |
| The attestation condition keys are listed for `Decrypt`, `DeriveSharedSecret`, `GenerateDataKey`, `GenerateDataKeyPair`, `GenerateRandom` "with a KMS key", no key type named. `DeriveSharedSecret` exists only for asymmetric (ECC, SM2) keys, so attestation is not limited to symmetric keys in general. | [K5] [K28] |
| AWS's enclave client attaches `Recipient` to every `Decrypt` and accepts `RSAES_OAEP_SHA_1` / `RSAES_OAEP_SHA_256` as its encryption algorithm ("`--key-id` … for symmetric keys, is optional"). Its integration test encrypts without naming an algorithm, which KMS allows only for a symmetric key [K14]: no AWS test of the asymmetric case was found. | [K9] `source/kms.c`, `bin/kmstool-enclave-cli/README.md`, `tests/kmstool-enclaves/integration/test_kms.sh` |
| If KMS does not support it | A first run shows one of: a KMS error (`ValidationError`, `AccessDeniedException`, other), a `Plaintext` answer, or no `CiphertextForRecipient`. Each of these messages ends with "KMS may not support attestation with an asymmetric key: not verified, see 05a O15". |

| Fact | Source |
| --- | --- |
| `Recipient`: "A signed attestation document from an AWS Nitro enclave or NitroTPM, and the encryption algorithm to use with the public key in the attestation document. The only valid encryption algorithm is `RSAES_OAEP_SHA_256`." Works with "any AWS SDK". | [K1] [K2] |
| `AttestationDocument`: 1 to 262144 bytes | [K2] |
| With `Recipient`: "the response includes a `CiphertextForRecipient` field with the ciphertext encrypted by the public key. The plaintext field is null or empty." | [K3] [K1] |
| `CiphertextForRecipient` "is included in the response only when the `Recipient` parameter in the request includes a valid attestation document". 1 to 6144 bytes. | [K1] |
| "You cannot supply your own certificate to digitally sign the attestation document." | [K3] |
| Attestation document `public_key`: "an optional DER-encoded key the attestation consumer can use to encrypt data with", 0 to 1024 bytes | [K8] |
| AWS's enclave client: RSA-2048, public exponent 65537 (`RSA_F4`), public key marshalled as DER `SubjectPublicKeyInfo`, no nonce and no user data in the document | [K9] `kms.c`, `attestation.c`; [K10]; [K23] |
| Its key-size enum: 2048, 3072, 4096. Which sizes KMS accepts: **not verified** (AWS documents do not say; 05a O9). 2048 is what AWS's client sends. | [K9] `attestation.h` |
| RSA-2048 `SubjectPublicKeyInfo` here: 294 bytes | Test |
| Age limit of the document at KMS: **not verified** (05a O9). A new document is made per call. | — |

#### `CiphertextForRecipient`

AWS documents do not state the format. Established from AWS's parser and the two KMS responses in its tests [K9] (`source/cms.c`, `tests/kmstool-enclaves/cms_test.c`: "CMS response from KMS"). CMS `ContentInfo` holding `EnvelopedData` (RFC 5652 [K11]), BER:

```
ContentInfo SEQUENCE                          indefinite length
  contentType OID                             1.2.840.113549.1.7.3  id-envelopedData
  content [0] EXPLICIT                        indefinite length
    EnvelopedData SEQUENCE                    indefinite length
      version INTEGER                         2
      recipientInfos SET                      one member; no originatorInfo before it
        KeyTransRecipientInfo SEQUENCE
          version INTEGER                     2
          rid [0] subjectKeyIdentifier        32 bytes; derivation not known
          keyEncryptionAlgorithm SEQUENCE
            OID                               1.2.840.113549.1.1.7  id-RSAES-OAEP
            RSAES-OAEP-params SEQUENCE
              hashFunc [0]                    2.16.840.1.101.3.4.2.1 id-sha256, NULL
              maskGenFunc [1]                 1.2.840.113549.1.1.8 id-mgf1 { id-sha256, NULL }
                                              no pSourceFunc: empty label
          encryptedKey OCTET STRING           256 bytes (RSA-2048)
      encryptedContentInfo SEQUENCE           indefinite length
        contentType OID                       1.2.840.113549.1.7.1  id-data
        contentEncryptionAlgorithm SEQUENCE
          OID                                 2.16.840.1.101.3.4.1.42  id-aes256-CBC
          OCTET STRING                        IV, 16 bytes
        encryptedContent [0] IMPLICIT         two forms seen, below
                                              no unprotectedAttrs after it
```

| Item | Value | Source |
| --- | --- | --- |
| Encoding | BER. Indefinite length (`0x80`, ended by `00 00`) on `ContentInfo`, `content`, `EnvelopedData`, `EncryptedContentInfo`; definite everywhere inside `recipientInfos` and the algorithm identifiers. Not DER. | [K9] both vectors |
| `encryptedContent`, form 1 | Constructed, indefinite: `a0 80`, one `04 <len> <bytes>`, `00 00` | [K9] `input_ber` |
| `encryptedContent`, form 2 | Primitive, definite: `80 <len> <bytes>` | [K9] `input_ber_w_ctx` |
| Recipient | `KeyTransRecipientInfo` version 2 = `subjectKeyIdentifier` [K11 §6.2.1]. AWS's parser refuses any other version and reads one recipient. | [K9] `cms.c` |
| Key transport | RSAES-OAEP, SHA-256 as hash and as MGF1 hash, empty label. AWS's parser does not look at the parameters; its decrypt call sets both hashes. | Vectors; [K9] `attestation.c`; [K12 §4.1] |
| Content encryption | AES-256-CBC, 16-byte IV [K13 §4.1], padding of RFC 5652 §6.3 (each pad byte = pad length) [K11]. 32-byte data key → 48 bytes (OpenSSL fixture; vector 1 holds 48). | [K9] `cms.c` |
| Integrity | None in the envelope (CBC). Comes from TLS to KMS, then from the bundle's AES-256-GCM. | Design |

Parser (`bundle/cms.ts`): accepts exactly the layout above. Deviations from the two vectors that it accepts, and why:

| Accepted | Reason |
| --- | --- |
| Definite length where KMS used indefinite (the four outer elements, constructed `encryptedContent`) | Same structure; what `openssl cms -outform DER` writes |
| `encryptedContent` in 1 to 16 pieces | OpenSSL streams 48 bytes as 32 + 16 |
| SHA-256 `AlgorithmIdentifier` without the `NULL` | "All implementations MUST accept both NULL and absent parameters" [K12 §2.1]; OpenSSL 3.6.1 and LibreSSL 3.3.6 omit it |
| `subjectKeyIdentifier` of 1 to 64 bytes; `encryptedKey` of 256 to 512 bytes, then required to equal our modulus size | The identifier is not used |

Refused: input over 6144 bytes; trailing bytes; any other OID, version, tag or extra field (`originatorInfo`, `pSourceFunc`, `unprotectedAttrs`); a second recipient; `issuerAndSerialNumber`; multi-byte tags; non-minimal lengths and length fields over 2 bytes; indefinite length inside `recipientInfos`; content not a multiple of 16 bytes or over 4112. On refusal the error carries the element outline (offsets, tags, lengths, OIDs), never content.

Tested against (`test/unit/bundle/cms.test.ts`, `awsKms.test.ts`):

| Input | Made by | Check |
| --- | --- | --- |
| Both KMS responses of [K9] | AWS KMS | Parsed values equal AWS's expected `encrypted_key`, `iv`, `ciphertext`. Cannot be decrypted: the private keys are not published. Every truncation and every single-bit change of the structure is refused. |
| EnvelopedData, streamed and DER | `openssl cms -encrypt -keyid -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -keyopt rsa_mgf1_md:sha256 -aes-256-cbc`, OpenSSL 3.6.1 | Parsed and decrypted to the known data key with `node:crypto` |
| 7 valid CMS messages KMS does not send (PKCS #1 v1.5, OAEP SHA-1, MGF1 SHA-1, AES-128-CBC, AES-256-GCM, `issuerAndSerialNumber`, two recipients) | Same | Refused |
| KMS-form envelope for the key in the attestation document | Test encoder, element-for-element equal to the [K9] vectors | End to end: fake KMS over HTTPS through `platform.dial`, SigV4 checked, `bundle create` → `loadBundles` |

Not verified without hardware: that today's KMS still sends this layout (05a O2); a real attestation document being accepted.

#### Key policy

KMS key policy (operator-managed, required). Full policy and procedure: [`enclave/README.md`](../../enclave/README.md) "Key release with AWS KMS".

```json
{
  "Sid": "Release to the attested enclave",
  "Effect": "Allow",
  "Principal": {"AWS": "<parent instance role ARN>"},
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

| Rule | Source |
| --- | --- |
| `ImageSha384` "corresponds to PCR0". "If the request does not include a valid attestation document … permission is denied because this condition is not satisfied." Whether this holds for an asymmetric key: **not verified** (above). | [K5] |
| PCR values: lower-case hex; `StringEqualsIgnoreCase` in AWS's examples | [K5] [K6] |
| Operators and keys in one `Condition` are ANDed; several values of one key are ORed (two measurements during an upgrade) | [K21] |
| PCR0–2 identify the image, PCR3 the parent's IAM role (05a) | [K7] |
| Who can do what with the public key: anyone who has it can make a bundle KMS releases to the enclave; nobody can open a bundle with it. `kms:GetPublicKey` is given to whoever exports it; restricting it protects nothing, the key is in no way secret. The one-bundle rule is what covers it. | [K25], "One bundle" |
| `kms:Decrypt` is the only use of the private key and the only permission that matters. No other principal may have it. No account-root statement unless IAM policies in the account are trusted: it lets IAM policies grant any action [K22]. | 05a "Locking the policy" |
| Debug mode: all PCRs are zero [K7]. AWS's tutorial uses `ImageSha384` = 96 zeros to let a debug enclave decrypt [K9 `docs/kmstool.md`]. Any enclave image in debug mode on that role then gets the key: throwaway key and test bundle only. | — |

### Sources

Fetched 2026-11-24.

| # | Source |
| --- | --- |
| K1 | AWS KMS API, `Decrypt` — https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html |
| K2 | AWS KMS API, `RecipientInfo` — https://docs.aws.amazon.com/kms/latest/APIReference/API_RecipientInfo.html |
| K3 | AWS KMS, How to make attested calls — https://docs.aws.amazon.com/kms/latest/developerguide/attested-calls.html |
| K4 | AWS KMS, Cryptographic attestation support — https://docs.aws.amazon.com/kms/latest/developerguide/cryptographic-attestation.html |
| K5 | AWS KMS, Condition keys for Nitro Enclaves — https://docs.aws.amazon.com/kms/latest/developerguide/conditions-nitro-enclave.html |
| K6 | AWS Nitro Enclaves, Using cryptographic attestation with AWS KMS — https://docs.aws.amazon.com/enclaves/latest/user/kms.html |
| K7 | AWS Nitro Enclaves, Cryptographic attestation (PCR table, debug mode) — https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html; `nitro-cli run-enclave` — https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-run-enclave.html |
| K8 | AWS Nitro Enclaves, Verifying the root of trust (attestation document specification) — https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html |
| K9 | aws/aws-nitro-enclaves-sdk-c @ `f2dbc3fb1ab9b4496ff8ebc077d24e5f24265923`: `source/cms.c`, `source/kms.c`, `source/attestation.c`, `include/aws/nitro_enclaves/attestation.h`, `include/aws/nitro_enclaves/kms.h`, `tests/kmstool-enclaves/cms_test.c`, `tests/kmstool-enclaves/integration/test_kms.sh`, `bin/kmstool-enclave-cli/README.md`, `docs/kmstool.md` |
| K10 | aws/aws-lc @ `5fd7db805da9`: `include/openssl/evp.h` ("`EVP_marshal_public_key` marshals `key` as a DER-encoded SubjectPublicKeyInfo structure (RFC 5280)"), `include/openssl/rsa.h` (`RSA_F4 0x10001`) |
| K11 | RFC 5652, Cryptographic Message Syntax: §3 `ContentInfo`, §6.1 `EnvelopedData`, §6.2.1 `KeyTransRecipientInfo`, §6.3 content encryption and padding — https://www.rfc-editor.org/rfc/rfc5652.txt |
| K12 | RFC 4055: §2.1 hash algorithm identifiers, §4.1 `RSAES-OAEP-params` — https://www.rfc-editor.org/rfc/rfc4055.txt |
| K13 | RFC 3565: §4.1 `id-aes256-CBC`, `AES-IV` — https://www.rfc-editor.org/rfc/rfc3565.txt |
| K14 | AWS KMS API, `Encrypt` (plaintext size limits per RSA key spec and algorithm) — https://docs.aws.amazon.com/kms/latest/APIReference/API_Encrypt.html |
| K15 | AWS KMS, Encryption context (not with asymmetric keys) — https://docs.aws.amazon.com/kms/latest/developerguide/encrypt_context.html |
| K16 | AWS KMS, Key identifiers (key ARN, `mrk-`) — https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html |
| K17 | AWS General Reference, AWS KMS endpoints — https://docs.aws.amazon.com/general/latest/gr/kms.html |
| K18 | AWS KMS, Monitoring requests for Nitro enclaves (CloudTrail fields) — https://docs.aws.amazon.com/kms/latest/developerguide/ct-nitro-enclave.html |
| K21 | AWS IAM, Conditions with multiple context keys or values — https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-logic-multiple-context-keys-or-values.html |
| K22 | AWS KMS, Default key policy — https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html; `CreateKey` (`BypassPolicyLockoutSafetyCheck`) — https://docs.aws.amazon.com/kms/latest/APIReference/API_CreateKey.html |
| K24 | AWS KMS, Key spec reference (RSA key specs, encryption algorithms) — https://docs.aws.amazon.com/kms/latest/developerguide/symm-asymm-choose-key-spec.html |
| K25 | AWS KMS API, `GetPublicKey` — https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html; AWS CLI, `kms get-public-key` (output, DER conversion example) — https://docs.aws.amazon.com/cli/latest/reference/kms/get-public-key.html |
| K26 | AWS KMS, Offline operations with public keys — https://docs.aws.amazon.com/kms/latest/developerguide/offline-operations.html |
| K27 | AWS KMS, Download public key (console and API) — https://docs.aws.amazon.com/kms/latest/developerguide/download-public-key.html |
| K28 | AWS KMS API, `DeriveSharedSecret` (asymmetric ECC or SM2 key, takes `Recipient`) — https://docs.aws.amazon.com/kms/latest/APIReference/API_DeriveSharedSecret.html |
| K23 | aws/aws-nitro-enclaves-nsm-api @ `5378eca8694d` `nsm-lib/src/lib.rs`: `nsm_get_attestation_doc(fd, user_data, user_data_len, nonce_data, nonce_len, pub_key_data, pub_key_len, …)` |

## Memory handling

- Data key and payload buffers zeroed after load.
- `aws-kms-nitro`: the CMS content key and plaintext buffers are zeroed. The ephemeral RSA private key is a Node.js key object: never exported, dropped after the call; Node.js has no call to wipe it (freed with the object).
- `aws-kms` on a trusted host: the data key crosses the AWS SDK's JSON body as a base64 string, which cannot be zeroed.
- Secret keys held only in the key map. Never logged, never serialized, never in errors.

## Tooling

Run on an operator machine, not on the signer machine. Bundles are write-only for the operator: with an attestation-gated KMS key only a signer can decrypt, so tools create new bundles and never modify existing ones.

`remote-signer bundle create` (06): takes keystores/passwords or raw keys + store config, generates data key, wraps via `KeyRelease.wrap`, writes bundle file. Wraps: `passphrase` (default), `aws-kms` (offline, to the KMS key's public key, above). No network in either case.

`remote-signer aws-kms policy-json` (06): prints the key policy of the KMS key, from the image's measurements (the output of `nitro-cli build-enclave` or `describe-eif`), the parent's role ARN and the administrator's ARN. It computes PCR3 from the role ARN (05a). No network.

`remote-signer bundle tls` (06): obtains a certificate + private key from a provider and writes a TLS bundle (payload = `api` only), wrapped with the same `KeyRelease` as the key bundles. Not built. It needs a network, and a separate TLS bundle is refused under `aws-kms` ("One bundle"): there the certificate and key go into the one bundle with `--api.tls.cert` / `--api.tls.key`.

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
