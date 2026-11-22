# Securing the API

Anyone who can send a message to the signing API can ask for signatures. The signer will never produce a slashable one, but it will sign anything else for whoever asks: validator registrations with someone else's fee recipient, for example, or, with the admin role, a voluntary exit.

## What the signer starts with

| API has               | Bound to loopback (`127.0.0.1`, `::1`, `localhost`) | Bound to any other address                            |
| --------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| TLS and bearer tokens | Starts                                              | Starts                                                |
| No TLS, or no tokens  | Starts, with a warning                              | **Refuses to start**, unless `--dangerously-insecure` |

`--dangerously-insecure` is for test networks you control end to end. It allows plain HTTP and an open API on the network.

## TLS

Provide a certificate and its key, in [plaintext mode](./plaintext-mode.md) or in a [bundle](./bundles.md):

```bash
--api.tls.cert cert.pem --api.tls.key key.pem
```

- `cert.pem`: the certificate chain, leaf first.
- `key.pem`: unencrypted PKCS#8 (`-----BEGIN PRIVATE KEY-----`).
- The signer then serves HTTPS only, TLS 1.2 or newer. TLS ends in the signer: a load balancer in front must pass TCP through, not terminate TLS.
- To change the certificate, restart the signer with the new files or a new bundle.

A self-signed certificate for testing:

```bash
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout key.pem -out cert.pem -days 30 \
  -subj "/CN=signer" -addext "subjectAltName=DNS:signer.internal,IP:10.0.0.5"
```

## Bearer tokens

A client proves who it is with `Authorization: Bearer <token>`.

| Role      | May do                                                                            |
| --------- | --------------------------------------------------------------------------------- |
| `signing` | Sign every message type except a voluntary exit; list public keys; attested query |
| `admin`   | Sign a voluntary exit. Nothing else.                                              |

The split exists because an exit cannot be undone and stays valid forever: the token a validator client uses every slot cannot produce one.

Getting tokens:

- `remote-signer bundle create --api.generateTokens` creates one per role and prints them once.
- Or make your own: `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' > signing-token.txt`, then pass `--api.token.signing signing-token.txt`. A token must be at least 43 base64url characters.

The signer stores only SHA-256 hashes of tokens. A role can have several tokens; rotate by adding the new one, switching clients, then removing the old one. Each step is a restart.

| Request                     | Response |
| --------------------------- | -------- |
| No token, or an unknown one | `401`    |
| Valid token, wrong role     | `403`    |

`/upcheck`, `/healthcheck` and the metrics port never need a token.

With no tokens configured, every client has the `signing` role and voluntary exits are refused with `403`.

### Lodestar cannot send a token yet

Lodestar's validator client has no option for an `Authorization` header. Until it does, a lodestar validator client needs a signer **without** tokens, which means loopback, or `--dangerously-insecure` on a network you trust. Tokens work today with `curl` and any client that can set the header.

## Limits on clients

These apply to every client, with or without a token.

| Limit                                 | Value                                       |
| ------------------------------------- | ------------------------------------------- |
| Time to send complete request headers | 2 seconds                                   |
| Time to send a complete request       | 5 seconds                                   |
| Idle time on a kept-alive connection  | 30 seconds                                  |
| TLS handshake                         | 5 seconds                                   |
| Request body                          | 1 MiB                                       |
| Open connections                      | 768; further connections are closed at once |

- With tokens configured, a request without a valid token is answered `401` from its headers. The body is not read.
- The connection limit is for the whole signer, not per client. Anyone who can reach the port can use it up. Put a firewall in front: only your validator clients should be able to connect.

## Metrics port

Plain HTTP, no token, default `127.0.0.1:8008`. It exposes counts and timings, not keys or signatures. Bind it to another address with `--metrics.address` only on a network where that is acceptable.

## What is not protected yet

- The machine. In plaintext mode the keys are on its disk; with a passphrase bundle the passphrase is in its environment. An administrator of the machine can take the keys. Closing this is what the TEE work is for.
- The data directory. A record changed or removed while the signer runs is detected and that key stops signing. But someone who can delete or roll back `--dataDir` **and restart the signer** can make it sign something it signed differently before.
