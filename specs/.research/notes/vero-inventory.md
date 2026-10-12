# Vero (Serenita) — Feature Inventory for HA Competitive Analysis

**Subject:** Vero v1.4.1 (+ unreleased master), Python 3.12 multi-node validator client by Serenita.
**Source tree:** `vero/` (paths below are relative to `packages/high-availability/.research/`). The Dirk sidecar (section 2) is in `remote-signer-dirk-interop/` (v0.1.1, Go).
**Method:** all of `vero/src/**`, `vero/docs/**`, `compose-example.yaml`, both Grafana dashboards, CI configs and test names/docstrings were read. Where docs and code disagree it is called out. "Unverified" marks claims I could not confirm from local files.

Vero's own one-line summary: *"a multi-node validator client designed to protect validators from client bugs ... by cross-checking the blockchain state across multiple client implementations before submitting attestations"* (`vero/README.md:3-6`).

**HA headline (details in sections 1-3, 9):**
- Beacon-node redundancy is first-class and active-active (all BNs used every slot; attestation consensus threshold; best-of-N block value; best-of-N aggregates).
- Validator-client redundancy (multiple Vero instances for the same keys) is **not** in the open-source product. "Active-active redundancy" is listed as a **sponsor-exclusive** feature (`vero/docs/docs/introduction/why_vero.md:403,409`), delivered by two closed components: **Devo** (distributed slashing-protection quorum service) and **Automatic Failover** (primary/secondary, experimental) (`vero/docs/docs/sponsorship/features.md:52-125`). No code for either exists in the OSS repo (grep of `src/` and `tests/` for devo/failover/primary/secondary returns nothing relevant).
- Signer redundancy: exactly one `--remote-signer-url`; no signer failover; no local keys; no slashing protection in Vero at all (delegated 100% to the remote signer). Threshold/distributed signing only via a third-party, unaudited Dirk translator sidecar.

---

## 1. Beacon node connectivity and redundancy

### 1.1 Configuration

| Feature | Behavior | Flag / default | Evidence |
|---|---|---|---|
| Multiple beacon nodes | Comma-separated list; every entry is validated as a URL, entries must be unique **and have unique hostnames** (so you cannot list the same host on two ports). At least one required. | `--beacon-node-urls` (required) | `vero/src/args.py:159-164,311-322`; `vero/tests/test_args.py:62,86,98` |
| Dedicated proposal nodes | Separate list used **exclusively** for block production and block publishing; also validated for unique hostnames; initialized at startup alongside the main set. Not used for duties, attestations, or events. | `--beacon-node-urls-proposal` (default empty) | `vero/src/args.py:165-171,323-334`; `vero/src/providers/multi_beacon_node.py:95-101,137-141,344-350,472-488`; `vero/tests/services/test_block_proposal.py:172-181` |
| Attestation consensus threshold | Number of BNs that must agree. Default `len(urls) // 2 + 1` (strict majority). Must be `>= 1` and `<= len(urls)`; otherwise CLI exits 2. | `--attestation-consensus-threshold` (default majority) | `vero/src/args.py:59-75,172-178`; `vero/tests/test_args.py:132-165` |
| Spec check | On init each BN's `/eth/v1/config/spec` is compared field-by-field with Vero's bundled spec; mismatch prevents that BN from initializing unless overridden. | `--ignore-spec-mismatch` | `vero/src/providers/beacon_node.py:131-144,282-289`; `vero/tests/providers/test_beacon_node.py:120-146` |
| Wire format | SSZ (`application/octet-stream`) preferred for block production/publishing; JSON everywhere else; flag forces JSON. | `--force-json-wire-format` | `vero/src/providers/beacon_node.py:664-695`; `vero/src/services/block_proposal.py:461-467` |
| BN authentication / TLS | **No flags** for client certs, bearer tokens or basic auth. aiohttp `ClientSession` is created with only Accept/Content-Type/User-Agent headers. `https://` URLs would use aiohttp defaults (system CA). Whether `user:pass@host` in the URL works is unverified. | none | `vero/src/providers/beacon_node.py:102-118`; grep of `src/` for ssl/tls/cert/auth returns only the Keymanager bearer flag (`vero/src/args.py:233`) |

### 1.2 Scoring and health

- Each `BeaconNode` has an integer score clamped to `[0, 100]`; `+1` per successful HTTP request, `-5` per failed request (including 503 "not ready"), `-5` when its SSE event stream errors. Exposed as `beacon_node_score{host}`. `vero/src/providers/beacon_node.py:64-66,122-129,240,265-273`; `vero/src/services/event_consumer.py:156`.
- Initialization: each BN runs `initialize_full()` with **infinite retry every 5 s**; on success score is set to 100 and `initialized=True`. `vero/src/providers/beacon_node.py:91,154-170`.
- `MultiBeaconNode.initialize()` waits (polling every 100 ms) until `len(initialized) >= attestation_consensus_threshold`, with a **300 s deadline** after which startup raises. Proposal BNs are also initialized but do not count toward the threshold. `vero/src/providers/multi_beacon_node.py:112-159`; tests `vero/tests/providers/test_multi_beacon_node.py:73-81,146-157`.
- **Once initialized, a BN is never evicted** from the active set: `initialized_beacon_nodes` filters only on `bn.initialized` (`multi_beacon_node.py:196-198`). A BN with score 0 still receives every fan-out request; score only influences `best_beacon_node` selection.
- `best_beacon_node` = `max(initialized, key=score)`; Python `max` returns the first maximal element, so with equal scores the **first URL in the list** wins. A warning is logged whenever the best node is not the first one. `multi_beacon_node.py:187-194`; docs `vero/docs/docs/reference/cli_reference.md:364-381`, `vero/docs/docs/usage/mev.md:148-157`.
- Node version polled every 10 min → `beacon_node_version{host,version}`. `beacon_node.py:145-152,290-320`.
- `execution_optimistic: true` responses are **rejected** (raise) for validators, duties, block root and for SSE events. `beacon_node.py:275-281,410,454,471,489,884-889`.
- Timeouts: default connect 1 s / total 10 s; attestation data 0.5 s total; block root 1 s; aggregate & sync-contribution `SECONDS_PER_INTERVAL` (4 s mainnet); produce-block has connect timeout only (no total); SSE `sock_connect=1`, `sock_read=None`. `beacon_node.py:44-45,334-338,401-405,547-551,590-594,683-686,825-828`.
- DoS hardening: response body cap 64 MiB, error body 1 MiB, single SSE event 16 MiB. `beacon_node.py:46-48`; `vero/src/providers/_response.py`.

### 1.3 Request distribution model

Three primitives in `vero/src/providers/multi_beacon_node.py` (module docstring lines 1-34):

| Primitive | Semantics | Used for |
|---|---|---|
| `_get_first_beacon_node_response` (200-224) | Fan out to all initialized BNs, return first OK, cancel the rest; raise only if **all** fail. | `get_validators` (255-273) |
| `_get_all_beacon_node_responses` (226-253) | `gather` all; collect successes; log failures; raise only if **zero** succeeded. | `publish_attestations`, `publish_aggregate_and_proofs`, `publish_sync_committee_messages`, `publish_sync_committee_contribution_and_proofs`, `publish_block_v2`, `publish_blinded_block_v2`, `prepare_beacon_proposer`, `prepare_beacon_committee_subscriptions`, `prepare_sync_committee_subscriptions`, `get_aggregate_attestation_v2`, `get_sync_committee_contribution` (281-286, 472-500, 625-635, 636-666, 694-704, 712-716, 721-728, 730-764, 789-798) |
| `best_beacon_node` (187-194) | Single highest-score node | `get_proposer_duties` (276-279), `get_attester_duties` (490-495), `get_sync_duties` (706-711), `get_block_root` (718-720), `register_validator` (287-291) |

**Submission fan-out:** every signed object (attestation, aggregate, sync message, contribution, block) is POSTed to **all** initialized BNs (or all proposal BNs for blocks); success requires ≥1 acceptance. There is no quorum on publish.

