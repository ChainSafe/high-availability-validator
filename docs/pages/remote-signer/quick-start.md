# Quick start

A signer and a lodestar validator client on the Hoodi testnet, on one machine.

You need: [the signer built](./install.md), a synced Hoodi beacon node, and keystores for validators that have **never signed with another client**.

## 1. Start the signer

```bash
remote-signer start \
  --network hoodi \
  --importKeystores ./keystores \
  --importKeystoresPassword ./password.txt \
  --dataDir ./signer-data
```

- `./keystores`: a directory of EIP-2335 keystore files, such as the output of the staking deposit CLI.
- `./password.txt`: one line, the password of those keystores.
- `./signer-data`: created if missing. Holds slashing protection. Do not delete it.

You should see:

```
warn: Plaintext mode: keys and settings are read from local files, the host is trusted
warn: API serves plain HTTP: no TLS certificate is configured
warn: API accepts messages without a bearer token
info: Keys loaded count=2
info: Remote signer ready host=127.0.0.1, port=9000, tls=false, auth=false, tee=none
```

The three warnings are expected here: the API is only reachable from this machine.

## 2. Check it

```bash
curl http://127.0.0.1:9000/healthcheck
# {"ready":true,"keyCount":2}

curl http://127.0.0.1:9000/api/v1/eth2/publicKeys
# ["0x9776…", "0xa1b2…"]
```

## 3. Start the validator client

Without any keystores of its own:

```bash
lodestar validator \
  --network hoodi \
  --externalSigner.url http://127.0.0.1:9000 \
  --externalSigner.fetch
```

`--externalSigner.fetch` makes lodestar ask the signer which keys it holds.

## 4. Watch it sign

Restart the signer with `--metrics`, then:

```bash
curl -s http://127.0.0.1:8008/metrics | grep signer_sign_requests_total
```

## Stop

`Ctrl-C` or `SIGTERM`. The signer finishes messages in flight (up to 5 seconds) and exits 0.

## Next

- Signer and validator client on different machines: [Securing the API](./security.md).
- Keys not on the signer's disk in the clear: [Encrypted bundles](./bundles.md).
