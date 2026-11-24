# 06 — CLI and API

Package `@chainsafe/remote-signer`. CLI built with yargs, same conventions as `@chainsafe/lodestar`.

## Commands

| Command | Purpose |
| --- | --- |
| `remote-signer start` | Run the signer. With `--tee nitro`: run the forwarder, which launches the signer (05). |
| `remote-signer enclave` | Hidden. Entrypoint inside a forwarder-launched TEE (05). `--tee nitro`. Takes nothing else: everything arrives as `LaunchConfig`. |
| `remote-signer bundle create` | Build an encrypted bundle (04). Operator machine. Content flags as plaintext mode, plus `--store.type`, `--store.dir`, the `dynamodb` store flags ("DynamoDB store", below), `--clock.sources <file>` (JSON array of time sources, 04), `--api.generateTokens`, `--out`, `--force`. A bundle holds only the fields its flags describe. |
| `remote-signer dynamodb table-json` \| `meta-json` \| `policy-json` | Print JSON for the AWS CLI: table definition, network binding item, IAM policy ("DynamoDB store"). Operator machine. Connect to nothing. |
| `remote-signer bundle tls` | Obtain a TLS certificate + key from a provider, write a TLS bundle (04). Operator machine. |
| `remote-signer bundle inspect` | Print bundle header. No decryption. |
| `remote-signer history export` | Merge history + current records into one EIP-3076 file (03c). Read-only store credential. Any machine. |

## `start` options

All flags are untrusted (`LaunchConfig`). Security-relevant settings, including TLS and API tokens, are in the bundle (04). Exception: plaintext mode (below), `--tee none` only.

```ts
interface LaunchConfig {
  tee: string;
  bundleUris: string[];
  /** Bundle bytes for file:// URIs and plain paths, read by the forwarder (05). Base64 on the wire. */
  files: {uri: string; bytes: Uint8Array}[];
  /**
   * Nitro: instance-role credentials, read by the forwarder from the metadata service (05a).
   * For KMS and the bundle source only, at boot only. Never for the store.
   */
  credentials?: {accessKeyId: string; secretAccessKey: string; sessionToken: string};
  api: {host: string; port: number};
  metrics: {enabled: boolean; port: number};
  logLevel: string;
  history: {enabled: boolean; retentionDays: number};
}
```

| Flag | Default | Notes |
| --- | --- | --- |
| `--tee` | `none` | `none` \| `nitro` |
| `--bundle` | required unless plaintext mode | URI, repeatable |
| `--host` | `127.0.0.1` | API bind address |
| `--port` | `9000` | API port. With `--tee nitro`: explicit, not `0`, and different from the metrics port. |
| `--metrics`, `--metrics.port`, `--metrics.address` | `false`, `8008`, `127.0.0.1` | Prometheus, plain HTTP |
| `--logLevel` | `info` | |
| `--history` | `true` | Write the signing history log (03c) |
| `--history.retention` | `0` | Days to keep history. `0` = forever. |
| `--dangerously-insecure` | `false` | `--tee none` only. Allows plain HTTP and an API without tokens on a non-loopback address. Testing. |

### Plaintext mode

No bundle: keys and settings from flags and files, as for a lodestar validator. The host and its disk are trusted. `--tee none` only; any other `--tee` refuses to start. `--bundle` together with any flag below: refuse to start.

