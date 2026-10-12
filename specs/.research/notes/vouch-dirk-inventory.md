# Vouch + Dirk feature inventory (HA-focused)

Sources: `vouch/` (ReleaseVersion `1.13.1-dev.3`, `vouch/main.go:126`) and `dirk/` (ReleaseVersion `1.3.0-rc.1`, `dirk/main.go:74`) under `packages/high-availability/.research/`. Two libraries that carry load-bearing HA behaviour were shallow-cloned into the scratchpad at the versions pinned in `vouch/go.mod`: `github.com/wealdtech/go-eth2-wallet-dirk v1.6.0` (Vouch's Dirk client; threshold-signature composition) and `github.com/attestantio/go-eth2-client v0.29.0` (Vouch's beacon-node client; the `multi` failover client). Those are cited as `go-eth2-wallet-dirk/...` and `go-eth2-client/...`; everything else is relative to `.research/`.

Layout: within each numbered heading, Vouch material comes first, followed by a `### Dirk` sub-heading containing only Dirk material. Where a capability is joint, the bullet states which side does what ("Vouch:" / "Dirk:"). **[config]** = viper key(s); **[evidence]** = file:line (exact where the file was read with numbering; otherwise a narrow range). "Unverified" is stated wherever a claim could not be confirmed in code.

---

## 1. Beacon node connectivity and redundancy

### 1.1 Client construction and address resolution (Vouch)

- **Per-address HTTP client, memoised process-wide.** Each beacon node address becomes one `go-eth2-client/http` client, cached by address so that strategies, submitters and the controller share connections. Sets `User-Agent: Vouch/<version>`. **[config]** `beacon-node-address`, `beacon-node-addresses`, `eth2client.timeout` (default 2m), `eth2client.allow-delayed-start` (default true), `eth2client.<address>.timeout`, `eth2client.<address>.log-level`, `reduced-memory-usage` (hierarchical; `eth2client.<address>.reduced-memory-usage`). **[evidence]** `vouch/clients.go:37-68`; defaults `vouch/main.go:248-250`.
- **Multiclient ("simple" style).** If `beacon-node-addresses` is set, the main client is a `go-eth2-client/multi` composed from the individual clients; unreachable addresses are logged and dropped at construction rather than failing startup. **[evidence]** `vouch/main.go:314-327`, `vouch/clients.go:71-112` (drop at 88).
- **Hierarchical resolution.** `util.BeaconNodeAddresses(path)` looks up `<path>.beacon-node-addresses`, strips the last dotted segment and retries, and finally falls back to top-level `beacon-node-addresses`/`beacon-node-address`. Same for `timeout`, `process-concurrency`, `log-level`. **[evidence]** `vouch/util/beaconnodeaddresses.go:24-42`, `vouch/util/timeout.go:25-40`, `vouch/util/concurrency.go`, `vouch/util/config.go:165-181`; `vouch/docs/configuration.md` ("Hierarchical configuration").
- **Per-operation address sets.** Helpers compute the deduplicated, sorted node set per operation, style-aware (e.g. `strategies.attestationdata.best.beacon-node-addresses`). `BeaconNodeAddressesForProposing()` is the union of `strategies.beaconblockproposal.*` and the legacy `strategies.blindedbeaconblockproposal.*` keys. **[evidence]** `vouch/util/config.go:45-163`.

### 1.2 Multiclient failover semantics (go-eth2-client `multi`, used by Vouch)