**Docs/code discrepancy:** `cli_reference.md:364-381` lists "Subscribing to the beacon chain event stream" as a single-node operation. The code subscribes to `/eth/v1/events` on **every** BN and de-duplicates (`vero/src/services/event_consumer.py:45-50,80-87`). The docs are stale on this point.

### 1.4 Attestation consensus algorithm (exact)

Entry: `AttestationService._attest` → `AttestationDataProvider.produce_attestation_data(slot, head_event_block_root)` (`vero/src/services/attestation.py:287-324`; `vero/src/providers/attestation_data_provider.py:102-179`). The whole thing is wrapped in `asyncio.wait_for(..., timeout = start_of_next_slot - now)`; on timeout the slot's attestations are **not** published, `vc_attestation_consensus_failures_total` increments and an `errors_total{error_type="attestation-consensus"}` is recorded (`attestation.py:153-174`).

**Path A — a head event has been seen for this slot** (`attestation_data_provider.py:123-179`):
1. `wait_for_attestation_data(expected_head_block_root)` is started on **all** initialized BNs; each BN loops calling `GET /eth/v1/validator/attestation_data?slot=S&committee_index=0` (0.5 s per request) at least every 50 ms until the returned `beacon_block_root` equals the head event's block root (`beacon_node.py:343-365`). The **first** BN to return a match wins, others are cancelled (`multi_beacon_node.py:569-594`). Outer timeout **0.5 s** (`attestation_data_provider.py:29,127-134`).
2. `_confirm_finality_checkpoints(source, target)`: if both `source` and `target` equal cached checkpoints for their epochs, done from cache. Otherwise `wait_for_checkpoints` is started on all BNs; each BN polls attestation data until `att_data.source == expected_source and att_data.target == expected_target` (`beacon_node.py:367-394`, increments `checkpoint_confirmations_total{host}`); the multi-node wrapper returns as soon as **`threshold` distinct BNs have confirmed** (`multi_beacon_node.py:596-623`). Outer timeout **1.0 s** (`attestation_data_provider.py:30,156-163`). On success the checkpoints are cached per epoch.
3. If either step times out → fall back to Path B for the same slot (`attestation_data_provider.py:135-146,165-177`).

Fields compared in Path A: head block root from the fastest node; **source and target checkpoints (epoch+root) from `threshold` nodes**. Slot/index are implied by the request.

**Path B — no head event by the 1/3-slot deadline, or Path A fell back** (`multi_beacon_node.py:502-567`):
- Loop in rounds. Each round requests attestation data from all initialized BNs (0.5 s per request). A `Counter[AttestationData]` is keyed on the **entire `AttestationData` struct** (slot, index, beacon_block_root, source, target — full equality). Each host has exactly one current vote; if a host's answer changes between rounds its old vote is decremented and new one incremented. As soon as any `AttestationData` value has `count >= threshold`, that value is returned and pending tasks cancelled. Rounds are rate-limited to ≥30 ms. The loop is unbounded; only the outer per-slot `wait_for` terminates it.
- Checkpoints from Path B are cached without extra confirmation because full-struct agreement already implied them (`attestation_data_provider.py:86-100`).

**Additional guards and behaviors**
- Checkpoint cache invalidated on any `chain_reorg` event whose depth crosses an epoch boundary (`attestation_data_provider.py:42-58`; tested `vero/tests/providers/test_attestation_data_provider.py:694`); pruned to the 3 most recent epochs every 10 min (`attestation_data_provider.py:31-38,180-195`).
- Returned checkpoints with `epoch > current_epoch` are rejected (`attestation.py:182-189`).
- Early warm-up: if there is **no** attester duty in the current slot but there are duties later in the epoch, Vero still runs the consensus routine to confirm/cache checkpoints early (`attestation.py:368-382`; changelog v1.3.0 "Optimize finality checkpoint confirmation for low validator counts", `vero/docs/docs/reference/changelog.md:533`).
- `vc_attestation_consensus_time` histogram records how long consensus took (`attestation.py:176-180`).
- Documented consequence: with N=2 (threshold 2) losing either BN stops attestations at the next epoch transition, since checkpoint confirmation needs both; ≥3 client pairs recommended (`vero/docs/docs/usage/setup_recommendations/home_stakers.md:310-316`; `vero/docs/docs/introduction/faqs.md:557-564`). Between epoch boundaries a single healthy BN can keep Path A alive because checkpoints are cached — consistent with the FAQ "Vero can keep running for some amount of time even if only a single connected beacon node is online".
- Latency guidance: RTT to each BN "roughly under 200 ms"; cross-continent untested (`vero/docs/docs/usage/setup_recommendations/latency.md:329-337`).

### 1.5 Head-event and timing coupling

- Deadline job scheduled per slot at `slot_start + SECONDS_PER_SLOT/3` (`attestation.py:91-108`; `INTERVALS_PER_SLOT=3` in `vero/src/spec/constants.py:3`). A head event for the slot cancels the deadline job and triggers attesting immediately (`attestation.py:114-139,355-359`).
- Late head events (slot ≤ last slot attested) are ignored with a warning (`attestation.py:129-137`).
- Head events whose `previous_duty_dependent_root`/`current_duty_dependent_root` are not known trigger a duty refresh (`attestation.py:117-127`; `block_proposal.py:151-159`).

### 1.6 Block proposals across nodes

- `_produce_best_block` (`multi_beacon_node.py:325-445`): `GET /eth/v3/validator/blocks/{slot}` is fired at **all** initialized BNs (or all `--beacon-node-urls-proposal` nodes) concurrently. Wait up to `0.5 * SECONDS_PER_INTERVAL` (**2 s** on mainnet, ~0.83 s on Gnosis) collecting responses; pick the highest `consensus_block_value + execution_payload_value` (Gnosis/Chiado: consensus value only, since payload value is in xDAI — 369-375). If nothing arrived by the timeout, wait indefinitely for the first block. Pending requests are cancelled. Raises only if every BN failed.
- **Blocks are not cross-validated** between nodes — selection is purely by reported value; a TODO notes combining best consensus block with best payload is not done (447-459).
- Publishing goes to all (proposal) BNs via `_get_all_beacon_node_responses` (472-488); success if ≥1 accepts. Blinded vs. unblinded chosen by `Eth-Execution-Payload-Blinded` header (`beacon_node.py:703-713`; `block_proposal.py:468-483`).
- Per-host histograms `beacon_node_consensus_block_value{host}` and `beacon_node_execution_payload_value{host}` (`beacon_node.py:735-741`).
- Test: `vero/tests/providers/test_multi_beacon_node_block_proposal.py:310-318`.

### 1.7 Aggregates and sync contributions

- Aggregate attestations and sync-committee contributions are requested from all BNs; the one with most set `aggregation_bits` is published; early return when the aggregate is "ideal" (all bits set). `multi_beacon_node.py:636-666,730-764`; docs `vero/docs/docs/reference/using_multiple_beacon_nodes.md:202-225`; per-host participant histograms `beacon_node.py:559-562,600-603`.

### 1.8 Event stream

- Topics: `head`, `chain_reorg`, `attester_slashing`, `proposer_slashing` (`event_consumer.py:148`). Subscribed on **every** BN (45-50). Minimal hand-rolled SSE parser (`beacon_node.py:808-891`).
- De-dup: a `deque(maxlen=10*len(beacon_nodes))` of `dedup_key`s (head → block root; reorg → new head; attester slashing → intersection of attesting indices; proposer slashing → proposer index) (`event_consumer.py:43,80-87`; `vero/src/schemas/beacon_api.py:186-258`). Events for slots older than the current slot are dropped (92-96).
- Reconnect: on error, score −5 and resubscribe after **10 s**; on clean close resubscribe immediately (155-174).
- Metrics: `head_event_time{host}` (time into slot at which each BN emitted the head), `vc_processed_beacon_node_events_total{host,event_type}` (100-102,140-143).

### 1.9 Fallback behaviors summary

