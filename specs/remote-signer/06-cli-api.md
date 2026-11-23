# 06 — CLI and API

Package `@chainsafe/remote-signer`. CLI built with yargs, same conventions as `@chainsafe/lodestar`.

## Commands

| Command | Purpose |
| --- | --- |
| `remote-signer start` | Run the signer. With `--tee nitro` / `mock`: run the forwarder, which launches the signer (05). |
| `remote-signer enclave` | Hidden. Entrypoint inside a forwarder-launched TEE (05). `--tee nitro` (default) \| `mock` with `--mock.dir`. Takes nothing else: everything arrives as `LaunchConfig`. |
| `remote-signer bundle create` | Build an encrypted bundle (04). Operator machine. Content flags as plaintext mode, plus `--store.type`, `--store.dir`, the `postgres` store flags (below), `--api.generateTokens`, `--out`, `--force`. A bundle holds only the fields its flags describe. |
| `remote-signer postgres init-sql` | Print the SQL that initialises a PostgreSQL store (below). No connection. Operator machine. |
| `remote-signer postgres scram-verifier` | Derive the SCRAM-SHA-256 verifier of the store password (below). No connection. Uploader machine. |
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
| `--tee` | `none` | `none` \| `mock` \| `nitro` |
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

Forwarder only (not passed to the signer):

| Flag | Default | Notes |
| --- | --- | --- |
| `--nitro.eif` | required if nitro | EIF path |
| `--nitro.cid` | `16` | Enclave CID |
| `--nitro.memory` | `2048` | MiB |
| `--nitro.cpus` | `2` | |
| `--probe` | off | The EIF is the hardware probe (05a), not a signer: no `--bundle`. With `mock`: runs the probe as the child process. |
| `--forward.allow` | bundle URI hosts, KMS endpoint | Extra outbound destination, repeatable: `host:port` (TCP) or `host:port/udp`. Host `*`: every host on that port. Store endpoint must be listed (it is inside the bundle), exactly as `store.host:store.port`. NTS servers: TODO 39. Built: the flag only; the defaults come with the AWS clients (TODO 16). |

## PostgreSQL store

`store.type = postgres` (03). Settings and credentials are in the bundle only; there are no `start` flags for it, in plaintext mode either.

```ts
interface PostgresStorePayload {
  type: "postgres";
  /** DNS name or IP address, as handed to platform.dial */
  host: string;
  port: number;
  database: string;
  user: string;
  /** 1 to 1024 printable ASCII characters, no spaces */
  password: string;
  tls?: {
    /** PEM. The only CAs trusted for this connection. */
    ca: string;
    /** Name or IP address the server certificate must be valid for. Default: host. */
    serverName?: string;
  };
  /** Optionally schema-qualified. Defaults: slashing_records, signing_history. */
  slashingTable?: string;
  historyTable?: string;
}
```

`bundle create` flags:

| Flag | Default | Notes |
| --- | --- | --- |
| `--store.type postgres` | | |
| `--store.host`, `--store.database`, `--store.user` | required | |
| `--store.port` | `5432` | |
| `--store.passwordFile` | required | File with the password on one line. No flag takes the password itself. |
| `--store.tls.ca` | | PEM file. Enables TLS. |
| `--store.tls.serverName` | `--store.host` | Needs `--store.tls.ca` |
| `--store.slashingTable`, `--store.historyTable` | `slashing_records`, `signing_history` | |

Connection rules. Built in `node/postgres.ts`; `pg` 8.23.1 is the driver.

| Rule | Detail |
| --- | --- |
| Transport | Every connection is a stream from `platform.dial(host, port)`. With a forwarder: `host:port` must be on `--forward.allow`. |
| TLS | Negotiated by the signer, not the driver: `SSLRequest`, exactly one byte `S`, handshake, then the startup message. TLS 1.2 minimum. `ca` replaces the default trust store. The certificate must name `serverName`. Anything else than `S`: refuse, and never show what the server sent. |
| TLS required | Any TEE except `mock`: `tls` absent refuses to start. `--tee none` and `mock`: `tls` may be absent only for a loopback `host`, or with `--dangerously-insecure`. |
| Authentication | SCRAM-SHA-256 only. A server that asks for a cleartext or MD5 password is refused before anything is sent. With TLS: `SCRAM-SHA-256-PLUS` (channel binding `tls-server-end-point`) when the server offers it. |
| Environment | libpq variables (`PGOPTIONS`, `PGSSLMODE`, `PGPASSWORD`, ...) are removed from the process and their names logged. |
| Pool | 10 connections. Connect 10 s, statement 8 s (server side), query 10 s (client side). The signer's own store timeout stays 2 s (02). |
| Durability check | Every new connection: `synchronous_commit` must be `on` or `remote_apply`, `fsync` must be `on`. Catches a misconfiguration; a hostile server can lie. |
| Errors | `PostgreSQL store <host>:<port>/<database>: <reason> (<SQLSTATE>)`. The password is cut out of every message and stack. |

Initialisation. The signer creates nothing in a PostgreSQL store: no table, no `meta`. A database that is missing or empty is refused, so it cannot become a second signing history for keys that have signed before (11).

