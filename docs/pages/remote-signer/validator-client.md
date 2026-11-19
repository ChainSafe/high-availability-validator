# Validator client

The signer speaks the Web3Signer API. Only lodestar's validator client is covered by the signer's tests so far: every message type it sends is accepted in the form lodestar sends it. No validator client has yet been run against the signer on a live network.

## Lodestar

```bash
lodestar validator \
  --network hoodi \
  --externalSigner.url http://127.0.0.1:9000 \
  --externalSigner.fetch
```

| Lodestar flag              | Use                                          |
| -------------------------- | -------------------------------------------- |
| `--externalSigner.url`     | The signer's API                             |
| `--externalSigner.fetch`   | Ask the signer for its keys, and keep asking |
| `--externalSigner.pubkeys` | Or list the keys yourself                    |

Do not also give the validator client the keystores. A key must be in one place.

Limits with lodestar today:

- No bearer token: see [Securing the API](./security.md).
- HTTPS with a private CA has not been tried with lodestar. Its client has no CA option, so the certificate must chain to a CA that Node already trusts.

## What happens when the signer says no

| Signer response | Meaning                                                                | What the validator does                                                 |
| --------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `412`           | The message would be slashable, or is for a slot too far in the future | Misses that duty. Correct behaviour.                                    |
| `404`           | The signer does not hold that key                                      | Misses every duty of that key                                           |
| `400`           | Wrong network, wrong fork, or malformed message                        | Misses that duty. Check both sides run the same network and version.    |
| `500`           | Slashing protection could not be read or written                       | Misses duties until fixed. See [Troubleshooting](./troubleshooting.md). |

## Voluntary exits

An exit needs the `admin` role, so it cannot be signed through a signer without tokens. Run the exit command against a signer with tokens configured, using a client that can send the admin token. Lodestar's `validator voluntary-exit` cannot do that yet.
