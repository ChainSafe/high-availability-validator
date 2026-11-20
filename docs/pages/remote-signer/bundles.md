# Encrypted bundles

Each bundle is an independently encrypted object holding part of the signer configuration. Separate validator keys, safety configuration, TLS material and authorization hashes so each can have its own source, encryption key and update lifecycle.

Passphrase release and ordinary AWS KMS release on a trusted host are implemented. Neither protects against an operator controlling that host. Nitro attestation/recipient decryption remains unimplemented and fails closed; AWS KMS never falls back to ordinary decryption for a TEE.

## Create

On your own machine, not on the signer machine:

```bash
export REMOTE_SIGNER_PASSPHRASE='a long passphrase'

remote-signer bundle create \
  --out bundle.json \
  --network hoodi \
  --store.type file --store.dir /data \
  --importKeystores ./keystores \
  --importKeystoresPassword ./password.txt \
  --api.tls.cert cert.pem --api.tls.key key.pem \
  --api.generateTokens
```

Output:

```
Wrote bundle.json: network, api, keys, store (2 keys)
Bearer tokens, shown once. The bundle holds only their hashes.
  signing: 3q2-7w…
  admin:   Zm9v…
```

- The key, network and API flags are the ones of [plaintext mode](./plaintext-mode.md).
- `--store.dir` is a path on the **signer** machine.
- `--api.generateTokens` creates one token per role. Save them now; they cannot be recovered from the bundle. To use tokens you already have, pass `--api.token.signing` / `--api.token.admin` files instead.
- The file is written with mode `0600` and is never overwritten without `--force`.

A bundle contains only what its flags describe. A bundle is never edited: to change something, create a new one.

## Start from a bundle

```bash
export REMOTE_SIGNER_PASSPHRASE='a long passphrase'
remote-signer start --bundle /etc/signer/bundle.json --host 0.0.0.0
```

`--bundle` accepts a path, `file://`, `awssm://REGION/SECRET_ID`, or `ssm://REGION/absolute/path`. Cloud URIs can pin an immutable `?version=VERSION` (Secrets Manager version ID or positive SSM version number). The normal AWS SDK credential chain is used on a trusted host. Every source must return a complete inner encrypted envelope; SecureString decryption alone is not enough.

## Several bundles

`--bundle` is repeatable. A common split is one bundle with the keys and one with the TLS certificate, so that renewing the certificate never touches the keys:

```bash
remote-signer bundle create --out keys.json --network hoodi --store.type file --store.dir /data \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt
remote-signer bundle create --out tls.json --api.tls.cert cert.pem --api.tls.key key.pem --api.generateTokens

remote-signer start --bundle keys.json --bundle tls.json --host 0.0.0.0
```

Rules when bundles are combined:

- Keys are added together. The same key in two bundles stops the start.
- Network and store settings must each appear at least once and agree wherever repeated.
- TLS, signing-token hashes and admin-token hashes can each come from separate bundles. Repeated values must agree; conflicting token sets are not combined. API settings may be absent.
- All bundles are loaded at startup. Changes take effect on a subsequent start, not by hot reload.

Use separate release keys for separate categories; splitting files alone does not separate their decryption authority.

## Offline AWS KMS encryption

Use an exported KMS RSA-4096 public key and independently verified SHA-256 fingerprint of its SPKI DER encoding:

```bash
remote-signer bundle create --out keys.json \
  --keyRelease.type aws-kms \
  --keyRelease.keyArn arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111 \
  --keyRelease.publicKey wrapping-public.pem \
  --keyRelease.publicKeySha256 VERIFIED_SPKI_SHA256 \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt
```

Replace the placeholder fingerprint using a trusted independent channel. This command encrypts locally without contacting AWS. It wraps the fresh AES data key with RSAES_OAEP_SHA_256. It cannot decrypt a bundle. Use an exact key ARN, never a mutable alias. Transfer only the resulting envelope to the publisher's online environment.

Publish envelopes in Secrets Manager (64 KiB limit) or SSM SecureString (8 KiB for advanced parameters). Their outer storage key is a separate symmetric key; the inner release key is RSA. The service API returns the inner envelope, which the signer must still decrypt. Console/Terraform plaintext entry is outside the HSE custody model.

The `aws-kms` header is:

```json
{"type":"aws-kms","keyArn":"arn:aws:kms:REGION:ACCOUNT:key/UUID","encryptionAlgorithm":"RSAES_OAEP_SHA_256"}
```

Public-key encryption does not authenticate who created the payload. Custodian signatures, replay protection and store binding still need implementation before HSE signing is enabled. The infrastructure design records that boundary explicitly.

## Inspect

```bash
remote-signer bundle inspect bundle.json
```

Prints how the bundle is unlocked and its sizes. It does not decrypt, and does not need the passphrase.

## What is in the file

```json
{
  "version": 1,
  "keyRelease": { "type": "passphrase", "kdf": "scrypt", "salt": "…", "logN": 17, "r": 8, "p": 1 },
  "encryptedDataKey": "…",
  "nonce": "…",
  "ciphertext": "…"
}
```

The content is encrypted with AES-256-GCM under a fresh random data key. The data key is wrapped with scrypt-derived passphrase encryption or offline RSA public-key encryption. Authenticated ciphertext corruption is rejected; encryption does not by itself prevent replacement with a different valid envelope or replay of an older one.

## Limits today

- Nitro attestation/recipient decryption and enclave cloud transport are not implemented.
- Cloud slashing/history-store configuration and separate store-credential binding are not implemented in the CLI.
- Custodian-authenticated safety manifests and anti-replay remain prerequisites for HSE use.
- Slashing protection import inside a bundle is refused.
