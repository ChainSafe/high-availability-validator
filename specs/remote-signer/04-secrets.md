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

AAD = UTF-8 of `{"version":1}`. The header is untrusted: tampering only causes decryption failure or use of a key the attacker already controls. Who can make a bundle a signer opens = who can wrap a data key: with `aws-kms`, whoever has `kms:Encrypt` on the key (below).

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

| Header type | Platform | Release used | Mechanism |
| --- | --- | --- | --- |
| `passphrase` | Host trusted (05 `hostTrusted`): `none` | `passphrase` | scrypt(passphrase from env) → unwraps data key. Dev, test. |
| `aws-kms` | Host trusted: `none` | `aws-kms` | `kms:Decrypt`, IAM only. No TEE guarantee. |
| `aws-kms` | Host not trusted, evidence format `nitro-cose`: `nitro` | `aws-kms-nitro` | `kms:Decrypt` with attestation, below |
| `aws-kms` | Host not trusted, any other evidence format | — | Refused before KMS is contacted |
| later | | | GCP Cloud KMS via Confidential Space, Azure Secure Key Release, key broker (05) |

Any other combination: refuse to start. The KMS key policy, not the signer, is what enforces attestation.

- Selection uses `hostTrusted` and the evidence format, never the platform's name (`selectKeyRelease`).
- Built: `passphrase`, `aws-kms`, `aws-kms-nitro` (`bundle/keyRelease.ts`, `bundle/awsKms.ts`, `bundle/cms.ts`). `aws-kms-nitro` has run against a fake KMS only (05a O2).

Cloud API credentials (KMS, secret source), always passed to each client explicitly. Default credential chains and metadata clients are never used by the signer.

