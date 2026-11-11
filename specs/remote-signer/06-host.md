# 06 — Host

Untrusted process. Package `@chainsafe/remote-signer`. CLI built with yargs, same conventions as `@chainsafe/lodestar`.

## Commands

| Command | Purpose |
| --- | --- |
| `remote-signer start` | Run the signer |
| `remote-signer bundle create` | Build an encrypted bundle (04). Operator machine. |
| `remote-signer bundle inspect` | Print bundle header. No decryption. |
| `remote-signer history export` | Merge history + current records into one EIP-3076 file (03c). Read-only store credential. Any machine. |

## `start` options

| Flag | Default | Notes |
| --- | --- | --- |
| `--tee` | `none` | `none` \| `mock` \| `nitro` |
| `--bundle` | required | URI, repeatable |
| `--host` | `127.0.0.1` | API bind address |
| `--port` | `9000` | API port |
| `--tls.cert`, `--tls.key` | none | Enables HTTPS |
| `--tls.clientCa` | none | Enables mTLS; client cert required |
| `--metrics`, `--metrics.port` | `false`, `8008` | Prometheus |
| `--logLevel` | `info` | |
| `--history` | `true` | Write the signing history log (03c) |
| `--history.retention` | `0` | Days to keep history. `0` = forever. |
| `--nitro.eif` | required if nitro | EIF path |
| `--nitro.cid` | `16` | Enclave CID |
| `--nitro.memory` | `2048` | MiB |
| `--nitro.cpus` | `2` | |
| `--proxy.allow` | derived from bundle URIs + KMS region | Extra `host:port`, repeatable. Store endpoint must be listed (host cannot read it from the bundle). |

Plain HTTP is allowed only on loopback unless `--insecure` is set.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Launching: start
  Launching --> Initializing: TEE up, channel connected
  Initializing --> Ready: signer.start() ok
  Launching --> Failed: error / timeout
  Initializing --> Failed: error
  Ready --> Failed: channel closed / core exited
  Ready --> Stopping: SIGINT / SIGTERM
  Stopping --> [*]: exit 0
  Failed --> [*]: exit 1
```

- API port opens only in `Ready`.
- No in-process restart of the core. Process supervisor (systemd, k8s) restarts the host.
- `Stopping`: stop accepting, drain in-flight ≤ 5 s, `signer.stop()`, terminate TEE.

## Web3Signer API

| Method | Path | Response |
| --- | --- | --- |
| `POST` | `/api/v1/eth2/sign/{identifier}` | See below |
| `GET` | `/api/v1/eth2/publicKeys` | `200` JSON array of 0x-hex pubkeys |
| `GET` | `/upcheck` | `200` `OK` when `Ready` |
| `GET` | `/healthcheck` | `200` / `503` JSON with signer status |

Not implemented (`404`): `/reload`, keymanager API, eth1 signing.

### Extension: attested query (D18)

Not part of the Web3Signer API. For HA validator cluster members (ledger-aware doppelganger detection). Stock validator clients never call it.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/chainsafe/v1/attested` | `{"epoch": "123", "pubkeys": ["0x..", ...]}` | `200` `{"data": [{"pubkey": "0x..", "attested": "yes" \| "no" \| "unknown"}]}` |

- Max 4096 pubkeys per request. Unknown pubkey → `404`. Store failure → `500`.
- Core reads `attestation/<pubkey>` for each key (03 `hasAttestedInEpoch`), ≤ 32 concurrent reads.
- Same TLS / mTLS as the signing API.
- The answer passes through the untrusted host. A forged answer can only weaken doppelganger detection; it cannot cause a signature.

Sign response mapping:

| Outcome | Status | Body |
| --- | --- | --- |
| Success, `Accept: application/json` | `200` | `{"signature":"0x.."}` |
| Success, otherwise | `200` | `0x..` as `text/plain` |
| `BAD_REQUEST` | `400` | |
| `KEY_NOT_FOUND` | `404` | |
| `SLASHING_REFUSED`, `POLICY_REFUSED` | `412` | |
| `STORE_UNAVAILABLE`, `INTERNAL` | `500` | |

Host: size limit (body ≤ 1 MiB), JSON parse, convert to typed `SignRequest` with lodestar `fromJson` (failure → `400`), SSZ-encode for RPC (02). Security validation happens only in the core.

Server: fastify (as lodestar).

## Metrics

| Metric | Type | Labels |
| --- | --- | --- |
| `signer_sign_requests_total` | counter | `type`, `result` |
| `signer_sign_duration_seconds` | histogram | `type` |
| `signer_rpc_duration_seconds` | histogram | `method` |
| `signer_keys_loaded` | gauge | |
| `signer_ready` | gauge | |
| `signer_proxy_connections_total` | counter | `target`, `result` |
| `signer_history_segments_total` | counter | `result` |
| `signer_history_buffer_entries` | gauge | |
| `signer_history_dropped_total` | counter | |

Core-side metrics (store latency, CAS conflicts, slashing refusals) are returned through `status()` and re-exported by the host. No pubkeys or request content in labels or logs above `debug`.

## Logging

- Host: lodestar logger.
- Core: logs sent to host as RPC `log` notifications (02). Never contains secrets.