| Step | Who | What |
| --- | --- | --- |
| 1 | Uploader | Generates the password. `postgres scram-verifier --passwordFile <f> --out <f>` (mode 0600, default 4096 iterations). Puts the password in the bundle with `bundle create --store.passwordFile`. |
| 2 | Administrator | `CREATE ROLE <role> LOGIN PASSWORD '<verifier>'`. PostgreSQL stores a verifier as given, so the administrator never holds the password. |
| 3 | Administrator | Runs the output of `postgres init-sql --role <role>` with one of `--network`, `--genesisValidatorsRoot`, `--genesisStateFile` (optional `--slashingTable`, `--historyTable`), as the owner of the database. |

`init-sql` output, one transaction, safe to run again (never drops or overwrites):

| Statement | Purpose |
| --- | --- |
| `CREATE TABLE IF NOT EXISTS` × 2 | Schemas of 03 and 03c |
| `REVOKE ALL ... FROM PUBLIC`, `FROM <role>` | Start from nothing |
| `GRANT SELECT, INSERT, UPDATE ON <slashing>` | No `DELETE`, no `TRUNCATE`: slashing records are never removed |
| `GRANT SELECT, INSERT, DELETE ON <history>` | `DELETE` is history retention (03c) |
| `INSERT ... 'meta' ... ON CONFLICT DO NOTHING` | Binds the store to the network |

Boot step 3 for `postgres`, in order. Any failure: exit 1, pool closed, nothing left running.

| Check | Refusal |
| --- | --- |
| Connect, TLS, SCRAM, durability settings | Reason from the table above |
| Server is the primary | `PostgreSQL server is a standby` |
| Both tables exist | `PostgreSQL store has no table ...` |
| Role has the six privileges | `The database role lacks privileges on the store: UPDATE on slashing_records, ...` |
| `meta` exists | `PostgreSQL store has no meta record` |
| `meta` is for this network (`Signer.init`) | `Store meta is bound to a different genesisValidatorsRoot` |

A superuser role starts, with a warning.

Running:

| Event | Behaviour |
| --- | --- |
| Statement fails or times out | That message gets `500` (`STORE_UNAVAILABLE`), no signature. The signer keeps running; the pool opens new connections on the next message. |
| Idle connection dies | Logged at `warn` |
| Stop | After the drain and `signer.close()`: the pool is closed, waiting at most 10 s |
| More than one signer on one store | Supported: compare-and-swap decides (03). No store claim. |

Handoff to infrastructure. What the deployment must provide; read against `feat/aws-terraform` at `60b407c` (single-host test), which creates the database `signer` and no application role.

| Needed | Detail | `feat/aws-terraform` today |
| --- | --- | --- |
| Application role | `CREATE ROLE signer LOGIN PASSWORD '<verifier>'`, no other attribute. The verifier comes from the uploader (`postgres scram-verifier`); send it through stdin, keep it out of SQL logs. Never the password. | Missing |
| Store initialisation | Run the `init-sql` output once as the database owner, after the role exists | Missing |
| `pg_hba.conf` | `hostssl <database> <role> <source> scram-sha-256`. Not `password`, not `md5`, not `trust`: the signer refuses the first two, and `trust` lets anyone on the path in. | `hostssl signer signer 0.0.0.0/0 scram-sha-256` |
| Server TLS | Certificate naming the address in the bundle's `store.host` (IP or DNS name), or the bundle sets `store.tls.serverName`. TLS 1.2 or later. | Node certificate with `IP:<private_ip>`, `DNS:test-signer`; `ssl_min_protocol_version = TLSv1.2` |
| CA for the bundle | The uploader needs the CA certificate (public) for `--store.tls.ca` | `/etc/signer-postgres/tls/ca.crt`. The same CA signs the etcd and Patroni certificates, and one node certificate and key serve all three. |
| Durability | `synchronous_commit = on`, `fsync = on`, and no role or database override | Set in the Patroni bootstrap |
| Forwarder allowlist | `--forward.allow <store.host>:<store.port>`, the same spelling as in the bundle | No forwarder yet |
| Reachability | The forwarder (parent instance) connects to PostgreSQL's listen address. Loopback is not it when PostgreSQL listens on the private IP only. | Listens on `<private_ip>:5432` |
| Ports | PostgreSQL 5432. Patroni's REST API uses 8008, the signer's default `--metrics.port`: different addresses today (private IP vs `127.0.0.1`), pick another metrics port to avoid confusion. | Patroni on `<private_ip>:8008` |
| Backups and restores | Not part of this handoff. A restored database must not be given to a signer without the recovery procedure of 11. | Deferred |

Limits: rows are not encrypted (11 asks for it; not built). A database administrator can read, change, roll back or delete records ([03d](./03d-storage-considerations.md)). Identical-request retry under synchronous replication: [03d](./03d-storage-considerations.md#postgresql-identical-request-retry), open.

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

## Boot

The remote signer is the application around `Signer` (02). `start` handler:

1. Create the `TeePlatform` from `--tee` (05).
2. For each bundle URI: `secretSource.fetch` → `keyRelease.unwrap` → decrypt → merge (04). Plaintext mode: build the payload from flags and files instead.
3. Build `ISlashingStore` and `IHistoryStore` from bundle `store`, on `platform.dial`. Connect. `memory` and `file` create `meta` on a new store; `postgres` requires an initialised store (PostgreSQL store, above).
4. Create the `Clock` (08): `--tee none` → `SystemClock` (trusted host, no time I/O). Any TEE → `QuorumClock`; `await clock.start()`.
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
- `Stopping`: stop accepting, drain in-flight ≤ 5 s, `signer.close()`, close stores.
- Forwarder: exits when the signer exits, with the same success / failure (05).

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