- Duties: `best_beacon_node` only; if that call fails, `update_duties` retries with 1→10 s backoff but yields the lock at the epoch boundary (`vero/src/services/validator_duty_service.py:149-189`; `vero/tests/services/test_validator_duty_service.py:30-53`). Since `best_beacon_node` is re-evaluated on every call, a failing node's score drops and the next call goes elsewhere.
- Validator status: first-OK-response fan-out.
- Startup: waits up to 300 s for `threshold` BNs; infinite per-BN retry afterwards.
- Genesis (custom network only): fetched from the **first** URL with a 10 s timeout; failure aborts startup (`vero/src/providers/vero.py:72-91`).

---

## 2. Signer layer

### 2.1 Remote signer (Ethereum Remote Signing API / Web3Signer)

| Feature | Behavior | Flag | Evidence |
|---|---|---|---|
| Remote-signer only | Vero "never has direct access to validator keys" and works "exclusively with remote signers". There is **no local keystore support** and no Local Key Manager API. | `--remote-signer-url` (one of it / `--enable-keymanager-api` required, mutually exclusive) | `vero/docs/docs/index.md:204-207`; `vero/src/args.py:134-136,153-158,223-227`; `vero/src/initialize.py:126-140`; `vero/docs/docs/usage/keymanager_api.md:53-56` |
| Endpoints used | `GET /api/v1/eth2/publicKeys` (key discovery), `POST /api/v1/eth2/sign/{pubkey}` with `Accept: text/plain`, `GET /healthcheck`. | — | `vero/src/providers/remote_signer.py:28-29,197-211,228-270,321-353` |
| Request types | `ATTESTATION`, `AGGREGATION_SLOT`, `AGGREGATE_AND_PROOF_V2`, `BLOCK_V2` (header only), `RANDAO_REVEAL`, `SYNC_COMMITTEE_MESSAGE`, `SYNC_COMMITTEE_SELECTION_PROOF`, `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF`, `VALIDATOR_REGISTRATION`, `VOLUNTARY_EXIT`. `fork_info` supplied on all but registration. | — | `vero/src/schemas/remote_signer.py:7-17,23-141`; block header construction `vero/src/services/block_proposal.py:406-431` |
| Two connection pools | High-priority session (5 s total timeout, unbounded connector) for `BLOCK_V2`, `RANDAO_REVEAL`, `ATTESTATION`, `SYNC_COMMITTEE_MESSAGE`; low-priority session (`TCPConnector(limit=10)`, 10 s) for everything else. Rationale: Web3Signer's default 20 vertx workers. | — | `remote_signer.py:70-75,115-151,237-241` |
| Batching / concurrency | `sign()` is one HTTP request per validator. `sign_in_batches(batch_size=100)`: ≤100 messages → `asyncio.gather`; >100 → offloaded to a `ProcessPoolExecutor` (max_workers = env `PYTHON_CPU_COUNT`, default 1) which opens its own signer session and signs in chunks of 100. Attestations/sync messages are signed per-validator concurrently and published in a fast batch (0.5 s) then a slow batch so early signatures are not held back. | `PYTHON_CPU_COUNT` env | `remote_signer.py:36-64,272-319`; `vero/src/initialize.py:114-119`; `vero/src/services/attestation.py:54-57,193-251`; `vero/src/services/validator_duty_service.py:191-229` |
| Health polling | `/healthcheck` every 1 s (1 s timeout); `status=="UP" && outcome=="UP"` → score +1, else −20 (max 100). HTTP 404 disables polling for that signer. Score is **metrics only** (`remote_signer_score{host}`); it does not affect routing or retries. | — | `remote_signer.py:67-69,186-195,321-372`; `vero/tests/providers/test_remote_signer.py:10-35`; grep shows no consumer of `RemoteSigner.score` in `keymanager.py` |
| Multiple signer URLs / failover | **Not supported for the same key.** `--remote-signer-url` accepts a single URL. In Keymanager mode each pubkey is bound to exactly one URL (`keymanager_data.url`), so different keys can live on different signers, but there is no fallback list and no retry on signing failure: failed attestation/sync signatures are skipped for that slot, failed block/randao signatures abort the proposal. | — | `vero/src/args.py:153-158`; `vero/src/providers/keymanager.py:102-159,397-452`; `vero/src/providers/db/migrations.py:33-48`; `attestation.py:229-238`; `block_proposal.py:355-365,432-438` |
| Auth / mTLS to signer | **None.** No flags for client certificate, CA bundle, bearer token or basic auth; only `Accept`/`Content-Type`/`User-Agent` headers are set. HTTPS with system CAs works by aiohttp default (unverified beyond default behavior). | — | `remote_signer.py:104-151`; grep of `src/` |
| Key discovery | Remote-signer mode: `GET /api/v1/eth2/publicKeys` on every validator-status refresh (startup, then at slot 31 of each epoch), so keys added to the signer are picked up within ~1 epoch; keys removed from the signer disappear from duties at the next refresh. Keymanager mode: pubkeys from the SQLite table. | — | `vero/src/services/validator_status_tracker.py:45-51,70-75,114-121`; `keymanager.py:454-457` |
| Threshold / distributed signing | **Not supported natively.** Feature matrix: "Distributed validator keys ❌ (please reach out ... considering adding support)". Dirk is not compatible because it does not implement the Remote Signing API; an unaffiliated translator exists (see 2.2). | — | `vero/docs/docs/introduction/why_vero.md:404,411-412`; `vero/docs/docs/introduction/faqs.md:566-581` |
| Signer failure surfaces | `signed_messages_total{signable_message_type}`, `requests_total{service_type="remote_signer",...}`, `request_duration_seconds{... request_type=<SignableMessage class>}`, `errors_total{error_type="signature"}`. | — | `remote_signer.py:262-266`; `vero/src/observability/api_client.py:22-41,74-105` |

**HA takeaway:** the remote signer is a hard single point of failure per key. Vero adds latency-aware pooling and health *visibility* but no redundancy at this layer.

### 2.2 Dirk via `remote-signer-dirk-interop` sidecar (third-party, experimental)

Vero's FAQ: Dirk is **not** natively compatible; "an open-source project that translates signing requests between the two API formats" exists but "is not officially affiliated with Serenita or Vero, nor is it recommended for production usage at this point" (`vero/docs/docs/introduction/faqs.md:566-581`). The project is `jshufro/remote-signer-dirk-interop` v0.1.1 (`remote-signer-dirk-interop/version.txt:1`).

**What it is.** "A small HTTP service that implements the Ethereum remote-signer API and forwards all signing requests to a Dirk signer or signing cluster" (`remote-signer-dirk-interop/README.md:5`). Go 1.25, single binary / `ghcr.io/jshufro/remote-signer-dirk-interop` image (`Dockerfile:1-17`, `README.md:37-51`). Config via YAML file (`-config`) plus env vars with `REMOTE_SIGNER_` prefix (`config/config.go:118-119,130-155`).

**Remote-signing endpoints implemented** (generated from the upstream `ethereum/remote-signing-api` OpenAPI submodule, `.gitmodules:1-3`):
- `GET /api/v1/eth2/publicKeys` → `Service.PUBLICKEYLIST` (`generated/api/remote_signing.gen.go:202`; `pkg/service/service.go:96-128`).
- `POST /api/v1/eth2/sign/{identifier}` → `Service.SIGN`; identifier must be a 0x-prefixed 48-byte pubkey; response is `text/plain` signature if `Accept: text/plain` (which is what Vero sends) else JSON `{signature}` (`remote_signing.gen.go:203`; `service.go:169-263,153-167`).
- `GET /healthcheck` → static `{"status":"UP","outcome":"UP","checks":[]}` — **always UP regardless of Dirk reachability** (`main.go:90-96`). Consequence: Vero's `remote_signer_score` for this sidecar stays at 100 even if the Dirk cluster is down (Vero scoring logic `vero/src/providers/remote_signer.py:344-353`).
- `GET /metrics` on the same or a separate listener (`main.go:98-116`).
- Not implemented: `/upcheck`, `/reload`, any Keymanager API, any key import/export.