| Platform | Source |
| --- | --- |
| Nitro | The forwarder reads the instance-role credentials and passes them in `LaunchConfig.credentials` (05a, 06). Not secret from the operator; useless without the attestation. |
| `--tee none` | Environment variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`, read by the signer itself and erased from its environment once the bundles are open. They release the data key by themselves: as sensitive as a passphrase. No profile, no instance role lookup. |
| `bundle create` (operator machine, not the signer) | The AWS SDK's default chain (`@aws-sdk/credential-provider-node`: environment, SSO, shared config and credentials files, process, web identity token, container or instance metadata). Needs `kms:Encrypt`. |

Store credentials are different: bundle only (D4), static keys for now (Q8).

### `passphrase`

Dev and test. Whoever has the passphrase and the bundle has the keys.

- Header: `{"type": "passphrase", "kdf": "scrypt", "salt": "<base64, 32 bytes>", "logN": 17, "r": 8, "p": 1}`.
- Wrapping key = scrypt(NFKC(passphrase), salt, N = 2^logN, r, p) → 32 bytes. The header is untrusted: `logN` outside 14..20, `r` ≠ 8 or `p` ≠ 1 is refused.
- `encryptedDataKey` = nonce (12 bytes) ‖ AES-256-GCM(data key) ‖ tag, same AAD as the bundle.
- Passphrase from the environment variable `REMOTE_SIGNER_PASSPHRASE`.

### `aws-kms`

The data key is wrapped by a symmetric encryption KMS key. Both releases use it.

Header, all fields required, unknown fields refused:

```json
{"type": "aws-kms", "keyId": "arn:aws:kms:<region>:<account>:key/<key id>", "region": "<region>"}
```

| Field | Rule |
| --- | --- |
| `keyId` | Key ARN, partition `aws`, ≤ 256 characters. `<key id>` = UUID, or `mrk-` + 32 hex digits (multi-Region key) [K16]. No alias, no bare key ID: the bundle names one key in one account. |
| `region` | Must equal the region inside `keyId`. The signer connects to `kms.<region>.amazonaws.com:443` [K17] and to nothing else; the endpoint is never taken from the environment or a file. |
| `encryptedDataKey` (bundle field) | `CiphertextBlob` of KMS `Encrypt`, 1 to 6144 bytes [K14] |

| Choice | Value | Reason |
| --- | --- | --- |
| Key type | Symmetric (`SYMMETRIC_DEFAULT`), sent explicitly on `Encrypt` and `Decrypt` | With an asymmetric key anyone holding the public key can wrap a data key [K20], so the untrusted host could add a bundle of its own (for example one that carries only `api`, with its tokens) next to the real key bundle. With a symmetric key that needs `kms:Encrypt`. Differs from `feat/aws-infrastructure` (RSA-4096, wrapped offline). |
| Encryption context | Fixed: `{"remote-signer-bundle": "1"}` (the bundle version) on `Encrypt` and `Decrypt`. Not in the header. | KMS binds it to the ciphertext as AAD; another context fails to decrypt [K15]. Separates bundle data keys from anything else the key encrypts, and the key policy can require it (`kms:EncryptionContext:remote-signer-bundle`). Not secret; visible in CloudTrail [K15]. |
| `KeyId` on `Decrypt` | Always sent; the response's `KeyId` must equal it | "AWS KMS only uses the KMS key you specify" [K1] |
| Wrapping | `bundle create --keyRelease.type aws-kms --keyRelease.keyId <key ARN> [--keyRelease.region <region>]` → KMS `Encrypt` of the 32-byte data key | 06 |

Trusted host (`aws-kms`): `Decrypt` without `Recipient`; the response `Plaintext` is the data key. A key policy with the attestation conditions below denies it.

### `aws-kms-nitro`

1. Signer generates an ephemeral RSA-2048 key pair.
2. `platform.attest({publicKey})`, `publicKey` = DER `SubjectPublicKeyInfo` → signed attestation document (05). The evidence format must be `nitro-cose`, else stop.
3. `kms:Decrypt` with `KeyId`, `CiphertextBlob`, `EncryptionAlgorithm: SYMMETRIC_DEFAULT`, the encryption context, and `Recipient = {AttestationDocument, KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256}`.
4. KMS returns `CiphertextForRecipient` (CMS, below). Signer parses it strictly and decrypts with the private key. Result must be 32 bytes.
5. Discard the key pair.

Refused: a response with a non-empty `Plaintext` (the key policy then releases without attestation); no `CiphertextForRecipient`; another `KeyId`.

| Fact | Source |
| --- | --- |
| `Recipient`: "A signed attestation document from an AWS Nitro enclave or NitroTPM, and the encryption algorithm to use with the public key in the attestation document. The only valid encryption algorithm is `RSAES_OAEP_SHA_256`." Works with "any AWS SDK". | [K1] [K2] |
| `AttestationDocument`: 1 to 262144 bytes | [K2] |
| With `Recipient`: "the response includes a `CiphertextForRecipient` field with the ciphertext encrypted by the public key. The plaintext field is null or empty." `KeyMaterialId` is omitted. | [K3] [K1] |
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
    },
    "StringEquals": {"kms:EncryptionContext:remote-signer-bundle": "1"}
  }
}
```

