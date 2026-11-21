# API reference

Base URL: `http://<host>:<port>`, or `https://` when a certificate is configured. Default `http://127.0.0.1:9000`.

| Method | Path                         | Token                             | Purpose                        |
| ------ | ---------------------------- | --------------------------------- | ------------------------------ |
| `POST` | `/api/v1/eth2/sign/{pubkey}` | `signing`, or `admin` for an exit | Sign                           |
| `GET`  | `/api/v1/eth2/publicKeys`    | `signing`                         | List keys                      |
| `GET`  | `/upcheck`                   | none                              | Liveness                       |
| `GET`  | `/healthcheck`               | none                              | Status                         |
| `POST` | `/chainsafe/v1/attested`     | `signing`                         | Has a key attested in an epoch |

Tokens are only checked when configured; see [Securing the API](./security.md).

## Sign

`POST /api/v1/eth2/sign/{pubkey}` with a Web3Signer request body. `{pubkey}` is the 0x-prefixed 48-byte public key.

```bash
curl -X POST http://127.0.0.1:9000/api/v1/eth2/sign/0x9776… \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"type":"RANDAO_REVEAL","fork_info":{…},"signingRoot":"0x…","randao_reveal":{"epoch":"123"}}'
```

Supported `type` values: `AGGREGATION_SLOT`, `AGGREGATE_AND_PROOF`, `AGGREGATE_AND_PROOF_V2`, `ATTESTATION`, `BLOCK_V2`, `DEPOSIT`, `RANDAO_REVEAL`, `VOLUNTARY_EXIT`, `SYNC_COMMITTEE_MESSAGE`, `SYNC_COMMITTEE_SELECTION_PROOF`, `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF`, `VALIDATOR_REGISTRATION`, `EXECUTION_PAYLOAD_ENVELOPE`, `PAYLOAD_ATTESTATION_MESSAGE`, `PROPOSER_PREFERENCES`, `BUILDER_REQUEST_AUTH`, `INCLUSION_LIST`. The old `BLOCK` type is not supported.

- `fork_info` is required for every type except `DEPOSIT`, `VALIDATOR_REGISTRATION` and `BUILDER_REQUEST_AUTH`.
- `signingRoot` is optional. When present it must match what the signer computes from the message, or the request is refused. The signer always signs its own computation, never the supplied root.
- Body limit: 1 MiB.
- Numbers must be unsigned decimal strings without leading zeros, or unsigned JSON integers. Byte values are 0x-hex. A message must re-encode to exactly what was sent: fields the signer does not know are refused.

| Result                                                          | Status | Body                                                                                                     |
| --------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------- |
| Signed, `Accept: application/json`                              | `200`  | `{"signature":"0x…"}`                                                                                    |
| Signed, otherwise                                               | `200`  | `0x…` as `text/plain`                                                                                    |
| Malformed message, wrong network or fork, signing root mismatch | `400`  | `{"code":"BAD_REQUEST","message":"…"}` or `{"message":"…"}`                                              |
| No or unknown token                                             | `401`  |                                                                                                          |
| Token of the wrong role; or an exit with no tokens configured   | `403`  |                                                                                                          |
| Key not held                                                    | `404`  | `{"code":"KEY_NOT_FOUND",…}`                                                                             |
| Slashing protection refuses, or the slot is in the future       | `412`  | `{"code":"SIGNING_REFUSED" \| "EARLY_SIGNING_ATTEMPT",…}`                                                |
| Body too large                                                  | `413`  |                                                                                                          |
| Slashing store failure, internal error                          | `500`  | `{"code":"STORE_UNAVAILABLE" \| "STORE_CORRUPTED" \| "INTERNAL"}`. Details are in the signer's log only. |
| Clock unusable                                                  | `503`  | `{"code":"TIME_UNAVAILABLE"}`                                                                            |

## Public keys

`GET /api/v1/eth2/publicKeys` → `200` `["0x…", "0x…"]`

## Upcheck

`GET /upcheck` → `200` `OK` as text, or `{"status":"OK"}` with `Accept: application/json`. `503` when the signer is not ready.

## Healthcheck

`GET /healthcheck` → `200` or `503` with `{"ready": true, "keyCount": 2}`.

## Attested query

Not part of Web3Signer. Answers from the slashing protection records.

```bash
curl -X POST http://127.0.0.1:9000/chainsafe/v1/attested \
  -H 'content-type: application/json' \
  -d '{"epoch":"123","pubkeys":["0x9776…"]}'
# {"data":[{"pubkey":"0x9776…","attested":"yes"}]}
```

`attested` is `yes`, `no`, or `unknown` (the epoch is older than what the record still covers). At most 4096 keys per request. An unknown key gives `404`.