**Signing request types mapped** (`generated/sign.gen.go:31-58,87-117`): `AGGREGATE_AND_PROOF_V2`, `AGGREGATION_SLOT`, `ATTESTATION`, `BLOCK_V2`, `DEPOSIT`, `RANDAO_REVEAL`, `SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF`, `SYNC_COMMITTEE_MESSAGE`, `SYNC_COMMITTEE_SELECTION_PROOF`, `VALIDATOR_REGISTRATION`, `VOLUNTARY_EXIT`. Deprecated `BLOCK` and `AGGREGATE_AND_PROOF` (v1) are deliberately excluded (`signablegen/mappings.yaml:18-20`). This covers all ten types Vero emits. `fork_info` is mandatory for every type except `VALIDATOR_REGISTRATION` and `DEPOSIT` → HTTP 400 otherwise (`sign.gen.go:60-89`; test `pkg/service/service_test.go:135`).

How each type reaches Dirk (`pkg/dirksigner/dirk-signer.go`):
- `ATTESTATION` → Dirk's slashing-protected `SignBeaconAttestation(slot, index, root, source, target, domain)` (232-257; `pkg/dirksigner/dirk/dirk.go:39-52`).
- `BLOCK_V2` → header extracted (PHASE0/ALTAIR full blocks have body root computed; BELLATRIX…FULU use the supplied `block_header`) → Dirk's slashing-protected `SignBeaconProposal(slot, proposer, parent, state, body, domain)` (259-360; `dirk.go:54-65`).
- All other types → hash-tree-root computed locally and signed via `SignGeneric(root, domain)` (137-163; `dirk.go:67-74`), with the domain computed locally from `fork_info` (`pkg/fork/fork.go:82-107`; `pkg/domains/domains_types.go:20-76`). Validator-registration domain uses the configured network's genesis fork version (`dirk-signer.go:466-474`; `config.go:177-205`: `mainnet`, `holesky`, `hoodi`, `sepolia`, or a raw `0x` 4-byte value).
- **Caveat:** epoch is derived as `slot / 32` in every handler (`dirk-signer.go:185,213,220,239,344,435,448,460`) — a mainnet `SLOTS_PER_EPOCH` assumption. For Gnosis Chain (16 slots/epoch) the domain epoch would be wrong; Gnosis is also absent from the named networks. Unverified whether this has been exercised.

**Account / pubkey discovery from the Dirk wallet.** At startup the sidecar opens a single `go-eth2-wallet-dirk` wallet by name against **all** configured Dirk endpoints with mTLS credentials (`main.go:36-66`; `dirk.go:89-117`), then iterates `wallet.Accounts(ctx)` (`dirk.go:119-125`). For each account the public key is the **composite** key if the account implements `AccountCompositePublicKeyProvider` (i.e., a distributed/threshold account), else the plain key (`dirk.go:29-34`). Keys are cached in a `sync.Map` primed at `Open` and refreshed on every `PUBLICKEYLIST` call (`dirk-signer.go:90-112`); `SIGN` only consults the cache and returns 404 `public_key_not_found` for unknown keys (`dirk-signer.go:114-126`; `pkg/errors/errors.go:43-49`). Since Vero calls `publicKeys` every epoch, new Dirk accounts become signable within ~1 epoch. Exactly one wallet name is supported per sidecar instance (`config.go:25-29,163-165`).

**Fan-out to multiple Dirk endpoints, partial signatures and threshold recombination.** The sidecar itself contains **no** fan-out, quorum or Lagrange-recombination code. It hands every request to the `wealdtech/go-eth2-wallet-dirk` distributed-account implementation (`go.mod:29`), whose `SignBeaconAttestation/SignBeaconProposal/SignGeneric` contact the participating Dirk instances, collect partial signatures and recombine them (this is what Vouch uses). That library is not vendored and was **not present in the local Go module cache**, so m-of-n semantics, per-endpoint timeouts and behavior when some Dirk instances are down or slow are **unverified from local sources**. What is verifiable locally:
- The test harness imports a distributed account into **five** Dirk daemons using the account's `SigningThreshold()` and `Participants()` (`test/dirkdaemon/proc/daemon.go:181-219`), and `TestDirkDistributedSignerOperations` signs through all five and asserts a deterministic composite signature (`test/end-to-end_test.go:218-256`; `test/expected-values.go:409-411`; `test/dirkdaemon/dirk-daemon.go:13-35`). So threshold signing end-to-end is exercised; the exact m in the test is inside the imported wallet blob (`test/dirkdaemon/proc/distributedwallet/distributed-wallet.go:24`) and not stated in the sidecar source.
- Timeout: one configurable `dirk.timeout` (example 4 s) is applied to the whole HTTP request context and to wallet open (`config.go:25-29`; `service.go:85-94,170-171`; `main.go:58-61`). There is no per-Dirk-endpoint deadline in the sidecar; it is one deadline for the entire threshold operation. No retries.
- Errors: any Dirk/library error becomes HTTP 500 `internal_server_error` (`dirk-signer.go:165-168`). A 412 `slashing_protection_triggered` code is defined (`pkg/errors/errors.go:17,22,35-41`) but **never raised** anywhere in `pkg/` — Dirk rule denials therefore surface to Vero as generic 500s, indistinguishable from outages.
- Vero side: a 500 from the signer is a `ValueError` → the attestation for that validator is skipped for the slot / the block proposal aborts (`vero/src/providers/remote_signer.py:255-260`; `vero/src/services/attestation.py:229-238`; `vero/src/services/block_proposal.py:432-438`).

**TLS toward Dirk vs. toward the VC.**
- Toward Dirk: **mTLS is mandatory** — `ssl.cert` and `ssl.privkey` are required config (`config.go:166-168`); the client cert is presented via `GetClientCertificate` and Dirk servers are verified against `ssl.root_ca` (optional; system pool otherwise) (`dirk.go:99-103`; `config.go:72-83`). Certificates are hot-reloaded from disk when <24 h remain, retrying every 10 m (defaults; `pkg/tls/tls.go:32-40,58-91`; config keys `ssl.refresh_threshold`, `ssl.refresh_retry`).
- Toward the VC: the listener is **plaintext HTTP with no authentication** (`main.go:80-122`). README: "The TLS/SSL configuration for this application only secures its communications with Dirk. You are responsible for securing communication between the VC and the listen_port" (`README.md:33-35`). The compose example binds to `127.0.0.1` (`README.md:43-45`).

**Where slashing protection lives.** Nowhere in Vero, nowhere in the sidecar — exclusively in **Dirk's rules engine** on each Dirk instance (test daemons wire `standardrules`, `test/dirkdaemon/proc/daemon.go:28,38`). Only `ATTESTATION` and `BLOCK_V2` pass through Dirk's protected `SignBeaconAttestation`/`SignBeaconProposal`; everything else uses `SignGeneric` (not slashable, so acceptable). Caveats: (a) denials are opaque 500s (above); (b) the sidecar does not validate that the attestation/block data is internally consistent beyond JSON decoding; (c) with distributed accounts, protection is per-Dirk-instance state — the threshold ensures a double-sign needs `m` instances to accept, which is Dirk's standard model and the reason the README says this lets you "use both Vero and Vouch with Dirk (with an appropriate Vouch multiinstance configuration)" (`README.md:18`) — i.e., the Dirk cluster is the shared coordination point when two VCs hold the same keys.

