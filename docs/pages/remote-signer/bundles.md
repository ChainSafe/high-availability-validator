# Encrypted bundles

A bundle is one encrypted file that holds what the signer needs: keys, network, where slashing protection lives, the TLS certificate and the accepted bearer tokens. The signer machine stores only the encrypted file.

Today a bundle is unlocked with a passphrase. That protects the keys at rest, and no more: anyone with the file and the passphrase has the keys. Unlocking by a cloud KMS that only answers a verified TEE is the purpose of the format and is not built yet.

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
- `--store.type dynamodb` keeps the records in DynamoDB tables several signers can share: [DynamoDB store](./dynamodb-store.md).
- `--store.dir` is a path on the **signer** machine. `--store.type memory` keeps nothing across a restart and is for tests: `start` refuses such a bundle without `--dangerously-insecure`.
- `--api.generateTokens` creates one token per role. Save them now; they cannot be recovered from the bundle. To use tokens you already have, pass `--api.token.signing` / `--api.token.admin` files instead.
- The file is written with mode `0600` and is never overwritten without `--force`.

A bundle contains only what its flags describe. A bundle is never edited: to change something, create a new one.

## Start from a bundle

```bash
export REMOTE_SIGNER_PASSPHRASE='a long passphrase'
remote-signer start --bundle /etc/signer/bundle.json --host 0.0.0.0
```

The signer removes the passphrase from its own environment once the bundles are open.

`--bundle` takes a path or a `file://` URI.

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
- Network, store and API settings must each appear at least once (API settings may be absent) and be identical wherever they appear.

TLS and tokens are one unit: put them in the same bundle.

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

The content is encrypted with AES-256-GCM under a random key; that key is encrypted under a key derived from the passphrase with scrypt. Changing any byte makes the signer refuse the bundle.

## Limits today

- Unlock method: passphrase only.
- Location: a local file only.
- Slashing protection import inside a bundle is refused.