| Flag | Default | Notes |
| --- | --- | --- |
| `--importKeystores` | one of the two key sources | Directory or file of EIP-2335 keystores, repeatable. Same lookup as lodestar: recursive, `*.json`, `deposit_data-*.json` skipped. |
| `--importKeystoresPassword` | with `--importKeystores` | File with the password for all keystores. No prompt. |
| `--keystoresDir`, `--secretsDir` | one of the two key sources | One password file per keystore. `<pubkey>/voting-keystore.json` → `<secretsDir>/<pubkey>` (lodestar); `<name>.json` → `<secretsDir>/<name>.txt`, then `<name>` (Teku). |
| `--network` | `mainnet` | Lodestar network name: chain config, `genesisValidatorsRoot`, `genesisTime` |
| `--paramsFile` | | Chain config YAML for a custom network; overrides `--network` values |
| `--genesisStateFile` | | SSZ genesis state: its first 40 bytes are `genesis_time` and `genesis_validators_root` |
| `--genesisValidatorsRoot`, `--genesisTime` | with `--paramsFile`, unless `--genesisStateFile` | Override the state file and the named network |
| `--dataDir` | required | File store: `<dataDir>/slashing`, `<dataDir>/history` (03). One signer per directory. |
| `--api.tls.cert`, `--api.tls.key` | | PEM files. Both or neither. |
| `--api.token.signing`, `--api.token.admin` | | File with one token, repeatable (Authentication, below) |

The flags are read into the same payload object a bundle decrypts to (04); boot continues at step 3. Other store backends need a bundle.

The signer validates `LaunchConfig` as hostile input: unknown fields, wrong types and out-of-range values refuse to start. `tee` must equal the platform the signer was started as.

Forwarder only (not passed to the signer). `--probe` and `--nitro.eif` are refused with `--tee none`, and `--nitro.eif` with `--tee mock`:

| Flag | Default | Notes |
| --- | --- | --- |
| `--nitro.eif` | required if nitro | EIF path |
| `--nitro.cid` | `16` | Enclave CID |
| `--nitro.memory` | `2048` | MiB |
| `--nitro.cpus` | `2` | |
| `--nitro.credentials` | `imds` | `imds`: read the instance-role credentials and send them in `LaunchConfig` (05a). `none`: send none. |
| `--probe` | off | The EIF is the hardware probe (05a), not a signer: no `--bundle`. With `mock`: runs the probe as the child process. |

## `bundle tls` options

| Flag | Default | Notes |
| --- | --- | --- |
| `--provider` | required | `file` \| `aws-acm` \| `aws-pca` \| `gcp-cas` \| `azure-keyvault` (04) |
| `--out` | required | Bundle file to write |
| `--keyRelease.type`, `--keyRelease.keyId`, `--keyRelease.region` | required | Same as `bundle create` |
| `--cert`, `--key` | `file` only | PEM paths |
| `--id` | export / CA providers | Certificate ARN (`aws-acm`), CA ARN (`aws-pca`), CA pool resource name (`gcp-cas`), certificate URL (`azure-keyvault`) |
| `--san` | `aws-pca`, `gcp-cas` | DNS name or IP for the new certificate, repeatable |
| `--days` | `90` | Validity for a newly issued certificate (`aws-pca`, `gcp-cas`) |

Cloud credentials: the provider SDK's default chain on the operator machine.

Rotation: run again → new TLS bundle at the same URI → restart signers one at a time.

## DynamoDB store

`store.type` = `dynamodb` (03 "`dynamodb` in the application", payload in 04). Operator procedure for a first run: `docs/pages/remote-signer/dynamodb-store.md`.

`bundle create` flags:

| Flag | Default | Notes |
| --- | --- | --- |
| `--store.type dynamodb` | | |
| `--store.region` | required | |
| `--store.slashingTable` | required | |
| `--store.historyTable` | required | Another table than `--store.slashingTable` |
| `--store.endpoint` | the Region's public endpoint | `https://host[:port]`; `http://` for DynamoDB Local |
| `--store.ca` | roots built into Node.js | PEM file |
| `--store.accessKeyId` | required | |
| `--store.secretAccessKeyFile` | required | File with the secret on one line. No flag takes the secret. |
| `--store.sessionTokenFile` | | Temporary credentials |

The flags pass the same validation as the decrypted payload (04) before the bundle is written. A `dynamodb` flag without `--store.type dynamodb` is refused.

Commands for the administrator. Each prints JSON to standard output:

| Command | Flags | Output is the input of |
| --- | --- | --- |
| `dynamodb table-json` | Exactly one of `--slashingTable <name>`, `--historyTable <name>` | `aws dynamodb create-table --cli-input-json`, for that table: key schema of 03, `BillingMode` `PAY_PER_REQUEST`, `DeletionProtectionEnabled` true [D2]. Run once per table. |
| `dynamodb meta-json` | `--slashingTable`; one of `--network`, `--genesisValidatorsRoot`, `--genesisStateFile` | `aws dynamodb put-item --cli-input-json`: the `meta` item for the slashing table, condition `attribute_not_exists(pk)`. Binary value as base64, the AWS CLI v2 default [D10]. |
| `dynamodb policy-json` | `--region`, `--account`, `--slashingTable`, `--historyTable` (both required, different), `--pruneHistory` (default true) | `aws iam put-user-policy --policy-document` |

- `table-json` takes the table's role, not a bare name: both definitions are the same today but for the name, and may differ later (03).
- It prints one definition per run because the AWS CLI creates one table per call. It sees one name, so it cannot compare the two; `bundle create`, `policy-json` and the signer do.

Checked: the three `dynamodb` table and item outputs were accepted by AWS CLI 2.42.1 against DynamoDB Local 3.3.2; a second `put-item` failed with `ConditionalCheckFailedException`.

Connection:

| Endpoint | `--tee none` | Any TEE (`hostTrusted` false) |
| --- | --- | --- |
| `https://` | TLS, server verified | TLS, server verified |
| `http://` | Loopback host only, unless `--dangerously-insecure`. Warning at boot. | Refuse to start |

A trusted host may use `http://` because the only plaintext endpoint that exists is an emulator on the same machine: DynamoDB Local has no TLS.

Boot checks (step 3). In order; the first failure exits 1. None changes the store:

| # | Table | Request | Refuses to start when |
| --- | --- | --- | --- |
| 0 | — | None: before anything connects | The two table names are equal, letter case ignored |
| 1 | Both | `DescribeTable` | Table absent (`ResourceNotFoundException`); `TableStatus` not `ACTIVE` or `UPDATING`; key schema not `pk` (HASH, S) + `sk` (RANGE, S); `Replicas` not empty (03); both names have one `TableArn` |
| 2 | Slashing | `GetItem` `meta` (the store's `get`) | No `meta` item |
| 3 | Slashing | `PutItem` `meta` with its own bytes, condition `v` = its version + 1 (the store's `put`) | Anything but `ConditionalCheckFailedException` |
| 4 | History | `Query` on the history partition, first page (the store's `list`) | Any error |
| 5 | History | `PutItem` of the item `pk` = `history`, `sk` = `history/boot-check`, condition `pk = :never` with `:never` = `boot-check` | Anything but `ConditionalCheckFailedException` |
| 6 | History | `DeleteItem` of the same key, same condition. Only when the signer will prune: `--history` and `--history.retention` > 0. | Anything but `ConditionalCheckFailedException` |
| 7 | Slashing | `Signer.init` (step 5) | `meta` of another network |

- Checks 3, 5 and 6 prove a write permission without a write: the request is authorised, then refused for its condition.
- The condition of 5 and 6 holds for no item: an item under the partition key `history` cannot have another partition key. No segment is named `history/boot-check`: a segment name continues with an epoch number (03c). The item is never created.
- The history class has no request that leaves the table unchanged, so 5 and 6 are requests of the boot check's own. They rely on the history class's partition key; a unit test compares it with what the class writes.
- Check 6 follows the launch setting, not the bundle: a signer that never prunes may run with a key that cannot delete (`--no-pruneHistory`).
- Not verified: that AWS answers an unauthorised conditional write with `AccessDeniedException` before it evaluates the condition. DynamoDB Local has no access control; it does refuse 3, 5 and 6 with `ConditionalCheckFailedException`.

Every check also fails on a refused access key, a missing permission, an unverified certificate or an unreachable endpoint:

| Error name | Message says | Source of the name |
| --- | --- | --- |
| `UnrecognizedClientException`, `IncompleteSignatureException`, `MissingAuthenticationTokenException` | Access key refused: check `store.credentials` | D3 |
| `IncompleteSignature` | Same | D4 |
| `InvalidSignatureException` | Same | SDK source (`@smithy/core` 3.40.0, retry constants). Not in D3 or D4. |
| `ExpiredTokenException` | Temporary credentials expired: new bundle | D4 |
| `AccessDeniedException` | Which `dynamodb:` action on which table; points to `dynamodb policy-json` | D3, D4 |
| other | Endpoint, table, operation, error name and message | |

- Messages and logs show the access key ID's last 4 characters, never the secret or the session token.
- Warnings, no refusal: table without deletion protection; temporary credentials; plaintext endpoint.
- D3 and D4 disagree on the HTTP status of `AccessDeniedException` and `UnrecognizedClientException` (400 / 403). The signer matches the name only.

IAM policy of the store's access key. Identity-based (`dynamodb policy-json`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SignerSlashingRecords",
      "Effect": "Allow",
      "Action": ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:<region>:<account>:table/<slashing table>"
    },
    {
      "Sid": "SignerHistory",
      "Effect": "Allow",
      "Action": ["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"],
      "Resource": "arn:aws:dynamodb:<region>:<account>:table/<history table>"
    }
  ]
}
```

| Action [D5] | Slashing table | History table |
| --- | --- | --- |
| `dynamodb:DescribeTable` | Boot check 1 | Boot check 1 |
| `dynamodb:GetItem` | Read a record; `meta` | Not granted: the signer never reads a segment back |
| `dynamodb:PutItem` | Conditional write of a record | Append a segment |
| `dynamodb:Query` | Not granted | Highest sequence number before an append; list for pruning |
| `dynamodb:DeleteItem` | Not granted: a record is never deleted | Pruning, only with `--history.retention` > 0. `--no-pruneHistory` leaves it out. |

- No `UpdateItem`, `Scan`, batch or transaction action, no table management, on either table.
- No condition keys: the tables themselves keep the key from deleting or listing records.
- ARN partition by Region: `aws`, `aws-cn` (`cn-`), `aws-us-gov` (`us-gov-`), `aws-eusc` (`eusc-`) [S2 of 03].
- Not verified: the policy has not been evaluated by IAM. Boot checks 1 to 6 fail with the missing action if it is too narrow.

| # | Source. Fetched 2026-11-24. |
| --- | --- |
| D2 | DynamoDB API Reference, CreateTable — https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_CreateTable.html; TableDescription — https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TableDescription.html |
| D3 | DynamoDB Developer Guide, Error handling with DynamoDB — https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Programming.Errors.html |
| D4 | DynamoDB API Reference, Common Error Types — https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/CommonErrors.html |
| D5 | Service Authorization Reference, Actions, resources, and condition keys for Amazon DynamoDB — https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazondynamodb.html |
| D10 | AWS CLI User Guide, Configuration and credential file settings (`cli_binary_format`) — https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html |

## Boot

The remote signer is the application around `Signer` (02). `start` handler:

1. Create the `TeePlatform` from `--tee` (05).
2. For each bundle URI: `secretSource.fetch` → `keyRelease.unwrap` → decrypt → merge (04). Plaintext mode: build the payload from flags and files instead.
3. Build `ISlashingStore` and `IHistoryStore` from bundle `store`, on `platform.dial`. Connect. `memory`, `file`: create `meta` on a new store. `dynamodb`: boot checks ("DynamoDB store"); nothing is created.
4. Create the `Clock` (08). Trusted host and no bundle `clock` → `SystemClock` (no time I/O). Any TEE, or a bundle `clock` → `QuorumClock` on one `NtsTimeSource` per operator, through `platform.dial` and `platform.dialDatagram`: key exchange with every source, then up to 5 rounds 2 s apart. No quorum → exit 1, with the reason per operator.
5. `await Signer.init({network, store, history, clock, ...})` with values from the bundle. Verifies the store and the clock.
6. Decrypt keystores; `signer.addKey` for each key. Duplicate pubkey across bundles: fail. Zero plaintext buffers.
7. If the bundle has `interchange`: `new SlashingInterchange({store, genesisValidatorsRoot}).import(...)` (03, Q3).
8. Start the API server on `platform.listen` with bundle `api.tls`.

Any failure: exit 1.

## TLS

| Bundle `api` | `--tee none` | Any TEE |
| --- | --- | --- |
| `tls` set | HTTPS | HTTPS |
| `tls` absent | HTTP; loopback only unless `--dangerously-insecure` | Refuse to start |

TLS ends in the signer on every platform (D6). Load balancers must pass TCP through.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Booting: start
  Booting --> Ready: boot steps ok, API listening
  Booting --> Failed: error / timeout
  Ready --> Failed: fatal error
  Ready --> Stopping: SIGINT / SIGTERM
  Stopping --> [*]: exit 0
  Failed --> [*]: exit 1
```