**Metrics / tracing / logging** (`pkg/service/service.go:34-60,100-127,136-142`; `main.go:279-291`): `remote_signer_dirk_interop_up`, `remote_signer_dirk_interop_start_time`, `remote_signer_dirk_interop_public_keys_requests_total`, `remote_signer_dirk_interop_public_keys_response_counts{status_code}`, `remote_signer_dirk_interop_sign_requests_total{signable_type}`, `remote_signer_dirk_interop_sign_response_counts{signable_type,status_code}`, `remote_signer_dirk_interop_sign_duration_seconds{signable_type}`. Optional Dirk-library metrics exist behind `EnableDirkMetrics` but that field is only set in tests, **not from config** (`dirk-signer.go:30,82-84`; `main.go:52-55`; `test/end-to-end_test.go:107`). Grafana dashboard "Dirk Interop" ships in `grafana/dashboard.json` (panels: Up/Down, Uptime, Signing Latency heatmap, request/response counts, error heatmap). OTLP gRPC tracing to `otlp.trace_recipient` with optional TLS reusing the Dirk client cert; spans `PUBLICKEYLIST`, `SIGN`, `getSignature{signable_type}` (`main.go:166-236`; `service.go:100,136-138,173`). Structured `slog` text or JSON logs (`config.go:85-94`).

**README caveats verbatim** (`README.md`): "This project has not been audited (and it will not be audited). Use it at your own risk." (6-7); AGPL-3.0 — "can apply when people use the program over a network" (105-108, `LICENSE.md:1-2`); "You should not use this project if ... You want full DVT" (20-24); intended uses include "both Vero and Vouch with Dirk (with an appropriate Vouch multiinstance configuration)" (16-19). A Web3Signer parity test suite exists to check signature equivalence (`test/web3signer-parity/*`, `README.md:100`).

**HA assessment of this path:** it gives Vero threshold-signed keys (so no single signer machine holds a whole key) and a Dirk cluster tolerant to `n-m` signer failures, but the sidecar process itself is a new single point of failure in front of the cluster (one `--remote-signer-url`), health checks are static, and the whole path is explicitly unsupported by Vero.

---

## 3. Slashing protection

| Item | Finding | Evidence |
|---|---|---|
| Local slashing protection DB | **None.** "The remote signer must be connected to a slashing protection database — Vero does not maintain its own!" The only SQLite table is `keymanager_data`. | `vero/docs/docs/usage/running_vero/index.md:203-208`; `vero/docs/docs/reference/slashing_protection.md:249-256`; `vero/src/providers/db/migrations.py:14-49` |
| Reliance on remote signer | Explicit design: "The remote signer, with its battle-tested slashing protection database, prevents validators from committing a slashable offense – no matter what data Vero requests to sign." Code comment acknowledges the same. | `vero/docs/docs/introduction/risks.md:477-486`; `vero/src/services/validator_duty_service.py:70-77` |
| Local duplicate-duty guards (not SP) | `_last_slot_duty_started_for` prevents starting the same duty twice in one slot for attestations and proposals (raises). Sync committee deliberately allows repeats (not slashable). | `validator_duty_service.py:70-77`; `attestation.py:345-348`; `block_proposal.py:557-560`; `sync_committee.py:263-272` |
| EIP-3076 interchange | **Not supported** (no import/export; grep finds no interchange code). Docs tell users to export/import SP data at the *signer* level or wait two finalized epochs. | `vero/docs/docs/quick-start/importing_keys.md:672-681` |
| Guidance for multiple Vero instances (OSS) | Danger notice: "Running validator keys in two different places will result in slashing." No OSS coordination mechanism. FAQ: "a single active validator process gathers input from multiple Ethereum clients and makes decisions in one place." | `importing_keys.md:672-681`; `faqs.md:527-543` |
| Sponsor-only: Devo | Distributed slashing-protection approval service: Vero sends proposed signing data to N Devo instances in parallel, each holds latest attestation/block per validator, Vero proceeds only on quorum (e.g., 3 of 4). Enables **active-active** multiple Vero instances. Closed source; no code in repo. | `vero/docs/docs/sponsorship/features.md:52-106`; changelog v1.3.0 `changelog.md:538` |
| Sponsor-only: Automatic Failover | Primary exposes a healthcheck endpoint; secondary monitors it and starts duties when primary is unhealthy; both must share the same Devo instances. Marked **experimental**. Closed source. | `features.md:108-125` |
| Signer-level note | Vero's "switch back without slashing risk" claim depends entirely on SP data staying in the signer. | `why_vero.md:454-457`; `risks.md:506-516` |

---

## 4. Safety mechanisms

### 4.1 Doppelganger detection (`--enable-doppelganger-detection`)
Algorithm (`vero/src/providers/doppelganger_detector.py:80-145`; wired in `vero/src/initialize.py:156-165`):
1. Target set = active or pending validator indices.
2. Immediately POST `/eth/v1/validator/liveness/{current_epoch}` to **all** BNs (union of results). Any BN error is fatal ("did you enable liveness tracking?") (29-59, 88-94).
3. Wait for epoch N+1 to start, then for N+2 to start; query liveness for N+1 on all BNs; any `is_live` → `DoppelgangersDetected` → `shutdown_event.set()` and re-raise (startup aborts).
4. Because EIP-7045 allows inclusion through the end of N+2, wait until halfway through the **last slot of N+2**, re-query N+1 liveness, and abort on any live index; otherwise start duties.
Cost: ~2–3 epochs of missed duties; docs advise restarting late in an epoch. Keys hot-loaded via Keymanager API are **not** checked until the next restart. Docs call it "best-effort" only. (`vero/docs/docs/reference/cli_reference.md:472-494`; changelog v1.4.0 "Use all beacon nodes during doppelganger detection" `changelog.md:485`; tests `vero/tests/providers/test_doppelganger_detector.py:35,91`.)

### 4.2 Slashing event detection and halt
- Subscribes to `attester_slashing` and `proposer_slashing` SSE topics on all BNs (`event_consumer.py:148`).
- Handler (`vero/src/services/validator_status_tracker.py:77-112`): attester slashing → slashed set = `attestation_1.attesting_indices ∩ attestation_2.attesting_indices`; if it intersects our active+pending indices → `slashing_detected = True` (CRITICAL log). Proposer slashing → `signed_header_1.message.proposer_index` in ours → same.
- Also on every validator-status refresh, any managed key in `active_slashed`/`exited_slashed` sets the flag (114-131).
- Effect: `attest_if_not_yet_attested` and `propose_block` raise `RuntimeError("Slashing detected ...")` — **all** attestations and proposals for **all** managed validators stop (`attestation.py:339-343`; `block_proposal.py:552-556`). Sync-committee duties are **not** gated (no check in `sync_committee.py`). The flag is never reset in code; recovery requires restart (only `= True` assignments exist). Gauge `slashing_detected` (0/1); docs say this deliberately forces review (`slashing_protection.md:269-287`). Override: `----DANGER----disable-slashing-detection` (`vero/src/args.py:291-295,372`). Test `vero/tests/services/test_validator_status_tracker.py:81-116`.

### 4.3 Startup checks
- Data dir exists/creatable and read-write test file (`vero/src/initialize.py:74-96`; `main.py:32`).
- Per-BN spec equality (1.1); `threshold` BNs initialized within 300 s; wait for genesis (`initialize.py:106-112`).
- Validator statuses must be fetched successfully before continuing (`validator_status_tracker.py:45-51`).
- Keymanager token file must be `0o600` or startup fails (`vero/src/api/keymanager/api.py:24-59`; tests `vero/tests/api/keymanager/test_api.py:95,105`).
- Unsupported fork epoch (pre-Electra) raises `NotImplementedError` (`vero/src/providers/beacon_chain.py:60-67`).

### 4.4 Validator status handling
- Statuses fetched via `POST /eth/v1/beacon/states/head/validators` with `ids` + `statuses` filters (first-OK BN); groups: active, pending, exited, withdrawal, unknown (not yet deposited). Minimal update at startup (slashed/active/pending only), full update at slot 31 of every epoch with 1→10 s retry backoff. Gauge `validator_status{status}`. (`validator_status_tracker.py:45-75,114-228`; `vero/src/schemas/validator.py:5-29`.)
- Duties are requested for active+pending; sync duties additionally include exited/withdrawal validators (spec edge case) (`sync_committee.py:558-575`; test `vero/tests/services/test_sync_committee.py:128-158`).

