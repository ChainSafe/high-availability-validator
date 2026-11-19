# Metrics and logs

## Health

| Check              | Use for                                                |
| ------------------ | ------------------------------------------------------ |
| `GET /upcheck`     | Liveness probe. `200` when ready.                      |
| `GET /healthcheck` | `{"ready": true, "keyCount": N}`; `503` when not ready |

Both are on the API port and need no token.

## Prometheus

```bash
remote-signer start … --metrics --metrics.port 8008 --metrics.address 127.0.0.1
curl http://127.0.0.1:8008/metrics
```

Off by default. Plain HTTP, no token.

| Metric                             | Type      | Labels                   | Meaning                                                                                                                          |
| ---------------------------------- | --------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `signer_ready`                     | gauge     |                          | `1` while serving                                                                                                                |
| `signer_keys_loaded`               | gauge     |                          | Keys held                                                                                                                        |
| `signer_sign_requests_total`       | counter   | `type`, `result`         | Sign requests. `result` is `ok`, a signer code such as `SIGNING_REFUSED`, or an HTTP status such as `400`                        |
| `signer_sign_duration_seconds`     | histogram | `type`                   | Time to answer a sign request                                                                                                    |
| `signer_store_duration_seconds`    | histogram | `op` (`get`, `put`)      | Slashing store call time                                                                                                         |
| `signer_store_cas_conflicts_total` | counter   |                          | Slashing store writes refused because the record had changed since it was read. The signer re-reads and tries again a few times. |
| `signer_lock_keys`                 | gauge     |                          | Records with a signature in progress or waiting                                                                                  |
| `signer_lock_queue_depth`          | histogram |                          | Requests already waiting for the same key when one arrives                                                                       |
| `signer_lock_wait_seconds`         | histogram |                          | Time a request waits for its key                                                                                                 |
| `signer_history_segments_total`    | counter   | `result` (`ok`, `error`) | History file writes                                                                                                              |
| `signer_history_dropped_total`     | counter   |                          | History entries dropped because writes kept failing                                                                              |

Worth alerting on:

- `signer_ready == 0`, or the target is down.
- Any increase of `signer_sign_requests_total{result=~"STORE_.*|INTERNAL|TIME_UNAVAILABLE"}`: the signer cannot sign.
- `signer_sign_requests_total{result="SIGNING_REFUSED"}` increasing: something is asking for slashable signatures. Usually a second validator client with the same keys.
- `signer_keys_loaded` different from what you expect.

## Logs

To standard output, in lodestar's format. `--logLevel` is one of `error`, `warn`, `info` (default), `verbose`, `debug`, `trace`.

- `info`: start, keys loaded, ready, stop.
- `warn`: insecure settings in effect.
- `error`: store and internal failures, with the detail that the API response leaves out.
- `debug`: one line per signed or refused message, with type and public key.

Secret keys, keystore passwords, bearer tokens and message bodies are never logged.