- **Active = synced.** `synced = !IsSyncing || (HeadSlot==0 && SyncDistance<=1)` from `GET /eth/v1/node/syncing`. **[evidence]** `go-eth2-client/http/service.go:180-276` (formula at 207); `go-eth2-client/multi/service.go` (`New` partitions clients into active/inactive).
- **Ordered failover per call.** `doCall` walks `activeClients` in configured order; on error it does not deactivate for 4xx or context cancel/deadline, otherwise deactivates the client and tries the next; empty responses also fall through. With zero active clients it forces a `recheck` then fails with "no clients to which to make call". **[evidence]** `go-eth2-client/multi/client.go:151-232`.
- **Re-activation.** A monitor rechecks all clients every 30s (each http client also self-pings every 30s); re-activated clients are appended to the end of `activeClients` (matches the docs' "added to the end of the list"). **[evidence]** `go-eth2-client/multi/client.go:30-146`, `go-eth2-client/http/service.go:297-314`.
- **Primary = first active client** (`Address()`), used for event forwarding. **[evidence]** `go-eth2-client/multi/service.go` (`Address()`).
- **Delayed start.** With `eth2client.allow-delayed-start=true` (default) Vouch starts even if no node is synced; docs warn Vouch may then be "active without being able to validate". **[evidence]** `vouch/main.go:250`, `vouch/clients.go:53,100`, `vouch/docs/configuration.md`.
- **Metrics.** `vouch_multi_connections`, `vouch_multi_connection_state` (subsystem `multi`). **[evidence]** `go-eth2-client/multi/metrics.go:50-61`.

### 1.3 Event stream usage (Vouch)

- Controller subscribes to `block` and `head` SSE topics through a dedicated multiclient built from the **attestation-data** node set, so events come only from nodes Vouch attests from. **[evidence]** `vouch/main.go:453-456`, `vouch/services/controller/standard/service.go:183-193`.
- Cache service also subscribes to `block`/`head` on the main client. **[evidence]** `vouch/services/cache/standard/service.go`, `events.go`.
- **Subscribe to all, forward from one.** The multiclient opens streams to every active client and forwards only events whose source equals the current primary; inactive clients are polled every 5s via `/node/syncing` and subscribed once synced. **[evidence]** `go-eth2-client/multi/events.go` (`if h.s.Address() != h.address { return }` in every handler; 5s poll loop).
- **Caveat:** no code re-subscribes a primary whose SSE stream has died while it still answers `/node/syncing`; fast-track would stop until that node is deactivated by a failed call or recheck. Derived from reading `multi/events.go`; no reconnection path visible.

### 1.4 Strategy framework (Vouch)

- "best/majority/latest/combined" styles fire all providers in parallel with a **soft timeout at timeout/2** (return if any/enough responses) and a **hard timeout at `timeout`**. **[config]** `strategies.<name>.<style>.timeout` → hierarchical → `timeout` (default 2s). **[evidence]** `vouch/strategies/attestationdata/best/attestationdata.go:56-61,81-168`, `vouch/main.go:248`.
- "first" styles return the first successful response and cancel the rest. **[evidence]** `vouch/strategies/attestationdata/first/attestationdata.go`.
- Selection metrics: `vouch_strategy_operation_used_total{strategy,provider,operation}`, `vouch_strategy_operation_duration_seconds`; per-provider `vouch_client_operation_requests_total{provider,operation,result}` / `_duration_seconds`. **[evidence]** `vouch/services/metrics/prometheus/client.go:27-125`.

### 1.5 Strategy catalogue (Vouch)

| Strategy | Styles | Config key | Algorithm | Evidence |
|---|---|---|---|---|
| attestationdata | `best` | `strategies.attestationdata.style: best`, `.best.beacon-node-addresses/timeout` | score = `source.epoch + target.epoch + 1/(1 + attSlot − headSlot)`; head slot from block-root→slot cache (term omitted on lookup failure). Rejects nil / target-epoch≠slot-epoch data. Highest wins; first seen wins ties. | `best/score.go:13-54`, `best/attestationdata.go:222-243` |
| attestationdata | `first` | `...style: first` | first response wins. | `first/attestationdata.go` |
| attestationdata | `majority` | `...style: majority`, `strategies.attestationdata.majority.threshold` | group by `HashTreeRoot`; early exit when a group reaches strict majority `requests/2+1`; winner = largest group, tie → higher head slot; **error if count < threshold** (non-majority responses logged). Threshold unset → 0 → any single response passes; validated `0 ≤ threshold ≤ len(providers)`. | `majority/attestationdata.go:44-144,235,312`, `majority/parameters.go:141-146` |
| attestationdata | `combinedmajority` (1.13.0) | `...style: combinedmajority`, `.combinedmajority.threshold` | group by `(source,target,slot)`; inside the winning group pick the head root with most votes (tie → higher slot); same threshold semantics. | `combinedmajority/attestationdata.go:49-174,388-394` |
| attestationdata | `simple` (default) | unset | single multiclient, ordered failover. | `vouch/main.go:1292-1302` |
| aggregateattestation | `best`/`first`/simple | `strategies.aggregateattestation.style` | best: score = set bits / total bits. Docs: node list must be a subset of attestationdata nodes. | `aggregateattestation/best/score.go`, `vouch/main.go:1330-1400` |
| beaconblockproposal | `best`/`first`/simple | `strategies.beaconblockproposal.style`, `.best.timeout`, `.best.execution-payload-factor` (default 0.0005, `main.go:264`) | best: score = `ConsensusValue + ExecutionValue`; rejects zero fee recipient (post-Altair); per-node `{{CLIENT}}` graffiti substitution. `execution-payload-factor` and Altair weights are parsed but **not used** by `score.go` (config drift). | `beaconblockproposal/best/beaconblockproposal.go:45-283`, `best/score.go:13-43`, `best/service.go` |
| beaconblockroot (sync committee head) | `first`/`latest`/`majority`/simple | `strategies.beaconblockroot.style` | latest: highest slot via cache; majority: count roots, early exit at absolute majority, tie → higher slot. | `beaconblockroot/latest/beaconblockroot.go`, `majority/beaconblockroot.go` |
| synccommitteecontribution | `best`/`first`/simple | `strategies.synccommitteecontribution.style` | best: score = `AggregationBits.Count()`. | `synccommitteecontribution/best/score.go` |
| signedbeaconblock | `first` (default)/simple | `strategies.signedbeaconblock.style`, `.first.*` | first; 404/503 treated as benign. | `signedbeaconblock/first/signedbeaconblock.go`, `vouch/main.go:2019-2065` |
| beaconblockheader | `first` (default)/simple | `strategies.beaconblockheader.style` | first; 404/503 benign. | `beaconblockheader/first/beaconblockheader.go`, `vouch/main.go:2067-2113` |
| attestationpool | `combined` (used only by static-delay multiinstance) | `strategies.attestationpool.combined.beacon-node-addresses`, `strategies.attestationpool.timeout` | union by root across nodes; error only if zero nodes respond. | `attestationpool/combined/attestationpool.go`, `vouch/main.go:2119-2142` |
| builderbid | `best` (default)/`deadline` | section 6 | section 6 | `strategies/builderbid/**` |

Not supported: no majority style for proposals/aggregates; no content cross-check of proposals beyond value scoring and zero-fee-recipient rejection.

### 1.6 Submitter (Vouch)

- **Styles.** `submitter.style: multinode` (default; `all` alias) or anything else → `immediate` (submit once via the main client). **[config]** `submitter.style`, `submitter.<op>.multinode.beacon-node-addresses`, `submitter.multinode.timeout`, `submitter.multinode.process-concurrency`; ops `aggregateattestation`, `attestation`, `beaconcommitteesubscription`, `proposal`, `proposalpreparation`, `synccommitteecontribution`, `synccommitteemessage`, `synccommitteesubscription`. **[evidence]** `vouch/main.go:268,1601-1728`.
- **Multinode semantics.** Parallel submit to all configured nodes; **returns on the first success** (sync.Cond) or on `timeout` with "no successful submissions before timeout"; remaining submissions continue in the background. Attestations are chunked via `util.Scatter`. **[evidence]** `vouch/services/submitter/multinode/submitattestations.go:21-105`, `submitproposal.go`, `submitaggregateattestations.go`.
- **Client-specific error tolerance.** Lighthouse `PriorAttestationKnown`/`UnknownHeadBlock`, Nimbus "unknown target" counted as success for attestations; Lighthouse `PriorSyncCommitteeMessageKnown` and Teku duplicates for sync messages; client detected via `/eth/v1/node/version`. **[evidence]** `submitattestations.go:108-147`, `submitsynccommitteemessages.go:95-181`, `helpers.go:22-51`.
- **Proposal preparations and secondary validator registrations** go to every node in the proposing set (bypassing the submitter), tolerating `ErrNotActive`. **[evidence]** `vouch/main.go:507-537,1786-1796`, `vouch/services/proposalpreparer/standard/updatepreparations.go`.

### 1.7 Health / sync handling summary (Vouch)

- Sync awareness is entirely delegated to go-eth2-client (1.2); Vouch has no extra health checks (grep for `SyncState|IsSyncing|syncing` in `vouch/services`, `strategies`, `main.go` returns nothing).
- Startup requires spec/genesis from ≥1 node; waits for genesis if early. **[evidence]** `vouch/main.go:539-572,1747-1770`.
- Disagreement: "best" picks by score, "majority" fails closed below threshold, "first" ignores. A failed strategy fails the duty for that slot; no retry via another strategy.

### Dirk

- Dirk has **no beacon-node connectivity**; it is chain-agnostic and never contacts a beacon node (its only network peers are clients over gRPC and other Dirks for DKG). Chain-specific data (domains, epochs) arrives inside signing requests from Vouch. **[evidence]** `dirk/main.go` (no eth2 client imports), `dirk/services/api/grpc/service.go`.

---

## 2. Signer layer

### 2.1 Account manager options (Vouch)

- **Exactly one** account manager: `accountmanager.dirk` or `accountmanager.wallet`; both configured → startup error. **[evidence]** `vouch/main.go:1116-1119`; `vouch/docs/accountmanager.md`.
- **`dirk`** (recommended; `HasSlashingProtection()==true`). **[config]** `accountmanager.dirk.endpoints` (list of `host:port`, ≥1), `.accounts` (specifiers: `wallet`, `wallet/Validator.*`), `.client-cert`, `.client-key`, `.ca-cert` (majordomo URLs), `.timeout` (default 30s), `.process-concurrency`, `.log-level`. **[evidence]** `vouch/services/accountmanager/dirk/service.go:68-137,504-507`; `vouch/main.go:263`; `vouch/services/accountmanager/dirk/parameters.go`.
- **`wallet`** (local ethdo wallets; `HasSlashingProtection()==false`, startup warning). **[config]** `accountmanager.wallet.locations`, `.accounts`, `.passphrases`. **[evidence]** `vouch/services/accountmanager/wallet/service.go:78-79,423-426`.

### 2.2 Vouch → Dirk connectivity (go-eth2-wallet-dirk)

- **mTLS client.** Vouch loads cert/key/CA through `go-certmanager` into gRPC TLS credentials; one credential set for all endpoints. **[evidence]** `vouch/services/accountmanager/dirk/service.go:140-166`.
- **Connection pooling.** Per-Dirk-address puddle pool (default 128 conns), 128 MB max receive, OTel gRPC stats; `grpc.NewClient` is lazy. **[evidence]** `go-eth2-wallet-dirk/connectionprovider.go:14-108`, `parameters.go:98-99`.
- **Discovery queries ALL endpoints.** `wallet.List` calls `ListAccounts` on every endpoint in parallel (wallet timeout each), merges, de-duplicates regular accounts by pubkey and distributed accounts by composite pubkey, errors only if zero endpoints answered. Each regular account remembers the endpoint that returned it. **[evidence]** `go-eth2-wallet-dirk/grpc.go:91-306`.
- **Refresh cadence (Vouch).** Accounts re-listed a quarter through each epoch (every slot while zero validators known); empty result → old list retained. Wallets fetched in parallel by first path segment. **[evidence]** `vouch/services/controller/standard/accountsrefresher.go`, `vouch/services/accountmanager/dirk/service.go:171-253` (retention 245-249).
- **Validator state (Vouch).** Pubkeys → indices/states via `GET /eth/v1/beacon/states/head/validators`; empty response keeps the previous set. **[evidence]** `vouch/services/validatorsmanager/standard/refreshvalidatorsfrombeaconnode.go`.

### 2.3 Signing paths (Vouch side)

- **Protected vs generic.** If the account implements `AccountProtectingSigner` (Dirk accounts do) Vouch sends the *structured* request (attestation data / block header fields) so Dirk can run slashing rules; otherwise it hashes locally and calls `Sign`. **[evidence]** `vouch/services/signer/standard/helpers.go:27-63`, `signbeaconattestation.go:36-47`, `signbeaconblockproposal.go:36-47`.
- **Batching.** Attestations, slot selections, sync-committee roots/selections/contributions, and registrations use `SignBeaconAttestations` / `SignGenericMulti`. Because Dirk rejects a batch containing the same pubkey twice, Vouch splits into per-account-unique batches and de-duplicates identical `(account, root)` pairs. **[evidence]** `helpers.go:71-248`.
- **Standard vs distributed accounts** are signed in separate serial batches with all-or-none semantics (comment cites avoiding two Vouch instances each getting half). **[evidence]** `helpers.go:251-300`, `signbeaconattestations.go:51-96`.
- **Standard (non-distributed) Dirk account:** request goes to the endpoint that listed it (fallback: first wallet endpoint). Single point of failure per key unless replicated (see Dirk 2.D.7). **[evidence]** `go-eth2-wallet-dirk/grpc.go:785-789`.

### 2.4 Threshold signing end to end (joint; which side does what)

1. **Dirk** (lister) returns, per distributed account, its component pubkey, composite pubkey, `SigningThreshold` and `Participants` (id → host:port) as stored at DKG time. **[evidence]** `dirk/services/api/grpc/handlers/lister/listaccounts.go:60-95`.
2. **Vouch** (library) builds a `distributedAccount` carrying `signingThreshold` and the participant map. Participants come from Dirk's metadata, not from Vouch's `endpoints` list; Vouch must be able to reach every participant. **[evidence]** `go-eth2-wallet-dirk/distributedaccount.go:28-63`.
3. **Vouch** obtains a pooled connection to **every** participant (any acquire failure aborts the request), sends the sign request to all in parallel, and reads responses until `signed >= threshold` or all have responded, counting DENIED/FAILED/UNKNOWN/transport errors. **[evidence]** `go-eth2-wallet-dirk/grpc.go:1113-1235` (loop at 1187).
4. **Dirk** (each participant independently) validates, permission-checks, runs slashing rules against its own DB, and returns a partial signature over its key share (or DENIED/FAILED). **[evidence]** `dirk/services/signer/standard/signbeaconattestation.go`, `signbeaconproposal.go`.
5. **Vouch** recovers the composite signature with `bls.Sign.Recover(signatures, ids)` (Lagrange interpolation over participant IDs derived from `server.id`); `signed < threshold` → error `not enough signatures: %d signed, %d denied, %d failed, %d errored`. **[evidence]** `grpc.go:1222-1233`; ID derivation `dirk/util/bls.go:22-31`.
6. **Batch variant (Vouch)** `thresholdMultiSign`/`thresholdSignBeaconAttestations` supports mixed thresholds per account in one batch, waits until all participants respond or every request has enough shares, recovers per request, and returns nil for any request short of threshold (Vouch then skips that validator with "No signature for validator; not creating attestation"). **[evidence]** `grpc.go:1238-1433`; `vouch/services/attester/standard/attest.go` (`createAttestations`).
7. **Round timeout (Vouch)** = `accountmanager.dirk.timeout` (default 30s). **[evidence]** `grpc.go:1154`, `vouch/main.go:263`.

**Tolerance:** with threshold m of n, up to n−m Dirks may be down/slow/denying and signing completes as soon as m succeed. Vouch adds no retry beyond what the duty scheduling provides.

### 2.5 Multiple Dirk clusters from one Vouch (Vouch)

- `accountmanager.dirk.endpoints` may include Dirks holding different accounts and/or members of threshold groups (docs). Because discovery hits all endpoints and participants come from account metadata, one Vouch can drive several independent clusters provided all members are reachable, all accept the same client cert/CA, and at least one member per cluster is in `endpoints`. **[evidence]** `vouch/docs/accountmanager.md` ("endpoints"), `go-eth2-wallet-dirk/grpc.go:91-215`.
- Not supported: per-endpoint credentials/timeouts; any Vouch-side notion of "cluster".

### Dirk

#### 2.D.1 Product shape and process

- Standalone Go daemon exposing a gRPC API over mandatory mTLS; holds keys in encrypted wallet stores; enforces permissions and slashing rules; optionally participates in DKG with peer Dirks. Single binary, `debian:bookworm-slim` image, Go 1.25, `GOMAXPROCS = NumCPU*8`. **[evidence]** `dirk/main.go:76-160`, `dirk/Dockerfile`, `dirk/go.mod:3`.
- Startup order: stores → unlocker → checker → fetcher (loads and decrypts every wallet/account into memory) → locker → ruler/rules (opens BadgerDB) → lister/signer/peers/process(sender)/accountmanager/walletmanager → gRPC server; `dirk_ready` flips to 1 only after all services start. **[evidence]** `dirk/main.go:280-322,585-755`.
- Dirk does not rescan stores for externally created keys (restart required); DKG-created accounts are added to the in-memory cache live. **[evidence]** `dirk/README.md`; `dirk/services/fetcher/mem/service.go` (`AddAccount`).

#### 2.D.2 API surface (gRPC, `github.com/wealdtech/eth2-signer-api/pb/v1`)

| Service | RPCs | Handler | Notes |
|---|---|---|---|
| `Lister` | `ListAccounts(paths[])` | `dirk/services/api/grpc/handlers/lister/listaccounts.go` | Returns `Accounts[]` and `DistributedAccounts[]` (uuid, name, pubkey, composite pubkey, signing threshold, participants); each account filtered by `Access account` permission and rules. |
| `Signer` | `Sign`, `Multisign`, `SignBeaconAttestation`, `SignBeaconAttestations`, `SignBeaconProposal` | `handlers/signer/*.go` | Account addressed by name (`wallet/account`) or pubkey. Each returns state SUCCEEDED/DENIED/FAILED/UNKNOWN. |
| `AccountManager` | `Lock`, `Unlock`, `Generate(account, passphrase, signing_threshold, participants)` | `handlers/accountmanager/*.go` | `Generate` drives DKG (or plain generation when participants=1) and returns pubkey + participant endpoints. |
| `WalletManager` | `Lock`, `Unlock` | `handlers/walletmanager/*.go` | Wallet-level lock state. |
| `DKG` (receiver) | `Prepare`, `Execute`, `Commit`, `Abort`, `Contribute` | `handlers/receiver/*.go` | Peer-to-peer; caller must be a configured peer (CN match). |

Interceptors on every unary call: request-ID tag, source-IP tag, client-CN tag (from the verified peer certificate). **[evidence]** `dirk/services/api/grpc/service.go` (`createServer`), `interceptors/reqid.go`, `sourceip.go:22-44`, `clientinfo.go:22-47`, `handlers/helpers.go:22-35` (`GenerateCredentials`).

#### 2.D.3 Cluster deployment (peers, ids, certificates)

- **Identity.** Each instance has a unique numeric `server.id` (used directly as its BLS participant ID) and a `server.name` that must equal the DNS SAN/CN of its server certificate. **[config]** `server.id`, `server.name`, `server.listen-address`, `certificates.server-cert`, `certificates.server-key`, `certificates.ca-cert`. **[evidence]** `dirk/main.go:97-99,691-700,758-782`, `dirk/util/bls.go`, `dirk/docs/getting_started.md` ("Creating certificates").
- **Peers.** Static map `peers: {<id>: <name>:<port>}` that must include the instance itself; names must be unique; port must be non-zero. Used only for DKG participant selection and peer authentication. **[evidence]** `dirk/main.go:507-530`, `dirk/services/peers/static/service.go:36-72`.
- **Peer authentication.** Dirk-to-Dirk calls use each instance's *server* cert as client cert (`sender/grpc` composes credentials from server cert/key/CA, TLS 1.3). The receiver maps the caller's CN to a peer ID via `peers`; unknown CN → "unknown sender" rejection. Therefore all Dirks in a cluster must share a CA (or trust each other's CAs) and appear in each other's `peers`. **[evidence]** `dirk/services/sender/grpc/service.go` (`composeCredentials`), `dirk/services/api/grpc/handlers/receiver/helpers.go:22-34`, `dirk/docs/distributed_key_generation.md`.
- **Wallet stores.** Each instance has its own `stores[]` (filesystem / s3 / scratch; optional store `passphrase`); the distributed wallet must exist on every participant before DKG (`ethdo wallet create --type=distributed` per instance in the docs). **[evidence]** `dirk/core/stores.go:47-187`, `dirk/docs/distributed_key_generation.md` ("Setting up Dirk").
- **Docs guidance:** instances "should be on different servers for both security and availability"; `dirk` "is best used with multiple instances and distributed keys". **[evidence]** `dirk/docs/distributed_key_generation.md`, `dirk/README.md`.

#### 2.D.4 Threshold m-of-n: configuration and enforcement

- **Configured per account at generation time, not in config files.** The client supplies `signing_threshold` and `participants` in `Generate` (e.g. `ethdo account create --signing-threshold=2 --participants=3`). Dirk enforces `participants ≥ 1`, `threshold ≤ participants`, and **`threshold > participants/2`** (strict majority; 1-of-3 refused); `participants == 1` produces a normal (non-distributed) key. **[evidence]** `dirk/services/process/standard/generate.go:30-40,78-88`, `dirk/services/accountmanager/standard/generate.go:56-62`.
- **Participant selection.** `Suitable(n)` takes the first n peers from the static map (Go map iteration order, effectively arbitrary); fails with "not enough suitable peers". **[evidence]** `dirk/services/peers/static/service.go:105-130`.
- **Protocol.** Initiator sends `Prepare` (account, passphrase, threshold, participant list) to every participant; each generates a degree-(m−1) polynomial, per-participant secret shares and a verification vector (`contribution`). `Execute`: each participant pushes its shares to peers with higher IDs via `Contribute`, verifying received shares against the peer's verification vector; the callee returns its own share for the caller. `Commit`: each participant checks it holds shares and vectors from all n, sums shares into its private key share, sums vectors into the composite verification vector, stores the account in the distributed wallet (keystore v4 encryption with the DKG passphrase or `process.generation-passphrase`), re-reads it, and signs 32 bytes of initiator-supplied confirmation data. The initiator checks all participants report the same composite pubkey and that **every contiguous m-subset** of confirmation signatures recovers to a signature valid under the composite key. `Abort` discards state. Generations older than `process.generation-timeout` (default 70s) are dropped. **[evidence]** `dirk/services/process/standard/service.go:79-336`, `crypto.go:23-63,105-117`, `generate.go:128-269`, `generation.go:44-71`.
- **Stored metadata.** Each participant's account records threshold, verification vector, and the participant map (id → `name:port`), which is what the lister later hands to Vouch. **[evidence]** `service.go` (`storeDistributedKey` → `ImportDistributedAccount(... threshold, vVec, walletParticipants ...)`).
- **Enforcement at signing time.** Dirk does **not** enforce the threshold itself: each instance signs with its share when permitted; the threshold is realised by the client (Vouch) needing m valid partials to recover a composite signature. Dirk's `SigningThreshold` is advisory metadata for clients. **[evidence]** `dirk/services/signer/standard/*.go` (no threshold logic), `go-eth2-wallet-dirk/grpc.go:1187,1222`.
- **Peer offline during DKG:** `Execute` fails on the first unreachable peer ("failed to send contribution"), `Commit` fails if fewer than n contributions; generation aborts (docs show `Abort`, no automatic retry). **[evidence]** `service.go:141-171,195-206`.
- **Peer offline during signing:** irrelevant to Dirk; the remaining instances sign independently and Vouch composes (docs: "possible to shut down any one of the Dirk instances and the above command will still complete"). **[evidence]** `dirk/docs/distributed_key_generation.md:289`.
- **Not supported:** resharing/rotating an existing distributed key to a new participant set (a `zeroContribution` helper for "aggregate without altering an already-present key" exists only as commented-out code), adding/removing a peer for existing keys, or re-generating a lost share. Changing `peers` requires a restart and affects only future DKGs. **[evidence]** `dirk/services/process/standard/crypto.go:66-104` (commented), `dirk/services/peers/static/service.go` (static).

#### 2.D.5 Permissions model

- `permissions.<clientCN>.<wallet[/account-regex]>: [ops]`, ops: `All`, `None`, `Sign`, `Sign beacon attestation`, `Sign beacon proposal`, `Access account`, `Create account`, `Lock wallet`, `Unlock wallet`, `Lock account`, `Unlock account`, and explicit denial `~Op`. Evaluation: for the client, iterate paths in configured order; on the first path whose wallet and account regexes match, scan ops in order — `None`/`~Op` → deny, `All`/`Op` → allow; no match → deny (implicit denial). Wallet name may not be blank. `dirk --show-permissions` dumps the table; `dirk_checker_permissions{client}` counts entries. **[evidence]** `dirk/services/checker/static/service.go:64-118`, `static/parameters.go:70-111`, `dirk/docs/permissions.md`, `dirk/main.go:255-272`.
- Client identity = CN of the verified client certificate; certificates must chain to `certificates.ca-cert` (or system roots). Docs recommend FQDN CNs. **[evidence]** `interceptors/clientinfo.go`, `dirk/docs/permissions.md` ("Clients").
- Generic `Sign` refuses attester/proposer domains (forcing the protected RPCs), and voluntary exits (`DOMAIN_VOLUNTARY_EXIT`) require the request's source IP to be in `server.rules.admin-ips` (IPs or CIDRs; invalid entries logged and skipped). **[evidence]** `dirk/rules/standard/sign.go:27-67`, `adminips.go:17-86`.

#### 2.D.6 Unlocking / unlocker flows

- **Unlocker service** holds `unlocker.wallet-passphrases[]` and `unlocker.account-passphrases[]` (majordomo URLs resolved at startup; both lists required, may be empty). `UnlockWallet`: non-HD wallets unlock with nil passphrase; HD wallets try each wallet passphrase. `UnlockAccount`: tries each account passphrase in order; records `unlock account` success/failure metric. **[evidence]** `dirk/services/unlocker/local/service.go:55-121`, `dirk/main.go:399-421`, `unlocker/local/parameters.go:84-90`.
- **Auto-unlock on sign.** `preCheck` = fetch account (by name or pubkey from the in-memory fetcher) → permission check for the action → if the account is locked, call the unlocker; failure to unlock → DENIED. So in practice keys are available to any permitted client without explicit Unlock calls, as long as a matching passphrase is configured. **[evidence]** `dirk/services/signer/standard/helpers.go:22-131`.
- **Explicit lock/unlock RPCs.** `AccountManager.Lock/Unlock` and `WalletManager.Lock/Unlock` run permission check + rules (`OnLockAccount`… all currently APPROVED stubs) then lock/unlock; non-lockable accounts (e.g. hardware) return success. `Unlock` takes a passphrase from the client. **[evidence]** `dirk/services/accountmanager/standard/lock.go:15-104`, `unlock.go`, `dirk/services/walletmanager/standard/lock.go`, `unlock.go`, `dirk/rules/standard/lockaccount.go` etc.
- **DKG passphrases.** `process.generation-passphrase` encrypts generated shares when the client supplies none; DKG is refused without it (1.2.1 "disallow generation of distributed accounts without passphrases"). **[evidence]** `dirk/services/process/standard/service.go:86-89`, `dirk/main.go:576-583`.

#### 2.D.7 Redundancy options for non-distributed keys

- A standard key can be present on several Dirks only by copying wallet files; Vouch would then see duplicate pubkeys across endpoints and keep the first (the account remembers its endpoint), so failover for standard keys is **not** automatic. Distributed keys are the supported redundancy mechanism. **[evidence]** `go-eth2-wallet-dirk/grpc.go:216-240` (regular duplicate ignored), `785-789` (signing pinned to listing endpoint).

#### 2.D.8 Request pipeline, concurrency and timeouts

- Per sign request: input validation → `preCheck` → `RunRules` → hash-tree-root + signing-root → sign with the account → metrics `dirk_signer_process_requests_total{request=proposal|attestation|generic,result}` / `_duration_seconds`. **[evidence]** `dirk/services/signer/standard/signbeaconattestation.go`, `signbeaconproposal.go`, `signgeneric.go`.
- Batches (`Multisign`, `SignBeaconAttestations`) scatter pre-checks and signing across CPUs; a batch fails whole if any entry fails validation/permission; rules for attestation batches use a fast path with a single BadgerDB batch write. **[evidence]** `dirk/services/signer/standard/multisign.go`, `signbeaconattestations.go`, `dirk/services/ruler/golang/runner.go:200-260`, `dirk/rules/standard/signbeaconattestations.go`.
- No server-side timeout knobs; deadlines come from the client context. gzip compression supported. Graceful `GracefulStop` + 2s settle on SIGINT/SIGTERM. **[evidence]** `dirk/services/api/grpc/service.go`, `dirk/main.go:140-160`.

---

## 3. Slashing protection

### 3.1 Vouch

- **No slashing-protection database in Vouch.** The only related code is the `HasSlashingProtection()` capability flag and the wallet manager's warning; a grep for `slashing` across `vouch/**/*.go` finds nothing else. Guards Vouch does have are duty-level sanity checks (section 4), not a signed-history store. **[evidence]** `vouch/services/accountmanager/service.go:26-27`, `vouch/services/accountmanager/wallet/service.go:78-79`, `vouch/docs/accountmanager.md` (bold recommendation to use Dirk).
- Vouch's only contribution to protection is sending *structured* attestation/proposal data to Dirk so rules can be applied (2.3), and never re-signing after a DENIED (the duty simply fails and, under `static-delay`, the instance deactivates).

### Dirk

#### 3.D.1 Store

- **BadgerDB v2** at `storage-path` (default `storage` under base dir), `SyncWrites=true`, tables loaded to RAM, value log mmap (falls back to FileIO). Optional periodic value-log GC every 24h + random(0–24h) offset (randomised so co-started instances do not GC together) when `server.rules.periodic-pruning: true`; GC on startup since 1.1.0. Closed on shutdown. **[config]** `storage-path`, `server.rules.periodic-pruning`. **[evidence]** `dirk/rules/standard/storage.go:37-95`, `dirk/main.go:222,336-343`, `dirk/CHANGELOG.md`.
- **Per pubkey, latest values only:** key `pubkey||0x02` → `(SourceEpoch int64, TargetEpoch int64)` (17-byte v1 record, legacy gob fallback); key `pubkey||0x03` → `Slot int64` (9 bytes). No full history, no signing roots. **[evidence]** `dirk/rules/standard/signbeaconattestation.go:28-67,97-134`, `signbeaconproposal.go:29-64`, `service.go:64-78`.

#### 3.D.2 Rules

- **Attestation:** domain prefix must equal `DOMAIN_BEACON_ATTESTER`; `target > source` unless both 0; **`target > previousTarget` (strict)**; `source ≥ previousSource`; then state updated. Consequence: **at most one attestation per target epoch per key** even for identical data (stricter than spec), and surround protection in the "min source / monotonic target" form. **[evidence]** `dirk/rules/standard/signbeaconattestations.go` (`runSignBeaconAttestationChecks`), `signbeaconattestation.go:70-95`.
- **Proposal:** domain must be `DOMAIN_BEACON_PROPOSER`; **`slot > previousSlot` (strict)** — identical re-signing of the same block is denied. **[evidence]** `dirk/rules/standard/signbeaconproposal.go:66-108`.
- **Generic sign:** domain filtering and admin-IP for exits only; no history (RANDAO, selection proofs, sync committee, registrations). **[evidence]** `dirk/rules/standard/sign.go`.
- **Other rule hooks** (`OnListAccounts`, `OnCreateAccount`, lock/unlock) are unconditional APPROVED stubs. **[evidence]** `dirk/rules/standard/{createaccount,listaccounts,lockaccount,lockwallet,unlockaccount,unlockwallet}.go`.
- Rules are compiled Go (`ruler/golang`); there is no external/scriptable rules engine. **[evidence]** `dirk/services/ruler/golang/*.go`.

#### 3.D.3 Concurrency

- The ruler takes a global pre-lock, then a per-pubkey mutex for every key in the request (released after rules run), so two concurrent requests for the same key are serialised and the second sees the first's state. A batch containing the same pubkey twice is rejected (FAILED). **[evidence]** `dirk/services/ruler/golang/runner.go:55-90`, `dirk/services/locker/syncmap/service.go:55-95`.

#### 3.D.4 Scope: per-instance, not shared

- Protection is **per Dirk instance**. There is no replication, gossip or consensus of slashing state between Dirks; the peer channel carries only DKG RPCs. **[evidence]** `dirk/services/sender/grpc/service.go` (Prepare/Execute/Commit/Abort/SendContribution only), no sync code in `dirk/rules/**`.
- In an m-of-n cluster a conflicting composite signature requires ≥ m approvals; an instance that was down when a signature was made has stale state and may approve a conflicting request later, so cluster-level safety holds as long as fewer than m instances missed the earlier signing (derived from the rule + threshold code; not stated in docs).

#### 3.D.5 Interchange import/export (offline commands)

- `dirk --export-slashing-protection --genesis-validators-root=0x… [--slashing-protection-file=…]` → EIP-3076 **v5** JSON with one `signed_blocks[{slot}]` and one `signed_attestations[{source_epoch,target_epoch}]` per pubkey. GVR is echoed, not checked (Dirk does not know the chain; docs recommend one Dirk per chain). **[evidence]** `dirk/slashingprotection.go:61-140`, `dirk/docs/interchange.md`.
- `--import-slashing-protection --slashing-protection-file=… --genesis-validators-root=…`: format must be "5"; GVR must match the file; takes the max source/target/slot across all entries per key; **only overwrites a key if all fields are ≥ existing**, else prints "contains newer data; not importing"; keys absent from the file are retained. Dirk must be stopped (BadgerDB lock; docs). **[evidence]** `dirk/slashingprotection.go:142-264`.
- Not supported: full-history import, runtime import/export API, automatic export on key removal.

#### 3.D.6 Behaviour with multiple Vouch instances against one cluster (joint)

- Two Vouches requesting the same duty from the same Dirk: the second request in the same target epoch (attestation) or slot (proposal) is DENIED regardless of data equality, so one Dirk can never emit two attestations per key per epoch or two blocks per slot. **Dirk:** denies; **Vouch:** logs the failure, skips the validator (batch) or fails the duty, and under `static-delay` marks itself inactive via `OnAttestationFailure`/`OnProposalFailure`. This DENIED-driven yielding is the de-facto coordination mechanism between competing Vouch instances. **[evidence]** rules above; `vouch/services/controller/standard/attester.go:144-149`, `vouch/services/multiinstance/staticdelay/onattestationfailure.go`.
- Observable signature: rising `dirk_signer_process_requests_total{result="denied"}` on the cluster while another instance succeeds.

---

## 4. Safety mechanisms

### 4.1 Multi-instance service (Vouch, `vouch/services/multiinstance`, 1.11.0)

- **Interface:** `ShouldAttest`, `OnAttestationFailure`, `ShouldPropose`, `OnProposalFailure`; consulted by the controller right before attesting/proposing and after failures. Aggregation, sync committee work, registrations and preparations are **not** gated (every instance does them). **[evidence]** `vouch/services/multiinstance/service.go:25-37`, `vouch/services/controller/standard/attester.go:139-149`, `proposer.go:118-130`.
- **Style `always` (default):** always true; failure hooks no-op; sets `vouch_multiinstance_active{operation}`. **[evidence]** `vouch/services/multiinstance/always/*.go`, `vouch/main.go:2144-2148`.
- **Style `static-delay`.** **[config]** `multiinstance.style: static-delay`, `multiinstance.static-delay.attester-delay` (default 1s), `.proposer-delay` (default 2s), `strategies.attestationpool.combined.beacon-node-addresses`, `strategies.attestationpool.timeout`. **[evidence]** `vouch/main.go:269-270,2119-2156`.
  - Initial state: attester/proposer active only if their delay is 0; with defaults every instance starts *inactive* and claims activity on its first duty if it sees nobody else acting. **[evidence]** `staticdelay/service.go:79-83`.
  - `ShouldAttest`: active → true. Inactive → sleep until `StartOfSlot + SECONDS_PER_SLOT/INTERVALS_PER_SLOT` (4s mainnet; `INTERVALS_PER_SLOT` defaults to 3), then `attester-delay`, then for each committee in the duty query the attestation pool (`/eth/v1/beacon/pool/attestations?slot&committee_index`, combined across nodes) for any of *our* validators' bits. Found → stay inactive (also deactivates proposer); not found → activate attester **and proposer**, attest. **[evidence]** `staticdelay/shouldattest.go:26-104`, `service.go:88-100,112-146`.
  - `ShouldPropose`: active → true. Inactive → sleep `proposer-delay`, `GET /eth/v1/beacon/headers/{slot}`; block exists → stay inactive; lookup error → activate and propose. **[evidence]** `staticdelay/shouldpropose.go:26-60`.
  - `OnAttestationFailure` → deactivate attester+proposer; `OnProposalFailure` → deactivate proposer. **[evidence]** `staticdelay/onattestationfailure.go`, `onproposalfailure.go`.
  - **Coordination model:** no Vouch-to-Vouch communication, no leader election, no shared lock; peers are inferred from BN-visible artefacts. Docs require BNs to subscribe to all subnets; Vouch cannot verify that. **[evidence]** `vouch/docs/configuration.md` ("multiinstance").
  - **Timing cost:** a taking-over instance attests at ≥ 4s + `attester-delay` (no fast-track benefit) and proposes at ≥ `proposer-delay` into the slot.
  - Metrics: `vouch_multiinstance_checks_total{operation,result=active|inactive}`, `vouch_multiinstance_active{operation}`. **[evidence]** `staticdelay/metrics.go:45-81`.
- What it solves: N Vouch instances on the same accounts/Dirk cluster where roughly one attests/proposes at a time with automatic takeover, without Vouch networking. Double-sign safety is **not** provided here; it relies on Dirk (3.D.6).

### 4.2 Doppelganger detection (Vouch)

- **Not implemented** (grep for `doppelganger` in Go and docs returns nothing). The static-delay pool check is per duty, not a startup epoch-long check.

### 4.3 Attester local guards (Vouch)

- **One attestation per validator per epoch per process:** in-memory `attested[epoch][index]` set; warning and skip on repeat; housekept two epochs back; not persisted or shared. **[evidence]** `vouch/services/attester/standard/attest.go` (`fetchValidatorIndices`, `housekeepAttestedMap`), `service.go:33-34`.
- **Attestation data sanity:** slot == duty slot; `source ≤ target`; `target ≤ duty epoch`; strategies also reject target-epoch≠slot-epoch data. **[evidence]** `attest.go` (`validateAttestationData`).
- Duties outside the requested epoch are ignored with a warning. **[evidence]** `controller/standard/attester.go:57-66`, `proposer.go:58-67`.

### 4.4 Proposal guards (Vouch)

- Zero fee recipient → local proposal rejected (best strategy); registrations fall back to `fallback-fee-recipient`. **[evidence]** `strategies/beaconblockproposal/best/beaconblockproposal.go:248-267`, `vouch/services/blockrelay/standard/submitvalidatorregistrations.go`.
- `blockrelay.fallback-fee-recipient` mandatory and non-zero or startup fails. **[evidence]** `vouch/main.go:1800-1815`.
- Proposal slot must match duty; RANDAO and graffiti deliberately unchecked (DVT / BN rewrites). **[evidence]** `vouch/services/beaconblockproposer/standard/propose.go:213-231`.
- Duty must carry RANDAO reveal and account. **[evidence]** `propose.go:86-101`.
- Builder bids: non-zero fee recipient, timestamp == slot start, gas-limit check (warn), relay signature verification when pubkey known, value > 0, `min_value`. **[evidence]** `strategies/builderbid/best/builderbid.go:444-591`.

### 4.5 Halts / shutdown (Vouch)

- No "halt on suspected slashing" mode. SIGINT/SIGTERM waits for the current slot's pending attestations to complete. **[evidence]** `vouch/main.go:188-206`, `controller/standard/service.go:589-596`.

### 4.6 Sync committee inclusion verification (Vouch)

- Optional check that our sync messages appear in the next block's `SyncAggregate`; metrics/logs only. **[config]** `controller.verify-sync-committee-inclusion` (default false). **[evidence]** `controller/standard/events.go:74-81,338-445`.

### Dirk

- **Fail-closed signing.** Any rules result other than APPROVED, any storage error, missing fields, unknown account, permission miss, or unlock failure → no signature (DENIED/FAILED). **[evidence]** `dirk/services/signer/standard/signbeaconattestation.go`, `helpers.go`.
- **Domain enforcement.** Protected RPCs reject wrong domains; generic RPC rejects attester/proposer domains, preventing bypass of slashing rules via `Sign`. **[evidence]** `dirk/rules/standard/sign.go:41-48`, `signbeaconproposal.go:73-77`.
- **Voluntary-exit IP allow-list** (`server.rules.admin-ips`, IPs/CIDRs). **[evidence]** `dirk/rules/standard/sign.go:52-63`, `adminips.go`.
- **Batch duplicate-key rejection and per-key locking** (3.D.3).
- **DKG integrity checks:** share verification against verification vectors, composite-pubkey equality across participants, and m-subset composite-signature verification before reporting success. **[evidence]** `dirk/services/process/standard/crypto.go:105-117`, `generate.go:220-262`.
- **Startup checks:** `--show-certificates` (issuer/expiry/subject), `--show-permissions`. **[evidence]** `dirk/cmd/showcertificates.go`, `dirk/main.go:244-272`.
- **No halts/doppelganger** concepts in Dirk; it is a passive signer.

---

## 5. Duty scheduling and timing

### 5.1 Scheduler (Vouch)

- Single "advanced" scheduler (basic removed in 1.3.0; `scheduler.style: basic` warns and uses advanced). Named one-off and periodic jobs; `RunJobIfExists` (fast-track), `CancelJob(s)`, `JobExists`; running jobs are not re-run. **[evidence]** `vouch/services/scheduler/advanced/service.go`, `vouch/main.go:1015-1032`.
- Metrics `vouch_scheduler_jobs_{scheduled,cancelled,started}_total{class,trigger}`. **[evidence]** `vouch/docs/metrics/prometheus.md`.

### 5.2 Controller epoch loop (Vouch)

- Startup: accounts for current/next epoch → schedule proposals + attestations (current), attestations (next), sync committee messages for the current period (and next if within 5 epochs), committee subscriptions for both epochs, immediate proposal preparation. **[evidence]** `controller/standard/service.go:48,200-247`.
- Epoch ticker: 200ms settle; schedule proposals; Altair/Bellatrix fork handling; next-period sync committee at `epoch % EPOCHS_PER_SYNC_COMMITTEE_PERIOD == period−5`; schedule "Prepare for epoch N+1" at half-epoch + half-slot (next-epoch attester duties + subscriptions). **[evidence]** `service.go:291-392`.
- Accounts refresher: quarter-epoch + half-slot (every slot while zero validators). **[evidence]** `controller/standard/accountsrefresher.go`.
- Proposal preparer: three-quarter-epoch + half-slot, post-Bellatrix. **[evidence]** `controller/standard/proposalspreparer.go`, `vouch/services/proposalpreparer/standard/updatepreparations.go`.

### 5.3 Attestation timing (Vouch)

- Job = `StartOfSlot + controller.max-attestation-delay` (default 4s). **[evidence]** `controller/standard/attester.go:110`, `vouch/main.go:252`.
- **Fast track:** current-slot `head` event → after `controller.fast-track.grace` (500ms) run the attestation and sync-message jobs immediately. **[config]** `controller.fast-track.attestations` (true), `.sync-committees` (true), `.grace`. **[evidence]** `controller/standard/events.go:40-48,67,145-172`, `vouch/main.go:257-259`.
- `attester.grace` (default 0) sleeps before fetching attestation data (lets multiple BNs catch up). **[evidence]** `vouch/services/attester/standard/attest.go:34`, `vouch/main.go:831`.
- One attestation-data fetch per slot (committee index 0), reused for all committees; Electra index 0 + committee bits. **[evidence]** `attest.go` (`obtainAttestationData`, `createElectraAttestations`).
- Aggregation at `StartOfSlot + controller.attestation-aggregation-delay` (8s), one job per slot/committee where we are aggregator. **[evidence]** `controller/standard/attester.go:164-247`, `vouch/main.go:254`.
- `pendingAttestations` tracked for graceful shutdown. **[evidence]** `attester.go:104-107,133-137`.

### 5.4 Proposal timing (Vouch)

- Job = `StartOfSlot + controller.max-proposal-delay` (default 0). If > 0, an "Early beacon block proposal" job at slot start fires when head == slot−1; a `head` event for slot−1 also fires it. **[evidence]** `controller/standard/proposer.go:87-157`, `events.go:57-63`, `vouch/main.go:251`.
- `Prepare` (account + RANDAO via Dirk) runs when duties are known, off the critical path. **[evidence]** `proposer.go:88`, `vouch/services/beaconblockproposer/standard/service.go` (`Prepare`).

### 5.5 Sync committee timing (Vouch)

- Per slot: prepare 1.5 slots ahead (selection proofs, aggregator subcommittees) → message at `StartOfSlot + controller.max-sync-committee-message-delay` (4s, fast-trackable) → aggregation at `+ controller.sync-committee-aggregation-delay` (8s). Messages start the slot before a period and stop one slot early. **[evidence]** `controller/standard/synccommitteemessenger.go:29-204`, `vouch/main.go:253,255`.
- Distinct eligibility filter (exited-not-withdrawn still eligible). **[evidence]** `vouch/services/accountmanager/dirk/service.go:305-310`, `utils/utils.go`.

### 5.6 Reorg / dependent-root handling (Vouch)

- On each current-slot head event, compare `previous_duty_dependent_root` / `current_duty_dependent_root`. Previous changed → cancel/reschedule this epoch's attestations (current slot only if its job was cancelled) and re-subscribe; current changed → reschedule this epoch's proposals, next epoch's attestations, and (at period boundary) next period's sync committee jobs. Epoch transition validates old-current == new-previous. Skipped if the epoch is not yet prepared. Non-current-slot head events ignored. **[evidence]** `controller/standard/events.go:46-48,86-142,176-321`.
- Block-root→slot cache from events (64-epoch retention, 15-min clean, header fallback). **[evidence]** `vouch/services/cache/standard/*.go`.

### 5.7 Fork handling (Vouch)

- Fork epochs from spec; Altair services only if reported; proposals through Fulu; no Gloas-specific code. **[evidence]** `controller/standard/service.go:133-136,596-688`, `beaconblockproposer/standard/propose.go:276-361`.

### Dirk

- Dirk has no scheduler or chain-time awareness; it reacts to requests only. Its only timers are the periodic BadgerDB GC (3.D.1) and DKG generation expiry (`process.generation-timeout`). **[evidence]** `dirk/rules/standard/storage.go:59-89`, `dirk/services/process/standard/generation.go:44-71`.

---

## 6. Block production and MEV

### 6.1 Block relay service (Vouch; embedded MEV-boost replacement)

- **Listens** as a builder-API server for BNs (default `0.0.0.0:18550`, HTTP) via `go-block-relay`'s REST daemon with Vouch as `ValidatorRegistrar`, `BlockAuctioneer`, `BlockUnblinder`, `BuilderBidProvider`. **[config]** `blockrelay.listen-address`. **[evidence]** `vouch/services/blockrelay/standard/service.go` (`restdaemon.New`), `vouch/main.go:261`, `vouch/docs/execlayer.md`.
- **Execution config source.** `blockrelay.config.url` (majordomo URL). For `http(s)` Vouch POSTs a JSON array of its validator pubkeys and can present `blockrelay.config.client-cert/client-key/ca-cert`. Fetched at startup and quarter-epoch; failures keep the previous config (`vouch_relay_execution_config_total{result}`). **[evidence]** `vouch/services/blockrelay/standard/executionconfig.go`, `vouch/docs/executionconfig.md`.
- **Config v2** (v1 deprecated): `fee_recipient`, `gas_limit`, `grace` (ms), `min_value` (ETH), `relays{url: {public_key, fee_recipient, gas_limit, grace, min_value, disabled}}`, `proposers[{proposer: pubkey|account-regex, …, reset_relays, relays{…}}]`; first matching proposer wins; precedence proposer > default > fallback. **[evidence]** `vouch/services/blockrelay/v2/executionconfig.go`, `baserelayconfig.go:34-46,118-138`, `proposerrelayconfig.go`, `vouch/docs/executionconfig.md`.
- **Fallbacks.** `blockrelay.fallback-fee-recipient` (required, non-zero), `blockrelay.fallback-gas-limit` (default 36,000,000). **[evidence]** `vouch/main.go:262,1800-1815`.
- **Builder configs.** `blockrelay.builder-configs.<pubkey>: {category, factor, offset}` → score `(value+offset)*factor/100`; factor 0 excludes; deprecated `excluded-builders`/`privileged-builders` map to factor 0 / 1e18. **[evidence]** `vouch/main.go:1903-2016`, `strategies/builderbid/best/builderbid.go:219-274`.
- **`blockrelay.log-results`** logs each participant's value/delta/selection. **[evidence]** `vouch/services/blockrelay/standard/auctionblock.go` (`logParticipation`).
- **Bid cache.** Auction results (including a zero-value dummy) cached by `slot/parentHash:pubkey`; builder-API `getHeader` serves from cache, else an immediate mutex-guarded auction (non-Vouch validators or reorg). **[evidence]** `auctionblock.go` (`cacheBid`), `builderbid.go`.
- **Validator registrations.** For next-epoch validators; signed once per `(fee_recipient, gas_limit, pubkey)` and cached; submitted per relay in parallel (timeout 1s × registrations) at a random point in the middle 80% of the epoch; the first relay's registration also goes to all proposing BNs; registrations from BNs for non-Vouch validators are forwarded per their proposer config. **[evidence]** `submitvalidatorregistrations.go`, `validatorregistrations.go`, `vouch/main.go:1786-1796`.
- **Builder client timeouts.** `builderclient.timeout` → `timeout`; defaults `builderclient.blockrelay.timeout=5s`, `builderclient.submitvalidatorregistrations.timeout=10s`, `builderclient.strategies.builderbid.timeout=5s`; per-relay `builderclient.<service>.<relay>.timeout`; headers `builderclient.headers.all` / `builderclient.headers.<host>`. **[evidence]** `vouch/util/builders.go:30-117`, `vouch/docs/configuration.md`.
- **Unblinding.** Per candidate relay: 3 attempts 250ms apart, stop on HTTP 400; first success wins; candidates = relays that offered the winning bid, or all contacted relays if none / `beaconblockproposer.unblind-from-all-relays=true`. **[evidence]** `vouch/services/beaconblockproposer/standard/propose.go:179-204,395-494`, `vouch/services/blockrelay/standard/unblindblock.go`.

### 6.2 Builder bid strategies (Vouch)

- **`best`** (default): one request per relay after its `grace`; soft/hard timeout `strategies.builderbid.best.timeout` (1.13.0 cancels open requests at hard timeout); filters non-empty, value > 0, ≥ `min_value`, non-zero fee recipient, timestamp == slot start, gas-limit warn, signature verify; builder-config scoring; equal bids from several relays all recorded as unblinding candidates. **[evidence]** `strategies/builderbid/best/builderbid.go:58-606`.
- **`deadline`**: poll each relay until `StartOfSlot + strategies.builderbid.deadline.deadline` (1s) with `bid-gap` (100ms), forwarding improved bids only; `vouch_builderbid_strategy_bid_delta`/`bid_pctdelta`. **[evidence]** `strategies/builderbid/deadline/builderbid.go:60-183`, `vouch/main.go:266-267`.
- No `first` style exists. **[evidence]** `vouch/main.go:1869-1897`.

### 6.3 Proposal flow (Vouch)

1. `Propose`: graffiti → `auctionBlock` (execution head from cache) caches the bid → `Proposal` from strategy with `beaconblockproposer.builder-boost-factor` (default 91) via the v3 API (the BN fetches the header from Vouch's builder endpoint) → slot check → sign header via Dirk → unblind if blinded → submit. Metrics `vouch_beaconblockproposal_process_blocks_total{source=relay|local}`, `vouch_beaconblockproposer_best_bid_relays`. **[evidence]** `vouch/services/beaconblockproposer/standard/propose.go:50-211`, `vouch/main.go:265`.
2. Local-payload fallback is the BN's (Vouch returns no bid); a signed blinded block that cannot be unblinded is a failed proposal (Vouch cannot re-sign a local block for the slot because Dirk denies a second proposal in the slot). **[evidence]** `propose.go:196-204`; `dirk/rules/standard/signbeaconproposal.go:79-88`.

### 6.4 Fee recipient and preparation (Vouch)

- `prepare_beacon_proposer` to all proposing BNs three-quarters through each epoch and at Bellatrix fork. **[evidence]** 5.2, `updatepreparations.go`.
- `vouch --proposer-config-check <pubkey>` prints the resolved proposer config (safe alongside a running instance). **[evidence]** `vouch/commands.go:37-114`, `vouch/docs/executionconfig.md`.

### Dirk

- No MEV/relay awareness. Dirk signs validator registrations, RANDAO reveals and blinded/unblinded block headers only as opaque generic or proposal requests; the proposal rule sees only `slot/proposer_index/parent_root/state_root/body_root` (blinded and unblinded blocks share the header, so one signature per slot suffices). **[evidence]** `dirk/rules/service.go` (`SignBeaconProposalData`), `dirk/services/signer/standard/signbeaconproposal.go:118-150`.

---

## 7. Validator and account management

### 7.1 Vouch

- **Account specifiers** `wallet` or `wallet/regex`, anchored to `^wallet/regex$`; accounts from Dirk/wallets not matching are ignored ("Received unwanted account"); bare wallet short-circuits. **[evidence]** `vouch/services/accountmanager/dirk/service.go:420-491`, `wallet/service.go`.
- **Discovery/refresh** per 2.2; new accounts appear at the next quarter-epoch refresh. No add/remove API.
- **Keymanager API:** not implemented (grep for keystores/remotekeys/keymanager returns nothing). Vouch exposes only the builder-API listener and Prometheus.
- **Validator states** counted in `vouch_accountmanager_accounts_total{state}`; validating = `active_ongoing|active_exiting`. **[evidence]** `dirk/service.go:298-370`.
- **Graffiti:** `static` (`graffiti.static.value`) or `dynamic` (`graffiti.dynamic.location`, `.fallback-location`; `{{SLOT}}`/`{{VALIDATORINDEX}}` in URL and content; random line; per-proposal fetch; `{{CLIENT}}` → BN client name; 32-byte truncation). **[evidence]** `vouch/services/graffitiprovider/dynamic/service.go:47-115`, `vouch/main.go:1060-1080`, `propose.go:103-136`, `vouch/docs/graffiti.md`.
- **Per-validator execution settings** via the execution config (6.1), re-read each epoch — the only per-account runtime-reloadable setting.
- **Secrets** via majordomo: `direct://`, `file://`, `http(s)://`, `gsm://` (`majordomo.gsm.credentials/project`), `asm://` (`majordomo.asm.region/id/secret`). **[evidence]** `vouch/main.go:906-985`, `vouch/docs/majordomo.md`.

### Dirk

- **Wallet/account model.** ethdo-compatible wallets in stores; types nd, hd, distributed, keystore; accounts addressed `wallet/account`; regex account paths in `ListAccounts` (anchored automatically). **[evidence]** `dirk/services/fetcher/mem/service.go` (`walletFromBytes`), `dirk/services/lister/standard/listaccounts.go:35-75`.
- **In-memory fetcher.** All wallets and accounts loaded at start (parallel per wallet); pubkey→path index; read-write overlay for DKG-created accounts. **[evidence]** `dirk/services/fetcher/mem/service.go:50-311`.
- **Account creation.** `AccountManager.Generate` → permission `Create account` → rules → plain create (nd/hd wallets, wallet auto-unlocked via unlocker) or DKG (distributed wallets). Duplicate account names refused. **[evidence]** `dirk/services/process/standard/generate.go:30-125`, `dirk/services/accountmanager/standard/generate.go`.
- **Locking.** Wallet and account lock/unlock RPCs (2.D.6).
- **Listing filtering** applies the `Access account` permission per account and returns composite pubkeys for distributed accounts. **[evidence]** `dirk/services/lister/standard/listaccounts.go:80-135`.
- Not supported: key deletion/import via API, keymanager API, keystore export, hot reload of stores or permissions.

---

## 8. Observability

### 8.1 Vouch metrics (`metrics.prometheus.listen-address`, `/metrics`)

- Health: `vouch_ready`, `vouch_release{version}`, `vouch_start_time_secs`, `vouch_epochs_processed_total`. **[evidence]** `vouch/metrics.go`, `vouch/docs/metrics/prometheus.md`.
- Duty processes: `vouch_<process>_process_requests_total{result}`, `_duration_seconds`, `_latest_slot`, `vouch_<op>_mark_seconds` for attestation, beaconblockproposal, attestationaggregation, synccommitteemessage, synccommitteeaggregation, beaconcommitteesubscription. **[evidence]** `vouch/services/*/standard/metrics.go`.
- **Strategy selection:** `vouch_strategy_operation_used_total{strategy,provider,operation}`, `vouch_strategy_operation_duration_seconds`; **per BN:** `vouch_client_operation_requests_total{provider,operation,result}`, `_duration_seconds`; **multiclient:** `vouch_multi_connections`, `vouch_multi_connection_state`. **[evidence]** `vouch/services/metrics/prometheus/client.go`, `go-eth2-client/multi/metrics.go`.
- **Multi-instance:** `vouch_multiinstance_checks_total{operation,result}`, `vouch_multiinstance_active{operation}`.
- Network: `vouch_block_receipt_delay_seconds{epoch_slot}`, aggregation coverage ratios.
- Relay/MEV: `vouch_relay_auction_block_used_total{provider,category}`, `_duration_seconds`, `vouch_relay_builder_bid_{total,duration_seconds,delta_meth}`, `vouch_relay_execution_config_{total,duration_seconds}`, `vouch_relay_validator_registrations_{total,duration_seconds,generation}`, `vouch_beaconblockproposal_process_blocks_total{source}`, `vouch_beaconblockproposer_best_bid_relays`, `vouch_builderbid_strategy_bid_{delta,pctdelta}`. **[evidence]** `vouch/services/blockrelay/standard/metrics.go`, `beaconblockproposer/standard/metrics.go`, `strategies/builderbid/deadline/metrics.go`.
- Sync committee verification: `vouch_synccommitteeverification_{current_assigned,mismatches_total,found_total,missing_total,get_head_failures_total}`.
- Cache: `vouch_cache_blockroottoslot_lookups{result}`, `_entries`, `blockgaslimit_entries`, `executionchainhead_height`. Accounts: `vouch_accountmanager_accounts_total{state}`. Scheduler per 5.1. Dirk client-side: `go-eth2-wallet-dirk/metrics.go` connection counters (names unverified).
- Grafana dashboard 22199. **[evidence]** `vouch/docs/metrics/grafana.md`.

### 8.2 Vouch tracing and logging

- OTLP/gRPC tracing: `tracing.address`, optional mTLS `tracing.client-cert/client-key/ca-cert`; batcher queue 16384; service `Vouch`, instance = hostname, `release` attribute; strategies add a `strategy_id` log field. **[evidence]** `vouch/tracing.go`, `vouch/util/logging.go`.
- zerolog JSON; `log-file`, `log-level`, per-module `<module>.log-level` (hierarchical, incl. `eth2client.<address>.log-level`), `logging.timestamp.format`. `profile-address` starts pprof. **[evidence]** `vouch/logging.go`, `vouch/main.go:246,297-312`.

### Dirk

- **Metrics** (`metrics.listen-address`, `/metrics`): `dirk_ready`, `dirk_start_time_secs`, `dirk_release{version}`, `dirk_checker_permissions{client}`, `dirk_signer_process_requests_total{request=proposal|attestation|generic,result=succeeded|denied|failed}`, `dirk_signer_process_duration_seconds{request}` (histogram 0.01s steps to 0.2s), `dirk_account_manager_process_{requests_total,duration_seconds}{request=lock|unlock|generate,result}`, `dirk_wallet_manager_process_*{request=lock|unlock}`, `dirk_lister_process_{requests_total,duration_seconds}`, unlocker unlock-account metric. **[evidence]** `dirk/metrics.go:14-90`, `dirk/services/metrics/prometheus/*.go`, `dirk/services/unlocker/local/metrics.go`, `dirk/docs/metrics/prometheus.md`.
- **HA signal:** `denied` counts per instance reveal competing clients or clock/data divergence; `dirk_ready` and `dirk_start_time_secs` for liveness/restarts.
- **Tracing:** OTLP/gRPC with optional mTLS (`tracing.address`, `tracing.client-cert/client-key/ca-cert`); spans on API handlers, signer, ruler, rules storage (opentracing shims). **[evidence]** `dirk/tracing.go`, `dirk/rules/standard/storage.go` (spans).
- **Logging:** zerolog JSON, `log-file`, `log-level`, per-module `<module>.log-level` / `DIRK_<MODULE>_LOG_LEVEL` (modules: accountmanager, api, checker, fetcher, lister, locker, majordomo, metrics, peers, process, ruler, sender, signer, unlocker, walletmanager); trace level logs full signing data; commit hash logged at startup; `profile-address` pprof. **[evidence]** `dirk/docs/configuration.md` ("Logging"), `dirk/main.go:110,240-253`, `dirk/CHANGELOG.md` 1.2.0/1.2.1.

---

## 9. Deployment and operational

### 9.1 Vouch

- **Config:** viper; `~/.vouch.{yml,json}` or `<base-dir>/vouch.{yml,json}`; env `VOUCH_*` (`-`/`.` → `_`); precedence CLI > env > file. Flags `--base-dir`, `--log-level`, `--log-file`, `--profile-address`, `--tracing-address`, `--beacon-node-address`, `--version`, `--proposer-config-check`. **[evidence]** `vouch/main.go:211-292`.
- **Hot reload:** none for the config file (no `viper.WatchConfig`; grep empty). Runtime-refreshed: accounts/validator states (per epoch), execution config (per epoch), graffiti (per proposal), BN active set (30s). BN lists, strategies, Dirk endpoints need a restart.
- **Process:** single daemon; `GOMAXPROCS=NumCPU*8`; `debian:bookworm-slim` image; Go 1.25.5. Graceful shutdown waits for current-slot attestations. **[evidence]** `vouch/main.go:172,188-206`, `vouch/Dockerfile`, `vouch/go.mod:3`.
- **Chain support:** all parameters from the BN spec; no presets. **[evidence]** `controller/standard/service.go:598-640`.
- **HA guidance (docs):** multiple `beacon-node-addresses`; per-strategy node subsets; `multiinstance.style: static-delay` with subscribe-all-subnets BNs. **[evidence]** `vouch/docs/configuration.md`.
- **Startup dependencies:** needs ≥1 BN for spec/genesis; Dirk TLS credentials and parseable endpoints; non-zero `fallback-fee-recipient`. Dirk unreachable at start → empty account list, retried each slot (1.9.0). **[evidence]** `vouch/services/accountmanager/dirk/service.go:84-136`, `accountsrefresher.go`.
- `reduced-memory-usage` for constrained hosts. **[evidence]** `vouch/CHANGELOG.md` 1.9.0.

### Dirk

- **Config:** viper; `~/.dirk.{yml,json}` or `<base-dir>/dirk.{yml,json}`; env `DIRK_*`; flags `--base-dir`, `--log-level`, `--log-file`, `--profile-address`, `--tracing-address`, `--show-certificates`, `--show-permissions`, `--version`, `--export-slashing-protection`, `--import-slashing-protection`, `--genesis-validators-root`, `--slashing-protection-file`. Keys: `server.{id,name,listen-address,rules.admin-ips,rules.periodic-pruning}`, `certificates.{server-cert,server-key,ca-cert}`, `storage-path`, `stores[]{name,type,location,passphrase,s3{region,bucket,path,endpoint,force-path-style,credentials{id,secret}}}`, `metrics.listen-address`, `tracing.*`, `peers{id: host:port}`, `unlocker.{wallet-passphrases,account-passphrases}`, `process.{generation-passphrase,generation-timeout}`, `permissions.*`, `<module>.log-level`. **[evidence]** `dirk/main.go:164-238,280-755`, `dirk/docs/configuration.md`.
- **Hot reload:** none (no `WatchConfig`; permissions, peers, stores, passphrases are read once). Adding keys externally requires restart; adding a client cert requires a `permissions` change + restart.
- **Cluster deployment:** one instance per host with its own `server.id`, cert (CN = `server.name`), `stores`, `storage-path`; identical `peers` map across instances; shared CA; `permissions` granting the Vouch client CN on the distributed wallet on **every** instance. Docs walk through a 3-instance, 2-of-3 setup and note any instance may serve as `--remote`. **[evidence]** `dirk/docs/distributed_key_generation.md`, `dirk/docs/getting_started.md`.
- **Operational HA guidance from docs:** any one of three instances may be shut down and signing still completes (2-of-3); instances should run on separate servers; single Dirk per chain; export/import slashing protection when migrating. **[evidence]** `dirk/docs/distributed_key_generation.md:289`, `dirk/docs/interchange.md`.
- **Gaps in guidance/support:** no documented procedure for replacing a permanently lost participant, rotating shares, or adding/removing peers for existing keys (2.D.4); no slashing-DB replication or backup guidance beyond interchange export; no documented rolling-upgrade procedure (though threshold tolerance makes one-at-a-time restarts safe by construction).
- **Process:** single daemon; startup front-loads wallet decryption; `GracefulStop` + 2s; Docker `debian:bookworm-slim`; Go 1.25. **[evidence]** `dirk/main.go:114,140-160`, `dirk/Dockerfile`, `dirk/README.md`.
- **Testing aids:** `scratch` store type; `testing/` package with mock daemon/accounts. **[evidence]** `dirk/core/stores.go:160-170`, `dirk/testing/`.

---

## 10. Other notable features

### 10.1 Vouch

- **DVT awareness:** http client checks DVT middleware on activation (`checkDVT`); RANDAO/graffiti proposal checks relaxed for middleware. **[evidence]** `go-eth2-client/http/service.go:355`, `propose.go:225-228`, CHANGELOG 1.9.0.
- **MEV-boost for non-Vouch validators** (registration forwarding, bid serving, unblinding by pubkey lookup). **[evidence]** `vouch/services/blockrelay/standard/validatorregistrations.go`, `unblindblock.go`.
- **Relay `grace`** per relay/proposer. **[evidence]** `strategies/builderbid/best/builderbid.go:327-329`, `v2/baserelayconfig.go:118-127`.
- **Bid signature verification** with relay pubkey cache. **[evidence]** `best/builderbid.go:521-591`.
- **Sync committee head selection strategies** (`beaconblockroot`) separate from attestation data. **[evidence]** `vouch/services/synccommitteemessenger/standard/service.go`.
- **Duplicate-pubkey tolerance** across Dirk endpoints (library de-dup). **[evidence]** `go-eth2-wallet-dirk/grpc.go:216-306`.

### Dirk

- **Store back-ends:** filesystem (optionally passphrase-encrypted index), S3 (custom endpoint, force-path-style since 1.3.0), scratch. **[evidence]** `dirk/core/stores.go`.
- **Secrets via majordomo** for certs, passphrases, S3 credentials, generation passphrase (file/direct/GSM/ASM). **[evidence]** `dirk/util/majordomo.go`, `dirk/CHANGELOG.md` 1.2.0.
- **IPv6 support, gzip, keystore wallets, batched wallets** (changelog 1.2.x). **[evidence]** `dirk/CHANGELOG.md`.
- **Pubkey-addressed signing** (account may be omitted if pubkey given). **[evidence]** `dirk/services/signer/standard/helpers.go:37-60`.

---

## Explicitly NOT supported / HA caveats (summary)

**Vouch**
1. No local slashing-protection DB; `wallet` account manager is unprotected. (3.1)
2. No doppelganger detection. (4.2)
3. No Vouch-to-Vouch coordination, leader election or shared state; multi-instance infers peers from BN-visible artefacts and relies on Dirk denials for safety. (4.1, 3.D.6)
4. No keymanager API; no config hot reload beyond execution config, graffiti, accounts and BN liveness. (7.1, 9.1)
5. Threshold signing must open a connection to every participant even though only m answers are needed; a totally unreachable address fails the request (lazy gRPC connects mitigate). (2.4)
6. Event-stream failover is forward-from-primary only; a stalled SSE on a still-synced primary is not detected. (1.3)
7. `strategies.beaconblockproposal.best.execution-payload-factor` parsed but unused. (1.5)
8. `majority`/`combinedmajority` threshold defaults to 0 (plurality) when unset. (1.5)
9. A signed blinded block that fails unblinding cannot be replaced with a local block in the same slot because Dirk denies a second proposal. (6.3)

**Dirk**
1. Slashing protection is per instance; no replication across the cluster; interchange is highest-values-only and offline. (3.D.4, 3.D.5)
2. Threshold is not enforced server-side; it is realised by the client needing m partials. (2.D.4)
3. No resharing/rotation, no adding/removing participants for existing keys, no recovery of a lost share; peers static. (2.D.4)
4. Standard (non-distributed) keys have no failover path. (2.D.7)
5. No hot reload of permissions/peers/stores; externally added keys need a restart. (9)
6. Attestation rule allows only one attestation per target epoch per key (even identical), which is what makes competing Vouch instances safe but also makes any legitimate re-broadcast impossible. (3.D.2)