### 4.5 Other protections against single-client bugs
- Attestation consensus threshold (section 1.4) — the core purpose.
- `execution_optimistic` rejection everywhere (1.2).
- Future-checkpoint rejection (`attestation.py:182-189`).
- Spec-value verification against bundled configs, with weekly CI checking bundled configs against upstream (`vero/.github/workflows/verify-spec-values.yml`).
- Graceful shutdown that completes in-flight/imminent duties before exit (`vero/src/shutdown.py:11-59`; compose comment recommends ≥60 s grace, `vero/compose-example.yaml:6-17`).
- Independent security assessment by Sigma Prime (early 2026; no high/critical findings; low findings fixed in v1.4.0) (`risks.md:473-475`; `faqs.md:545-555`).

---

## 5. Duty scheduling and timing

| Aspect | Behavior | Evidence |
|---|---|---|
| Clock | `current_slot = (floor(now) - genesis_time) // SECONDS_PER_SLOT`; slot ticker uses a precise sleep (sleep until 16 ms before, then spin). No NTP/clock-skew detection. | `vero/src/providers/beacon_chain.py:103-153` |
| Scheduler | APScheduler `AsyncIOScheduler` (UTC, `coalesce=True`, `max_instances=1`, `misfire_grace_time=None`). | `vero/src/providers/vero.py:38-45` |
| Duty fetch cadence | At each epoch start, attester and proposer duties for current and next epoch from `best_beacon_node`; sync duties for current epoch (TODO notes over-fetching). `dependent_root` equality short-circuits reprocessing. | `attestation.py:110-112,619-696`; `block_proposal.py:143-149,170-211`; `sync_committee.py:98-100,558-629` |
| Refresh triggers | New epoch; head event with unknown `previous/current_duty_dependent_root`; any `chain_reorg` event (all duty services re-fetch). | `attestation.py:114-127`; `block_proposal.py:151-159`; `validator_duty_service.py:104-108`; `initialize.py:59-67` |
| Retry policy | `update_duties` retries with backoff 1 s→10 s but releases the lock if the next retry would cross the epoch boundary; concurrent calls are coalesced by a lock. | `validator_duty_service.py:149-189`; `vero/tests/services/test_validator_duty_service.py:30-53` |
| Duty cache | Attester/proposer duties + dependent roots and sync duties persisted as JSON in data dir on shutdown, loaded on start (then refreshed). | `vero/src/providers/duty_cache.py`; `attestation.py:59-85`; `block_proposal.py:40-67`; `sync_committee.py:48-70` |
| Selection proofs | Aggregation selection proofs signed at duty-fetch time (batched), "due soon" (≤ current+2 slots) first; aggregator flag computed locally; subnet subscriptions sent to **all** BNs. | `attestation.py:533-607,651-686`; `vero/tests/services/test_attestation.py:59` |
| Attestation timing | Head event → immediately; else at 1/3 slot. Aggregates at 2/3 slot from all BNs (best by participants). | `attestation.py:91-108,384-405,460-531` |
| Sync committee | Message at head event or 1/3 slot; block root from head event or `GET /eth/v1/beacon/blocks/head/root` on best BN; contributions at 2/3; sync period computed for `slot+1` per spec; late head events still produce an extra message (not slashable). | `sync_committee.py:79-120,258-311,381-396` |
| Proposal flow | `on_new_slot` awaits `propose_block` first; RANDAO reveal pre-signed in the **previous** slot and cached; `prepare_beacon_proposer` and `register_validators` re-sent in the slot before a proposal to survive BN restarts. | `block_proposal.py:120-140,320-367,499-579` |
| Reorg handling | Duties re-fetched; checkpoint cache cleared if the reorg crosses an epoch boundary. | 1.4 above |
| Fork support | Electra and Fulu only (plus fork-transition logging); Gloas not present. | `beacon_chain.py:45-67,73-95`; `vero/src/schemas/beacon_api.py:66-68` |
| Shutdown | SIGINT/SIGTERM → wait for proposals within next 3 slots, then next slot boundary, then all current-slot duties; worst case ~54 s on mainnet. | `vero/src/shutdown.py`; `compose-example.yaml:6-17` |

---

## 6. Block production and MEV

| Feature | Behavior | Flag / default | Evidence |
|---|---|---|---|
| External builder opt-in | Enables validator registrations; Vero never talks to relays directly (BN + mev-boost/commit-boost do). | `--use-external-builder` (off) | `vero/src/args.py:206-210`; `block_proposal.py:247-249`; `vero/docs/docs/usage/mev.md:124-146` |
| Builder boost factor | Passed as `builder_boost_factor` query param to `/eth/v3/validator/blocks/{slot}`; the **BN** performs local-vs-builder comparison. Default 90 (builder must be ~11% more valuable). | `--builder-boost-factor` (90) | `args.py:211-217`; `beacon_node.py:657-661`; `cli_reference.md:462-469` |
| Cross-BN value comparison | Vero picks the highest `consensus_block_value + execution_payload_value` across BNs (Gnosis: consensus only); Prysm empty-value workaround (treat as 0). | — | `multi_beacon_node.py:364-401`; `beacon_node.py:714-720` |
| Fee recipient | Required 20-byte hex; default for all validators; per-validator override via Keymanager API; used in `prepare_beacon_proposer` (sent to **all** BNs at start, every epoch, and the slot before each proposal) and in registrations. | `--fee-recipient` (required) | `args.py:78-92,179-184`; `block_proposal.py:213-241`; `multi_beacon_node.py:281-286` |
| Gas limit | Per-network defaults: mainnet 60M, hoodi 60M, gnosis 17M, chiado 17M, custom 100M; per-validator override via Keymanager API; only affects registrations. | `--gas-limit` | `args.py:95-107,199-205`; `cli_reference.md:433-455` |
| Validator registrations | Only when external builder enabled. Each slot registers validators with `index % 32 == slot % 32` (spreads over the epoch); full re-registration of the proposer in the slot before its duty; batches of 512 signatures; sent to `best_beacon_node` only (to avoid duplicate relay registrations). | — | `block_proposal.py:243-318`; `multi_beacon_node.py:287-291`; `mev.md:148-160` |
| Graffiti | Default `"Vero <version>"`; UTF-8, right-padded/limited to 32 bytes; per-validator override via Keymanager API. | `--graffiti` | `args.py:192-198`; `vero/src/spec/utils.py:1-14`; `block_proposal.py:377-387` |
| Block signing | Only the `BeaconBlockHeader` is sent to the signer (`BLOCK_V2`). | — | `block_proposal.py:406-431` |
| Publishing | Signed block SSZ-encoded (or JSON if forced); `/eth/v2/beacon/blocks` or `/eth/v2/beacon/blinded_blocks` with `Eth-Consensus-Version`; fanned out to all (proposal) BNs. | — | `block_proposal.py:443-497`; `beacon_node.py:745-789` |
| Tracing | Proposal spans use `trace_id = slot` so one trace per proposal; per-BN `produce_block_v3` / `publish_block_v2` client spans. | `OTEL_*` env | `block_proposal.py:508-522`; `beacon_node.py:671-678,750-757` |

Not supported: direct builder-API/relay communication; MEV relay failover logic (delegated to BN/mev-boost); block content cross-validation between BNs.

---

## 7. Validator and account management

### 7.1 Keymanager API routes implemented (`--enable-keymanager-api`)
Server: aiohttp on `--keymanager-api-address` (default `localhost`) `:--keymanager-api-port` (default 8001), middlewares: exception→JSON, pubkey path validation, bearer auth (`vero/src/api/keymanager/api.py:62-121`; `middlewares.py:13-72`).