| Rule | Source |
| --- | --- |
| `ImageSha384` "corresponds to PCR0". "If the request does not include a valid attestation document … permission is denied because this condition is not satisfied." | [K5] |
| PCR values: lower-case hex; `StringEqualsIgnoreCase` in AWS's examples | [K5] [K6] |
| Operators and keys in one `Condition` are ANDed; several values of one key are ORed (two measurements during an upgrade) | [K21] |
| PCR0–2 identify the image, PCR3 the parent's IAM role (05a) | [K7] |
| The parent's role, and everything else on the parent, must have no way to produce ciphertext under the key: not `kms:Encrypt`, `kms:GenerateDataKey*`, `kms:ReEncryptTo` [K19]. AWS's tutorial grants the instance role `kms:Encrypt` [K9 `docs/kmstool.md`]: do not copy that. | Design |
| No other principal may have `kms:Decrypt`. No account-root statement unless IAM policies in the account are trusted: it lets IAM policies grant any action [K22]. | 05a "Locking the policy" |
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
| K9 | aws/aws-nitro-enclaves-sdk-c @ `f2dbc3fb1ab9b4496ff8ebc077d24e5f24265923`: `source/cms.c`, `source/kms.c`, `source/attestation.c`, `include/aws/nitro_enclaves/attestation.h`, `tests/kmstool-enclaves/cms_test.c`, `docs/kmstool.md` |
| K10 | aws/aws-lc @ `5fd7db805da9`: `include/openssl/evp.h` ("`EVP_marshal_public_key` marshals `key` as a DER-encoded SubjectPublicKeyInfo structure (RFC 5280)"), `include/openssl/rsa.h` (`RSA_F4 0x10001`) |
| K11 | RFC 5652, Cryptographic Message Syntax: §3 `ContentInfo`, §6.1 `EnvelopedData`, §6.2.1 `KeyTransRecipientInfo`, §6.3 content encryption and padding — https://www.rfc-editor.org/rfc/rfc5652.txt |
| K12 | RFC 4055: §2.1 hash algorithm identifiers, §4.1 `RSAES-OAEP-params` — https://www.rfc-editor.org/rfc/rfc4055.txt |
| K13 | RFC 3565: §4.1 `id-aes256-CBC`, `AES-IV` — https://www.rfc-editor.org/rfc/rfc3565.txt |
| K14 | AWS KMS API, `Encrypt` — https://docs.aws.amazon.com/kms/latest/APIReference/API_Encrypt.html |
| K15 | AWS KMS, Encryption context — https://docs.aws.amazon.com/kms/latest/developerguide/encrypt_context.html; `kms:EncryptionContext:context-key` — https://docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html |
| K16 | AWS KMS, Key identifiers (key ARN, `mrk-`) — https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html |
| K17 | AWS General Reference, AWS KMS endpoints — https://docs.aws.amazon.com/general/latest/gr/kms.html |
| K18 | AWS KMS, Monitoring requests for Nitro enclaves (CloudTrail fields) — https://docs.aws.amazon.com/kms/latest/developerguide/ct-nitro-enclave.html |
| K19 | AWS KMS API, `ReEncrypt` (`kms:ReEncryptTo` on the destination key) — https://docs.aws.amazon.com/kms/latest/APIReference/API_ReEncrypt.html; `GenerateDataKey` returns a plaintext and an encrypted copy [K4] |
| K20 | AWS KMS, Create a KMS key: "You can distribute the public key of the asymmetric KMS key to allow these users to encrypt data" — https://docs.aws.amazon.com/kms/latest/developerguide/create-keys.html |
| K21 | AWS IAM, Conditions with multiple context keys or values — https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-logic-multiple-context-keys-or-values.html |
| K22 | AWS KMS, Default key policy — https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html; `CreateKey` (`BypassPolicyLockoutSafetyCheck`) — https://docs.aws.amazon.com/kms/latest/APIReference/API_CreateKey.html |
| K23 | aws/aws-nitro-enclaves-nsm-api @ `5378eca8694d` `nsm-lib/src/lib.rs`: `nsm_get_attestation_doc(fd, user_data, user_data_len, nonce_data, nonce_len, pub_key_data, pub_key_len, …)` |

## Memory handling

- Data key and payload buffers zeroed after load.
- `aws-kms-nitro`: the CMS content key and plaintext buffers are zeroed. The ephemeral RSA private key is a Node.js key object: never exported, dropped after the call; Node.js has no call to wipe it (freed with the object).
- `aws-kms` on a trusted host and `bundle create`: the data key crosses the AWS SDK's JSON body as a base64 string, which cannot be zeroed.
- Secret keys held only in the key map. Never logged, never serialized, never in errors.

## Tooling

Run on an operator machine, not on the signer machine. Bundles are write-only for the operator: with an attestation-gated KMS key only a signer can decrypt, so tools create new bundles and never modify existing ones.

`remote-signer bundle create` (06): takes keystores/passwords or raw keys + store config, generates data key, wraps via `KeyRelease.wrap`, writes bundle file. Wraps: `passphrase` (default), `aws-kms` (KMS `Encrypt`, above).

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