- API port opens only in `Ready`.
- No in-process restart. Process supervisor (systemd, k8s) restarts the signer, or the forwarder on Nitro.
- `Stopping`: stop accepting, drain in-flight ≤ 5 s, `signer.close()`, close stores (`dynamodb`: client and agents destroyed).
- Forwarder: exits when the signer exits, with the same success / failure (05). A signal while it is still launching the signer ends the launch at once, exit 1.

## Web3Signer API

| Method | Path | Response |
| --- | --- | --- |
| `POST` | `/api/v1/eth2/sign/{identifier}` | See below |
| `GET` | `/api/v1/eth2/publicKeys` | `200` JSON array of 0x-hex pubkeys |
| `GET` | `/upcheck` | `200` when `Ready`, else `503`. `OK` as text; `{"status":"OK"}` with `Accept: application/json` (lodestar's client requires JSON). |
| `GET` | `/healthcheck` | `200` / `503` JSON with signer status |

Not implemented (`404`): `/reload`, keymanager API, eth1 signing.

Sign response mapping:

| Outcome | Status | Body |
| --- | --- | --- |
| Success, `Accept: application/json` | `200` | `{"signature":"0x.."}` |
| Success, otherwise | `200` | `0x..` as `text/plain` |
| `BAD_REQUEST` | `400` | |
| `KEY_NOT_FOUND` | `404` | |
| Role not allowed for this `type` | `403` | |
| `SIGNING_REFUSED`, `EARLY_SIGNING_ATTEMPT` | `412` | |
| `STORE_UNAVAILABLE`, `STORE_CORRUPTED`, `INTERNAL` | `500` | |
| `TIME_UNAVAILABLE` | `503` | No usable bounded time; retry after recovery |

Request handling: authentication from the headers, before the body is read (`onRequest`); then body ≤ 1 MiB, JSON parse, pick the `Signer` method for `type` (02, Methods table; unknown `type` → `400`), convert the payload to that method's typed arguments with lodestar `fromJson` (failure → `400`), pass `fork_info` and `signingRoot` as the method's arguments, call the method. `fork_info` missing for a type that requires it → `400`. JSON field names and `version` wrappers per type mirror Lodestar's `externalSignerClient.ts`.

Scalars: lodestar's `fromJson` decodes `"-1"`, `"12abc"` and `1.5`. Before `fromJson`, every scalar in the payload and in `fork_info` must be 0x-hex, an unsigned decimal string without leading zeros, an unsigned safe integer or a boolean; else `400`. A versioned payload's `version` must be the fork at the message's slot; else `400`.

Error body: `{"code": "<SignerErrorCode>", "message": ".."}`. For `5xx` the message is the code only; details go to the log.

A decoded message must re-encode (`toJson`) to the JSON that was sent, apart from unsigned JSON integers for decimal strings and hex letter case; else `400`. Wrapper objects read field by field (`beacon_block`, `deposit`, `fork_info`, versioned wrappers, ...) refuse unknown fields. `beacon_block` with both `block_header` and `block` → `400`. Client-supplied values in error messages and logs are cut at 64 characters.

Server: fastify (as lodestar), fed connections from `platform.listen` (05). The server never listens, so Node's connection check is started by hand (`server.emit("listening")`); without it no header or request timeout applies. Limits: headers 2 s, request 5 s, keep-alive 30 s (longer than a slot, so a validator client keeps its connections), TLS handshake 5 s, 768 open connections.

`store.type: memory` refuses to start without `--dangerously-insecure`.

### Roles (D21)

Enforced by the API server before calling the `Signer` method. `Signer` has no access control.

| Role | May request |
| --- | --- |
| `signing` | Every `type` except `VOLUNTARY_EXIT`; `publicKeys`; `attested` |
| `admin` | `VOLUNTARY_EXIT` only |

- An exit is irreversible and valid forever, so the credential a validator client uses every slot cannot produce one.
- `VALIDATOR_REGISTRATION` is ordinary signing: `signing` role, content not checked.

### Authentication (Q11)

Bearer token: `Authorization: Bearer <token>`. Payload `api.auth` (04) lists SHA-256 hashes of the accepted tokens per role.

- Token: ≥ 32 random bytes, base64url. `remote-signer bundle create` generates them and prints each once.
- Check: SHA-256 of the presented token, constant-time compare against every hash of every role. No match or no header → `401`. Match with a role the request is not allowed → `403`.
- `/upcheck`, `/healthcheck` and the metrics port need no token.

| Payload `api.auth` | `--tee none` | Any TEE |
| --- | --- | --- |
| set | Token required | Token required |
| absent | No authentication; loopback only unless `--dangerously-insecure`. Every request has the `signing` role, `VOLUNTARY_EXIT` → `403`. | Refuse to start |

Lodestar's external signer client sends no `Authorization` header (`externalSignerClient.ts`, lodestar `8bada2d599`). Until it does, a stock lodestar validator client needs a signer without `api.auth`.

### Extension: attested query (D18)

Not part of the Web3Signer API. For HA validator cluster members (ledger-aware doppelganger detection). Stock validator clients never call it.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/chainsafe/v1/attested` | `{"epoch": "123", "pubkeys": ["0x..", ...]}` | `200` `{"data": [{"pubkey": "0x..", "attested": "yes" \| "no" \| "unknown"}]}` |

- Max 4096 pubkeys per request. Unknown pubkey → `404`. Store failure → `500`.
- Signer reads `attestation/<pubkey>` for each key (03 `hasAttestedInEpoch`), ≤ 32 concurrent reads.
- Same TLS as the signing API.

## Metrics

Served by the signer on `platform.listen(metricsPort)`. Plain HTTP; crosses the forwarder on Nitro. No secrets.

| Metric | Type | Labels |
| --- | --- | --- |
| `signer_sign_requests_total` | counter | `type`, `result` |
| `signer_sign_duration_seconds` | histogram | `type` |
| `signer_store_duration_seconds` | histogram | `op` |
| `signer_store_cas_conflicts_total` | counter | |
| `signer_keys_loaded` | gauge | |
| `signer_ready` | gauge | |
| `signer_history_segments_total` | counter | `result` |
| `signer_history_buffer_entries` | gauge | |
| `signer_history_dropped_total` | counter | |
| `signer_lock_keys` | gauge | |
| `signer_lock_queue_depth` | histogram | |
| `signer_lock_wait_seconds` | histogram | |

`signer_lock_*`: the in-process lock per slashing record key (03). `keys` = keys with a held or queued call. `queue_depth` = calls ahead for the same key when a call arrives. `wait_seconds` = time a call waits for the lock.

No pubkeys or request content in labels or logs above `debug`.

## Logging

- Lodestar logger to stdout. On Nitro the entrypoint redirects it to the forwarder (05).
- Never contains secrets.