| Route | Handler | Notes |
|---|---|---|
| `GET /eth/v1/validator/{pubkey}/feerecipient` | `fee_recipient_get` | returns override or CLI default |
| `POST /eth/v1/validator/{pubkey}/feerecipient` | `fee_recipient_post` | 202; refuses `0x000…000` |
| `DELETE /eth/v1/validator/{pubkey}/feerecipient` | `fee_recipient_delete` | 204 |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/gas_limit` | `gas_limit_*` | |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/graffiti` | `graffiti_*` | POST validates ≤32 bytes |
| `GET /eth/v1/remotekeys` | `remote_keys_get` | `readonly=false` always |
| `POST /eth/v1/remotekeys` | `remote_keys_post` | `{remote_keys:[{pubkey,url}]}`; statuses imported/duplicate/error |
| `DELETE /eth/v1/remotekeys` | `remote_keys_delete` | deleted/not_found/error |
| `POST /eth/v1/validator/{pubkey}/voluntary_exit?epoch=` | `voluntary_exit_post` | signs with Capella domain (EIP-7044); index looked up on BN |

Evidence: `vero/src/api/keymanager/fee_recipient_endpoints.py:21-60`, `gas_limit_endpoints.py:21-54`, `graffiti_endpoints.py:22-55`, `remote_key_manager_endpoints.py:21-78`, `voluntary_exit_endpoints.py:21-40`; `vero/src/providers/keymanager.py:353-395`. **Not implemented:** Local Key Manager (`/eth/v1/keystores` import/export/delete) — by design (`keymanager_api.md:53-56`). Not implemented: any custom health/status routes.

### 7.2 Auth and persistence
- Bearer token read from `--keymanager-api-token-file-path` (default `<data-dir>/keymanager-api-token.txt`); auto-generated 32 random bytes hex if missing; file must be mode `0o600` (`api.py:24-59`). 401 if header missing, 403 if wrong (`middlewares.py:14-27`).
- SQLite `vero.db` in WAL mode, table `keymanager_data(pubkey PK, url, fee_recipient, gas_limit, graffiti)` with versioned migrations (`vero/src/providers/db/db.py`; `migrations.py`). Imported keys persist across restarts ("You only need to do this once", `keymanager_api.md:109-113`).

### 7.3 Loading and runtime changes
- Remote-signer mode: all keys on the signer, same fee recipient/graffiti/gas limit for all (`keymanager_api.md:82-87`).
- Keymanager mode: one `RemoteSigner` instance per distinct URL, shared across pubkeys; mapping rebuilt atomically under a lock on every import/delete; retired signers closed (`keymanager.py:102-159`; test `vero/tests/providers/test_keymanager.py:54`). ~15 KiB memory per key (`test_keymanager.py:49-50`).
- New keys start duties after the next validator-status refresh (slot 31) and duty update (next epoch). Deleted keys with already-scheduled duties: single `sign` raises `PubkeyNotFound`; batch signing logs and skips (`keymanager.py:397-452`).
- Overrides take effect immediately in memory for the next `prepare_beacon_proposer`/registration/proposal (`keymanager.py:200-277`).

---

## 8. Observability

### 8.1 Metrics (Prometheus, `/metrics` on `--metrics-address` default `localhost`, `--metrics-port` default 8000; `vero/src/observability/_metrics.py:116-118`)
Names as scraped (prometheus_client appends `_total` to counters):

- Errors/health: `errors_total{error_type}` (types: attestation-consensus, attestation-publish, aggregate-attestation-produce/publish, block-produce/publish, sync-committee-*-produce/publish, duties-update, validator-status-update, signature, event-consumer, other) — `_metrics.py:18-34,120-126`; `vero_info{commit,version}`; `slashing_detected`; `validator_status{status}`; `event_loop_lag_seconds{time_since_slot_start}`, `event_loop_tasks` (`vero/src/observability/event_loop.py`).
- Beacon nodes: `beacon_node_score{host}`, `beacon_node_version{host,version}`, `checkpoint_confirmations_total{host}`, `head_event_time{host}` (fine 250 ms buckets to the attestation deadline, 1 s after), `vc_processed_beacon_node_events_total{host,event_type}`, `beacon_node_aggregate_attestation_participant_count{host}`, `beacon_node_sync_contribution_participant_count{host}`, `beacon_node_consensus_block_value{host}`, `beacon_node_execution_payload_value{host}` (`_metrics.py:41-77,149-158,233-279`).
- Duties: `duty_start_time{duty}`, `duty_submission_time{duty}` (250 ms buckets across the slot), `vc_published_attestations_total`, `vc_published_aggregate_attestations_total`, `vc_published_blocks_total`, `vc_published_sync_committee_messages_total`, `vc_published_sync_committee_contributions_total`, `vc_attestation_consensus_time` (25 ms–3 s buckets), `vc_attestation_consensus_failures_total` (`_metrics.py:80-106,160-219`).
- Signer: `signed_messages_total{signable_message_type}`, `remote_signer_score{host}` (`_metrics.py:281-291`).
- HTTP client (both BN and signer): `requests_total` and `request_duration_seconds` labelled `{service_type,host,method,path,status,request_type}` (path templated to avoid label explosion), `transmit_bytes_total{service_type,host}`, `receive_bytes_total{service_type,host}` (`vero/src/observability/api_client.py:22-105`).
- Process/python defaults from prometheus_client (`process_*`, `python_info`, `python_gc_*`) are used by the dashboards.

### 8.2 Grafana dashboards (`vero/grafana/`)
- **Vero - Simple** (`vero-simple.json`): Overview row — published blocks/attestations/sync messages/aggregates/contributions [1h], head events processed, validators by status, attestation consensus failures, slashing detection status, errors, version, beacon node score timeline.
- **Vero - Detailed** (`vero-detailed.json`): the above plus rows *Attestation Consensus* (p50/p80/p90/p99/max consensus time, distribution, heatmap, checkpoint confirmations per host bar/pie), *Duty Start Time* and *Duty Submission Time* (per duty p99/max/mean + heatmaps), *Beacon node — $beacon_node_host* (version, score, network traffic, processed events, request rate by status/method/path, request duration, consensus/execution block value, aggregate & sync participant heatmaps), *Remote signer* (health score, request rate, traffic, signing duration by request type, signed-message rate), *Errors* status history, *Misc* (CPU, RSS, uptime, versions, event-loop lag p99, event-loop tasks, GC).

### 8.3 Tracing and profiling
- OpenTelemetry SDK; enabled when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; OTLP **gRPC** exporter with `BatchSpanProcessor`; resource `service.name=io.serenita.vero`, `service.version`; all other `OTEL_*` env vars honoured by the SDK (`vero/src/observability/_tracing.py`; `instrumentation.md:312-326`).
- Pyroscope continuous profiling via `PYROSCOPE_SERVER_ADDRESS` / `PYROSCOPE_TAGS`, with span-profiles processor (`_profiling.py`).

### 8.4 Logging
- `--log-level` (CRITICAL…DEBUG, default INFO) to stdout; tracebacks only printed at DEBUG; additionally a **rotating DEBUG log** `debug.log` (5 MB × 4 backups) always written to the data dir via a background queue listener (`vero/src/observability/_logging.py:26-77`). Non-default CLI values are logged at startup (`args.py:110-128`). Human-readable slot/epoch, "Proceeding with best block by value", "Using X as best beacon node" warnings, etc.

### 8.5 Health endpoints
- **None** for Vero itself in OSS (only `/metrics` and the authenticated Keymanager API). The healthcheck endpoint referenced by sponsor "Automatic Failover" is not present in this codebase. Liveness must be inferred from metrics (`vero_info`, `beacon_node_score`, `event_loop_*`).

---

## 9. Deployment and operational

| Topic | Finding | Evidence |
|---|---|---|
| Config mechanism | CLI flags only (argparse). No config file. Env vars only for observability (`OTEL_*`, `PYROSCOPE_*`), `PYTHON_CPU_COUNT`, `GIT_TAG`/`GIT_COMMIT`. `--version` prints version. | `vero/src/args.py:131-296,299-304`; grep of `os.getenv` |
| Full flag list | `--network` (mainnet, gnosis, hoodi, chiado, custom; required), `--network-custom-config-path`, `--remote-signer-url` / `--enable-keymanager-api` (exactly one), `--beacon-node-urls` (required), `--beacon-node-urls-proposal`, `--attestation-consensus-threshold`, `--fee-recipient` (required), `--data-dir` (`/vero/data`), `--graffiti` (`Vero <version>`), `--gas-limit` (per-network), `--use-external-builder`, `--builder-boost-factor` (90), `--enable-doppelganger-detection`, `--keymanager-api-token-file-path`, `--keymanager-api-address` (localhost), `--keymanager-api-port` (8001), `--metrics-address` (localhost), `--metrics-port` (8000), `--log-level` (INFO), `--ignore-spec-mismatch`, `--force-json-wire-format`, `----DANGER----disable-slashing-detection`. | `vero/src/args.py:139-295`; `vero/docs/docs/reference/cli_reference.md`; `vero/tests/test_args.py:390-466` (asserts list is complete) |
| Networks | mainnet, gnosis, hoodi, chiado bundled (configs + presets mainnet/gnosis/minimal); `custom` loads a YAML config and fetches genesis from the first BN. Holešky removed in v1.3.1. Gnosis-specific: 5 s slots, consensus-value-only block comparison, 17M gas default. | `vero/src/spec/configs/__init__.py:12-101`; `vero/src/providers/vero.py:49-53,72-91`; `changelog.md:517`; `multi_beacon_node.py:369-375` |
| Docker | `ghcr.io/serenita-org/vero:<tag>`, python 3.12-slim, non-root `vero` uid 1000, `EXPOSE 8000 8001`, `ENTRYPOINT python main.py`; build provenance + SBOM attestations in CI. | `vero/Dockerfile`; `vero/.github/workflows/docker.yml:73-90`; `vero/docs/docs/usage/running_vero/docker.md` |
| Compose guidance | Single Vero container, 3 BN URLs, one signer, volume `./data:/vero/data`, `stop_grace_period: 1m` because shutdown may wait up to ~54 s for duties. | `vero/compose-example.yaml` |
| Native | `pip install -r requirements.txt` or `uv sync`; `python src/main.py`. | `running_vero/native.md` |
| Ecosystem | eth-docker (`vero-vc-only.yml` + web3signer), Dappnode/Sedge/EthPillar for BN pairs, Kurtosis `ethereum-package` `vc_type: vero` (also used in CI with `use_remote_signer: true`). | `quick-start/setting_up_remote_signer.md:739-780`; `vero/.github/assertoor/vero.yml`; `vero/CONTRIBUTING.md:55-62` |
| Multi-instance operation (OSS) | Not supported for the same keys; docs warn of slashing. Sponsor features Devo (active-active) and Automatic Failover (active-passive, experimental) address this outside the OSS repo. | Section 3 |
| Hot reload | Only via Keymanager API (keys, fee recipient, gas limit, graffiti). No SIGHUP/config reload; BN list, threshold, signer URL fixed for the process lifetime (docs' "temporarily increase your ... threshold" implies restart). | `professionals.md:412-416`; `args.py` |
| Process model | Single asyncio process; a `ProcessPoolExecutor` (default 1 worker) only for >100-message signing batches; logging file writer on a thread. Small dependency set: aiohttp, apscheduler, msgspec, spy-ssz (Rust SSZ bindings), prometheus-client, opentelemetry, pyroscope, pyyaml. | `initialize.py:114-119`; `vero/pyproject.toml:8-20`; `changelog.md:456,481` |
| Resource footprint | Test asserts the event loop is not 100% busy at 1 s slots; ~15 KiB/key in Keymanager mode; event-loop lag warning at >500 ms; dashboards track CPU/RSS. No published sizing numbers. | `vero/tests/test_main.py:19-52`; `test_keymanager.py:49-50`; `event_loop.py:19-25` |
| HA guidance in docs | Run each client pair on a separate machine; ≥3 pairs so one can be down; up to 5 pairs allows 2 down; no single client on a majority; keep RTT <200 ms; first BN should be the one wired to mev-boost; sponsors get "high availability". | `quick-start/architecture.md:668`; `home_stakers.md:310-316`; `professionals.md:347-354,358-364`; `latency.md`; `cli_reference.md:374-380` |
| Release/QA | Sigma Prime audit (2026); pytest with `filterwarnings=error`; weekly Beacon-API-spec conformance test; weekly spec-value verification; daily pip-audit; Kurtosis assertoor (Lodestar+Nethermind, Fulu at epoch 1, 3 s slots) on each build. MIT licensed. | `vero/.github/workflows/*.yml`; `vero/.github/assertoor/vero.yml`; `sponsorship/index.md:4-6` |

---

## 10. Other notable features

- **Graceful, duty-aware shutdown**: waits for block proposals due within 3 slots and for the current slot's duties before exiting (`vero/src/shutdown.py:11-59`).
- **Duty-aware startup with cached duties** so a restart can attest in its first slot (`duty_cache.py`; `attestation.py:59-71`).
- **SSZ wire format** for block production and publishing by default (v1.4.0) with JSON fallback warning (`beacon_node.py:664-695`).
- **Fast-then-slow signature publishing**: publishes whatever is signed within 0.5 s, then the rest, so slow signer responses don't hold back the majority (`validator_duty_service.py:191-229`).
- **Selection-proof pre-signing and due-soon prioritisation** for large validator counts (`attestation.py:651-686`).
- **RANDAO pre-signing** one slot ahead of proposals (`block_proposal.py:126-130`).
- **Per-host consensus contribution metrics** (`checkpoint_confirmations_total{host}`) let operators see which clients are confirming checkpoints — useful for detecting a lagging/buggy client before it matters (`beacon_node.py:385-386`; changelog v0.9.0 "Track attestation consensus contributions").
- **Event-loop lag monitor** with warnings (`observability/event_loop.py`).
- **Beacon API spec conformance test** run against the latest published spec (`vero/tests/beacon_api_spec.py`; `.github/workflows/beacon-api-spec.yml`).
- **Compatibility matrix**: Caplin 3.0+, Grandine 1.1+, Lighthouse 7.0+, Lodestar 1.29+, Nimbus 25.4+, Prysm 6.0+, Teku 25.4.1+ (`vero/docs/docs/usage/compatibility.md`).
- **Gnosis Chain / Chiado support** as first-class networks (`spec/configs/gnosis.yaml`, `chiado.yaml`).
- **Response-size and SSE-size caps** as DoS hardening (`beacon_node.py:46-48`).
- **Keymanager token file permission enforcement** (v1.4.0).
- **Talks/resources** documenting the design rationale (`vero/docs/docs/introduction/more_resources.md`).

---

## Appendix A — Explicit "not supported" list relevant to HA

1. Multiple Vero instances for the same keys (OSS) — no coordination, no lock, no health endpoint, no leader election. Sponsor-only Devo/Failover.
2. Local slashing protection or EIP-3076 import/export.
3. Multiple/failover remote signer URLs for one key; signer retry.
4. Local keystores.
5. Client certificates / auth headers toward beacon nodes or signer.
6. Config file / env-var configuration of flags; runtime reload of BN list or threshold.
7. Eviction of a degraded-but-initialized beacon node from fan-out (score only affects single-node picks).
8. Cross-validation of produced blocks between beacon nodes.
9. Native Dirk / threshold signing (only via unaudited third-party sidecar).
10. Health/readiness HTTP endpoint for the Vero process.
11. Gloas fork (Electra/Fulu only at this version).

## Appendix B — Docs vs. code discrepancies noted

- Event stream: docs say single-node (`cli_reference.md:381`), code subscribes to all BNs (`event_consumer.py:45-50`).
- `--graffiti` docs say "Defaults to an empty string" (`cli_reference.md:428`); code default is `"Vero <version>"` (`args.py:196`; changelog v1.2.0).
- Docs describe Path A as attesting "as soon as enough beacon nodes confirm the data's finality checkpoints" — accurate; but note the head block root itself comes from the single fastest node (`multi_beacon_node.py:569-594`), not from a threshold.
