# Lodestar Validator Client — Feature Inventory (HA-focused baseline)

- Repository: `/Users/matthewkeil/dev/chainsafe/lodestar`, branch `mkeil/high-availability-design`, HEAD `57bd7a28a0` (2026-09-24 working tree)
- Packages read: `packages/validator/src/**`, `packages/cli/src/cmds/validator/**`, `packages/cli/src/options/**`, `packages/api/src/utils/client/**`, `packages/api/src/keymanager/**`, `packages/api/src/beacon/client/events.ts`, `packages/beacon-node/src/api/rest/base.ts`, `packages/beacon-node/src/monitoring/**`, `packages/state-transition/src/util/clock.ts`, `docs/pages/**`
- All file paths below are relative to the repo root. Line numbers are from the current working tree.
- "Not supported" statements are based on absence in the source read; anything I could not confirm is marked **unverified**.

---

## 1. Beacon node connectivity and redundancy

### 1.1 Multi-BN configuration
- **Feature:** Accepts one or more beacon node URLs; all VC traffic goes through a single `HttpClient` that holds the ordered URL list.
- **Flags:** `--beaconNodes <url>[,<url>...]` (alias `--server`), array, comma-split, default `["http://127.0.0.1:9596"]`.
- **Evidence:** `packages/cli/src/cmds/validator/options.ts:201-210`; client built in `packages/validator/src/validator.ts:195-210` (duty client) and `:351-363` (bootstrap client for genesis/spec).
- URLs are de-duplicated by `baseUrl`; empty/invalid URLs throw at construction. `packages/api/src/utils/client/httpClient.ts:111-138`.
- **Per-URL options** (`timeoutMs`, `headers`, `bearerToken`, wire formats) exist on `UrlInit` programmatically (`httpClient.ts:72-76`, `packages/api/src/utils/client/request.ts:29-36`) but there is **no CLI surface** for per-URL settings; the CLI passes plain strings.

### 1.2 URL selection / failover semantics (exact algorithm)
- **Feature:** Primary-with-fallbacks, score-gated racing. Not round-robin, not fan-out-when-healthy.
- **Evidence:** `packages/api/src/utils/client/httpClient.ts:157-277`.
- Constants: `URL_SCORE_MAX = 10`, `URL_SCORE_MIN = 0`, success `+1`, error `-2` ("require 2 success to recover from 1 failed request", "10 success to mark the URL as healthy") — `httpClient.ts:45-50`. All scores initialised to `MAX` (`:140-141`).
- Single URL: request goes straight to that URL; no scoring, no retries (`DEFAULT_RETRIES = 0`, `:30`, `:162-169`). The VC never sets `retries` (grep of `packages/validator/src` and `packages/cli/src/cmds/validator` for `retries` is empty).
- Multiple URLs (`requestWithFallbacks`, `:176-277`):
  1. Outer loop walks the URL list in order.
  2. Inner loop sends the request to `url[i]`, then **stops if `score[i] >= MAX`** (`:255-258`). So while the primary is healthy, **only the primary is queried**.
  3. If the primary's score is `< MAX`, the same request is **also sent concurrently** to the next URL(s) until one with a `MAX` score is reached (typically primary + first fallback). First `ok` response resolves; late responses are discarded (`:219-251`).
  4. If **all** queried URLs fail, the last error/response is returned to the outer loop which advances to the next unqueried URL(s) (`:261-273`). Only the last error is surfaced (`TODO` at `:244`).
- **Failure definition:** any thrown fetch error (connection, DNS, abort/timeout) or any non-2xx `ApiResponse` (`:221-250`). No distinction by status code, so a 503 `NodeIsSyncing`, a 400, or a 404 all decrement the score.
- **Cold-failover latency (HA-critical):** on the *first* failure of a healthy primary, the request is only sent to the primary; the VC waits for the full request timeout (default one slot, see 1.4) before trying the fallback sequentially. Only after the score drops below `MAX` do subsequent requests race primary+fallback. This is inherent in the `break` at `:255-258` plus the sequential outer loop.
- **Fallback scores never decay while the primary is healthy** (they are only touched when queried), so a dead fallback is discovered only during an actual failover.
- Operator visibility: debug log "Requesting fallback URL" (`:205`), metric `vc_rest_api_client_request_to_fallbacks_total{routeId,baseUrl}` (`:204`), gauge `vc_rest_api_client_urls_score{urlIndex,baseUrl}` (`:148-154`), and an **every-epoch warning** "Primary beacon node is unhealthy" emitted only when `urlsScore[0] === 0` (`packages/validator/src/validator.ts:155-168`).

### 1.3 Submissions: fan-out vs fail-over
- **Behaviour:** Publishing (attestations, aggregates, blocks, envelopes, sync messages, registrations, subscriptions) uses the same `request()` path — so submissions are sent to **one node when the primary is healthy**, and to primary+fallback concurrently only while the primary is degraded. There is **no "broadcast to all beacon nodes" mode**.
- **Evidence:** every service calls `this.api.*` on the shared client, e.g. `packages/validator/src/services/attestation.ts:185`, `:258`; `packages/validator/src/services/block.ts:280-292`, `:397-408`; `packages/validator/src/services/syncCommittee.ts:187`, `:261`; `packages/validator/src/services/ptc.ts:148`.
- **Not supported:** cross-checking or majority-voting of duty data or attestation data between nodes; the first successful response is used as-is (`httpClient.ts:221-224`).
- **Not supported:** per-duty routing (e.g. block production pinned to a specific node). Exception-by-design: Gloas stateful payload flow requires the *same* node that produced the block, see 6.5.

### 1.4 Timeouts and wire format
- Duty client timeout defaults to `config.SLOT_DURATION_MS` (12 s mainnet) unless `--http.requestTimeout` is set (`packages/validator/src/validator.ts:203-207`; flag `packages/cli/src/cmds/validator/options.ts:382-386`). Bootstrap client (genesis/spec) uses the library default 60 s (`httpClient.ts:29`; `validator.ts:355-357`).
- Timeout is an `AbortController` per request; timeouts surface as `TimeoutError` (`httpClient.ts:351-357`, `:396-403`).
- `--http.requestWireFormat json|ssz` (default json) and `--http.responseWireFormat` (default ssz) (`options.ts:368-380`; defaults `httpClient.ts:37-43`). A 415 on an SSZ request is retried once as JSON and the route is pinned to JSON for that URL thereafter (`httpClient.ts:316-341`).
- `User-Agent: Lodestar/<version>` header on all BN requests (`packages/cli/src/cmds/validator/handler.ts:174`).

### 1.5 Authentication to beacon nodes
- **Feature:** HTTP Basic auth via credentials embedded in the URL (`https://user:pass@host`), converted to an `Authorization: Basic` header and stripped from the URL; bearer token is supported in the request-init type but has **no CLI flag**.
- **Evidence:** `packages/api/src/utils/headers.ts:90-102`; `packages/api/src/utils/client/request.ts:26-28`. Logs/metrics print only the URL origin (`packages/utils/src/url.ts:39-41`).
- **Not supported:** mTLS/client certificates for BN connections (no TLS options anywhere in the validator CLI options).

### 1.6 Sync/health tracking (`SyncingStatusTracker`)
- **Feature:** Every slot, calls `GET /eth/v1/node/syncing`; logs "Node is syncing" (warn) / "Node is synced" (info on transition); sets gauge `vc_beacon_health` to `READY(0)` if `!isSyncing && !isOptimistic && !elOffline`, `SYNCING(1)` otherwise, `ERROR(2)` on request failure; runs registered `runOnResynced` callbacks (which re-poll duties) when transitioning from syncing/error to synced.
- **Evidence:** `packages/validator/src/services/syncingStatusTracker.ts:25`, `:52-87`; consumers `attestationDuties.ts:69-74`, `syncCommitteeDuties.ts:98-103`, `ptcDuties.ts:35-40`.
- `isNodeOptimistic()` gates sync-committee participation (`packages/validator/src/services/syncCommittee.ts:73-76`).
- **HA caveat:** the status request goes through the fallback-capable client, so with multiple BNs the reported status is that of *whichever node answered*; a fully dead primary with a healthy fallback reads as "Node is synced". The only primary-specific signal is the epoch warning in 1.2 and the score gauge.
- **Not supported:** per-node health polling of fallbacks, or selecting a node based on head slot / sync distance.

### 1.7 Event stream usage (`ChainHeaderTracker`)
- **Feature:** Subscribes once at start to SSE `head` (plus `execution_payload_available` when `GLOAS_FORK_EPOCH` is configured). Caches head slot/root/`executionOptimistic`, notifies duty services (`runOnNewHead`) and emits `chainHead` / `executionPayloadAvailable` on the internal emitter.
- **Evidence:** `packages/validator/src/services/chainHeaderTracker.ts:45-68`, `:88-125`; started in `validator.ts:177`.
- **Primary only:** the events client is constructed with `httpClient.baseUrl`, which is `urlsInits[0]` (`packages/api/src/beacon/client/index.ts:39`; `httpClient.ts:99-101`). The event stream **does not fail over** to fallback nodes.
- Reconnect: the `EventSource` library auto-reconnects to the same URL; `ECONNREFUSED`/`EAI_AGAIN` errors are silently ignored; a 400/500 closes the stream permanently (no re-subscribe) (`packages/api/src/beacon/client/events.ts:50-66`).
- Consequence when primary is down: `waitForBlockSlot` never resolves early so attestations/sync messages fall back to the BPS deadlines (`attestation.ts:82-85`, `syncCommittee.ts:89-92`); head-event-driven reorg re-fetch of duties stops; PTC early-submit path (`ptc.ts:64-72`) never fires early.

### 1.8 Startup checks against the beacon node
- Waits for genesis, polling every 12 s; 404 is logged as "Waiting for genesis" (`packages/validator/src/genesis.ts:6-21`).
- Fetches `/eth/v1/config/spec` and asserts spec-critical params match the VC's config (`validator.ts:371-373`; `packages/config/src/chainConfig/params.ts:24-54`). Mismatch aborts startup with `NotEqualParamsError`.
- Persists `genesisValidatorsRoot` and `genesisTime` in the validator DB on first run and refuses to start if the connected BN's values differ (protects against pointing a DB at another network) (`validator.ts:473-502`).
- Logs configured BN URLs, wire formats and timeout (`validator.ts:358-363`).

### 1.9 Other connectivity behaviours relevant to node swapping
- Beacon-committee and sync-committee subnet subscriptions are **re-pushed every epoch** even if unchanged, explicitly "to help with fast re-subscriptions if the BN goes offline or we swap to a different one" (`attestationDuties.ts:203-207`, `syncCommitteeDuties.ts:220-224`).
- Validator index discovery batches `POST /eth/v1/beacon/states/head/validators` at 10 000 pubkeys per request (`packages/validator/src/services/indices.ts:13`, `:104-124`).
- `BlockDutiesService` acknowledges a race between epoch poll and head-event refetch and relies on "the same BN serves both calls" (`packages/validator/src/services/blockDuties.ts:326-331`) — an assumption weakened by fallback routing.
- CLI subcommands `voluntary-exit` and `bls-to-execution-change` use the full `--beaconNodes` list via `getClient({urls})` (`voluntaryExit.ts:82`, `blsToExecutionChange.ts:56`); `slashing-protection` uses only `beaconNodes[0]` (`packages/cli/src/cmds/validator/slashingProtection/utils.ts:35-44`).

---

## 2. Signer layer

### 2.1 Signer model
- Two signer types: `Local {secretKey}` and `Remote {url, pubkey}`; each pubkey maps to exactly **one** signer. `packages/validator/src/services/validatorStore.ts:65-79`, `:150`, `:212`.
- Signing dispatch: local `secretKey.sign(signingRoot)` (blst) with `vc_local_sign_time_seconds`; remote → `externalSignerPostSignature` with `vc_remote_sign_time_seconds` and `vc_remote_sign_errors_total` (`validatorStore.ts:1139-1181`).

### 2.2 Local keystores
- **Import paths / precedence** (`packages/cli/src/cmds/validator/signers/index.ts:18-42`, `:43-144`): `--interopIndexes` → `--fromMnemonic` → `--importKeystores` → `--externalSigner.fetch|pubkeys` → persisted keystores + persisted remote keys.
- **Flags:** `--importKeystores <path...>` (alias `--keystore`), `--importKeystoresPassword <file>` (alias `--passphraseFile`), interactive password prompt if omitted; `--force` ignores lockfiles; hidden `--disableKeystoresThreadPool`. `packages/cli/src/cmds/validator/options.ts:340-359`, `:212-215`; prompt in `signers/importExternalKeystores.ts:28-42`; `deposit_data-*.json` filtered out (`:44-69`).
- **`validator import` subcommand:** verifies password, writes keystore + password to the persisted layout without locking, prints "DO NOT USE THE ORIGINAL KEYSTORES TO VALIDATE WITH ANOTHER CLIENT" (`packages/cli/src/cmds/validator/import.ts:42-110`).
- **Persisted layout:** `$dataDir/keystores/<pubkey>/voting-keystore.json`, `$dataDir/secrets/<pubkey>`, `$dataDir/remoteKeys/<pubkey>`, `$dataDir/proposerConfigs/<pubkey>`, `$dataDir/cache/` (`packages/cli/src/cmds/validator/paths.ts:47-90`); files written `0600` (`keymanager/persistedKeys.ts:56`, `:147-148`, `:271`).
- **Decryption thread pool:** `@chainsafe/threads` pool, size `min(keystoreCount, availableParallelism)`, concurrency 1 per worker; aborts remaining tasks on first error (`keymanager/decryptKeystoreDefinitions.ts:65-96`; `decryptKeystores/threadPool.ts:20-35`; `poolSize.ts`).
- **Keystore cache:** after a successful decrypt, all secret keys are concatenated and re-encrypted into one EIP-2335 file at `$dataDir/cache/local_keystores.cache` (or `imported_keystores.cache`) under the concatenated passwords; subsequent starts decrypt once (`keymanager/keystoreCache.ts:11-91`; `signers/index.ts:99`, `:133`). Pubkey mismatch invalidates the cache.
- **Lockfiles (single-host duplicate guard):** every loaded keystore gets a `proper-lockfile` `.lock`; a second process on the same host fails with "already in use by another process" unless `--force` (`packages/cli/src/util/lockfile.ts:7-19`; `decryptKeystoreDefinitions.ts:145-157`). `validator list` and `voluntary-exit` force-bypass locks (`list.ts:26`, `voluntaryExit.ts:90`). Locks are process-local; **no cross-host guard**.

### 2.3 Remote (external) signer
- **Protocol:** Web3Signer-compatible remote-signing API (docs also name Diva) — `GET {url}/api/v1/eth2/publicKeys`, `POST {url}/api/v1/eth2/sign/{pubkey}`, `GET {url}/upcheck`. `packages/validator/src/util/externalSignerClient.ts:133-140`, `:145-181`, `:186-194`; docs `docs/pages/run/validator-management/external-signer.md`.
- **Request body:** `type`, `signingRoot`, `fork_info {fork{previous_version,current_version,epoch}, genesis_validators_root}` (omitted for `DEPOSIT`, `VALIDATOR_REGISTRATION`, `BUILDER_REQUEST_AUTH`) plus the typed payload (`externalSignerClient.ts:94-124`, `:153-177`). Post-Deneb `VOLUNTARY_EXIT` uses the Capella fork (`:297-320`). `BLOCK_V2` sends only a `block_header` for Bellatrix+ (`:241-260`).
- **Signing types implemented:** `AGGREGATION_SLOT, AGGREGATE_AND_PROOF, AGGREGATE_AND_PROOF_V2, ATTESTATION, BLOCK_V2, DEPOSIT, RANDAO_REVEAL, VOLUNTARY_EXIT, SYNC_COMMITTEE_MESSAGE, SYNC_COMMITTEE_SELECTION_PROOF, SYNC_COMMITTEE_CONTRIBUTION_AND_PROOF, VALIDATOR_REGISTRATION, EXECUTION_PAYLOAD_ENVELOPE, PAYLOAD_ATTESTATION, PROPOSER_PREFERENCES, BUILDER_REQUEST_AUTH` (`externalSignerClient.ts:23-40`). Legacy `BLOCK` type is not implemented (`:240`).
- **Transport:** plain `fetch`, JSON only, headers `Accept`/`Content-Type` only; **no request timeout, no retry, no auth header, no mTLS/client-cert configuration** (`externalSignerClient.ts:170-177`). HTTPS works only if the URL scheme is https and the server cert is trusted by Node.
- `externalSignerUpCheck` is exported but **never called** by the VC or CLI (grep: only definition and re-exports).
- **Flags:** `--externalSigner.urls <url...>` (alias `--externalSigner.url`), `--externalSigner.pubkeys <hex...>` (implies urls), `--externalSigner.fetch` (implies urls, conflicts pubkeys), `--externalSigner.fetchInterval <ms>` (default once per epoch). `packages/cli/src/cmds/validator/options.ts:396-440`.
- **Multiple signer URLs:** supported **only with `--externalSigner.fetch`**; each URL is queried for its key list, every pubkey is bound to the first URL that reported it, duplicates on other URLs are warned and ignored (`signers/index.ts:199-239`). Startup **fails if any configured signer is unreachable** (`:213-219`). `--externalSigner.pubkeys` with >1 URL is a hard error (`:183-190`).
- **`externalSignerSync`:** with `--externalSigner.fetch`, every `fetchInterval` each URL is polled; new pubkeys are added as remote signers for that URL, missing pubkeys are removed from the store. A failing poll logs an error and makes no changes (`packages/validator/src/services/externalSignerSync.ts:20-82`).
- **Remote keys via keymanager API:** `POST /eth/v1/remotekeys` persists `{pubkey,url}` to `remoteKeys/<pubkey>` and adds the signer live (`keymanager/impl.ts:284-324`; `persistedKeys.ts:183-208`).
- **Signer failover: not supported.** A pubkey has one URL; if that signer errors the duty fails for that key (`validatorStore.ts:1161-1178`). There is no secondary URL, no health-based re-binding, no retry.
- **Threshold / distributed signing: not implemented in the VC.** Distributed validation is supported only indirectly via `--distributed`, where a DVT middleware (e.g. Obol Charon) sits in the beacon-node position (see 4.4).
- Testing-only key sources: `--interopIndexes`, `--fromMnemonic` + `--mnemonicIndexes` (hidden; mnemonic refused on mainnet) (`options.ts:515-541`; `signers/index.ts:50-75`).

---

## 3. Slashing protection

### 3.1 Storage and design
- Always enabled, cannot be disabled (docs `docs/pages/run/validator-management/vc-configuration.md:143-145`). LevelDB at `$dataDir/validator-db` (hidden `--validatorsDbDir`) (`packages/cli/src/cmds/validator/handler.ts:73-76`, `:114-117`; `paths.ts:26-40`; `options.ts:194-199`).
- Buckets: `slashingProtectionBlockBySlot=20`, `slashingProtectionAttestationByTarget=21`, `slashingProtectionAttestationLowerBound=22`, `slashingProtectionMinSpanDistance=23`, `slashingProtectionMaxSpanDistance=24`, `validator_metaData=41` (`packages/validator/src/buckets.ts:2-16`).
- **Blocks:** keyed `pubkey || slot`; rejects a different signing root at the same slot (`DOUBLE_BLOCK_PROPOSAL`) and any `slot <= min recorded slot` (`SLOT_LESS_THAN_LOWER_BOUND`); identical root is idempotent (`packages/validator/src/slashingProtection/block/index.ts:24-66`; repo `block/blockBySlotRepository.ts`).
- **Attestations:** keyed `pubkey || targetEpoch`; rejects source>target, double vote (same target, different root), source below the min-span lookback of the latest attestation, surround votes via **min-max surround** with `DEFAULT_MAX_EPOCH_LOOKBACK = 4096`, and interchange-derived lower bounds (`source < minSource`, `target <= minTarget`) (`slashingProtection/attestation/index.ts:39-144`; `minMaxSurround/minMaxSurround.ts:23`, `:35-109`). Recent hardening: `fix: reject attestation source epochs below the min-span lookback (#9999)` (`72d1886ee4`).
- Enforcement is in `ValidatorStore.signBlock` / `signAttestation` before any signature request, for **both local and remote signers** (`validatorStore.ts:689-694`, `:775-784`). Errors increment `vc_slashing_protection_block_errors_total` / `..._attestation_errors_total`.
- Check-then-insert is **not transactional** (comment: "should only be called in the same (exclusive) transaction", `attestation/index.ts:146-154`, `block/index.ts:68-75`); safe only because a single process owns the DB.
- No pruning of historical entries ("TODO: Implement safe clean-up", `attestation/index.ts:46`, `block/index.ts:31`).
- `hasAttestedInEpoch` (used by doppelganger restart detection) (`slashingProtection/index.ts:58-60`).

### 3.2 Interchange import/export
- Formats: EIP-3076 **v5** and legacy **complete v4**; genesis validators root must match (`slashingProtection/interchange/parseInterchange.ts:8-55`; `interchange/types.ts:6-9`). Export always v5 (`packages/cli/src/cmds/validator/slashingProtection/export.ts:63`).
- Import also pre-computes spans and lower bounds and rejects an import set whose highest-target attestation does not carry the highest source (`attestation/index.ts:166-200`).
- **CLI:** `validator slashing-protection export --file <f> [--pubkeys ...]`, `validator slashing-protection import --file <f>`, `--force` uses a zero GVR if the BN cannot be reached and the network is unknown (`slashingProtection/export.ts`, `import.ts`, `options.ts:8-15`, `utils.ts:34-56`). GVR sourced from DB metadata → known network → `beaconNodes[0]`.
- **Keymanager:** `POST /eth/v1/keystores` accepts `slashing_protection` (imported before keys are added), `DELETE /eth/v1/keystores` returns v5 interchange for the deleted pubkeys (`keymanager/impl.ts:137-145`, `:241-266`).

### 3.3 Where protection lives with a remote signer; coordination
- With Web3Signer the VC **still enforces its own local DB** before calling the signer; the signer's own slashing DB (if any) is independent and the VC has no awareness of or integration with it.
- **Not supported:** shared/remote slashing DB, cross-instance coordination, or any locking beyond LevelDB's own single-process directory lock (**unverified** whether Lodestar relies on that lock intentionally). Two VC instances must not share `validator-db`.
- Design docs are empty stubs: `docs/pages/contribution/advanced-topics/slashing-protection.md` is a single title line.

---

## 4. Safety mechanisms

### 4.1 Doppelganger protection
- **Flag:** `--doppelgangerProtection` (alias `--doppelgangerProtectionEnabled`), **default `false`** (`packages/cli/src/cmds/validator/options.ts:361-366`).
- **Algorithm** (`packages/validator/src/services/doppelgangerService.ts`):
  - `DEFAULT_REMAINING_DETECTION_EPOCHS = 1` (`:12`). On `registerValidator` (called from `ValidatorStore.addSigner` before the key is usable, `validatorStore.ts:618-626`): if `currentEpoch <= 0` skip; else if the slashing DB shows the key attested in `currentEpoch - 1`, detection is **skipped as a restart** (`:59-100`, issue #5856). Otherwise `nextEpochToCheck = currentEpoch + 1`, `remainingEpochs = 1`.
  - Every epoch, at **75% through the last slot of the epoch**, polls `POST /eth/v1/validator/liveness/{epoch}` for both `currentEpoch - 1` and `currentEpoch` for all unverified indices (`:114-177`; route `packages/api/src/beacon/routes/validator.ts:1365`).
  - Any `isLive` response for an epoch `>= nextEpochToCheck` marks a violator. On detection: all keys' `remainingEpochs = Infinity` (status `DoppelgangerDetected`), an error is logged, and `processShutdownCallback` fires, which sends **SIGINT to the process** (`:212-229`; `packages/cli/src/cmds/validator/handler.ts:83-87`).
  - Without violators, a not-live response for the previous epoch (with `nextEpochToCheck <= previousEpoch`) decrements `remainingEpochs`; at 0 the key is `VerifiedSafe` (`:237-256`). Net effect: a key registered in epoch N is first checkable at the end of N+1 and becomes safe at the end-of-epoch check in **N+2**, i.e. roughly two full epochs of skipped duties unless the restart shortcut applies.
- Gating: attester, proposer and PTC duties are filtered by `isDoppelgangerSafe` when downloaded (`attestationDuties.ts:253-256`, `blockDuties.ts:318-321`, `ptcDuties.ts:145-148`) and asserted again at signing (`validatorStore.ts:675`, `:768`, `:898`, `:934`). Sync-committee duties are **not** filtered (`syncCommitteeDuties.ts:270-273` checks only index membership).
- Metrics: `vc_doppelganger_validator_status_count{status}`, `vc_doppelganger_epochs_checked_total` (`packages/validator/src/metrics.ts:445-455`).
- Liveness data comes from the (fallback-capable) BN client only. Docs page is an empty stub (`docs/pages/contribution/advanced-topics/doppelganger-detection.md`).

### 4.2 Slashing detection / halting
- **Not present:** the VC does not watch the chain for slashings of its own keys, and does not halt on a slashing-protection violation; a violation throws for that one signing, is logged with `Error signing ...`, and the duty is skipped (`attestation.ts:157-163`, `block.ts:165-167`).
- Process-level halts: doppelganger detection (SIGINT), config/spec mismatch, genesis mismatch, no signers without `--keymanager`/`--externalSigner.fetch` (`signers/logSigners.ts:62-81`), unreachable external signer at startup, keystore lockfile conflict, trusted-payment guard.

### 4.3 Sign-time sanity checks (defence against a malicious/buggy BN)
- Refuse block with `slot > currentSlot` (`validatorStore.ts:669-672`); refuse attestation with `target.epoch > currentEpoch` (`:760-765`); duty/data consistency (`slot`, committee index, post-Electra index==0, post-Gloas index in {0,1}) (`:1184-1206`); PTC slot consistency (`:1208-1212`); envelope slot check (`:713-718`); proposer preferences only for future slots (`:930-932`).
- Builder-selection guard: with `executiononly`, a builder-sourced payload from `produceBlockV3` is rejected (`block.ts:450-467`).

### 4.4 `--distributed` mode (DVT, e.g. Obol Charon)
- **Flag:** `--distributed` "Enables specific features required to run as part of a distributed validator cluster" (`options.ts:444-447`; startup log `handler.ts:72`).
- Effects:
  1. Clock does **not skip slots** when a slot task overruns (`--clock.skipSlots` defaults to `!distributed`), because DVT middleware may hold HTTP requests until the signature threshold is met (`handler.ts:194-199`; `packages/state-transition/src/util/clock.ts:114-116`).
  2. Attestation aggregator selection: partial selection proofs are exchanged for combined proofs via `POST /eth/v1/validator/beacon_committee_selections` once per epoch and after duty reorgs (`attestationDuties.ts:212-221`, `:386-390`, `:422-440`, `:460-511`).
  3. Sync-committee aggregator selection via `POST /eth/v1/validator/sync_committee_selections` each slot with a timeout bounded by the contribution deadline (`syncCommitteeDuties.ts:139-149`, `:316-339`, `:358-419`).
- The VC itself does no threshold cryptography; the middleware is addressed as the beacon node.

### 4.5 Fee recipient and other guards
- `--strictFeeRecipientCheck` (global) and per-key `strict_fee_recipient_check`; forwarded to `produceBlockV3`/`V4` so the BN rejects payloads whose fee recipient differs (`options.ts:249-252`; `validatorStore.ts:380-384`; `block.ts:107`, `:123-127`, `:193`, `:243`).
- `--allowDangerousTrustedPayments` must be set to allow any `maxExecutionPayment > 0` from flags, proposer file or keymanager (`handler.ts:287-301`; `keymanager/impl.ts:399-407`).
- `--proposerSettingsFile` conflicts with previously persisted keymanager proposer configs (hard error) (`handler.ts:269-275`).
- Optimistic head: sync-committee duties skipped when node or head is optimistic (`syncCommittee.ts:73-76`, `:96-99`).
- Slot overrun: "Skipped slot due to task taking more than one slot to run" warning (`clock.ts:126-131`).

---

## 5. Duty scheduling and timing

### 5.1 Clock
- `Clock.runEverySlot`/`runEveryEpoch` run each task immediately at start and then at every boundary; with `skipSlots !== false` a slot task that overruns causes the next slot's task to be skipped (deliberate backpressure) (`packages/state-transition/src/util/clock.ts:97-137`). Hidden flag `--clock.skipSlots` (`options.ts:388-392`).

### 5.2 Attestations
- Per slot: wait for `head` event with `slot >= dutySlot` **or** `ATTESTATION_DUE_BPS` (1/3 slot), whichever first (`packages/validator/src/services/attestation.ts:78-85`). One `produceAttestationData(committeeIndex=0)` is fetched for all committees (`:88-95`, `:128-131`); each duty signs a copy; publish via `POST /eth/v2/beacon/pool/attestations` in one call (`:137-197`).
- `afterBlockDelaySlotFraction` (hidden `--afterBlockDelaySlotFraction`, default 0) can delay publishing after an early block, never past the cutoff (`:29`, `:172-179`; `options.ts:222-227`).
- Aggregation at `AGGREGATE_DUE_BPS`: `getAggregatedAttestationV2` per committee, sign `AggregateAndProof(V2 post-Electra)`, `publishAggregateAndProofsV2` (`:97-116`, `:209-269`).
- Duties: fetched for current and next epoch each epoch; `dependentRoot` tracked per epoch; reorg detection via head event `previousDutyDependentRoot`/`currentDutyDependentRoot` for current, next and next+2 epochs, with a pending-root re-check at 1/3 of the last slot of the epoch; re-poll on resync; retain 2 historical epochs (`attestationDuties.ts:64-74`, `:136-174`, `:244-300`, `:311-405`, `:443-451`).
- Subnet subscriptions batched at 8 738 per request and always re-sent (`:27`, `:201-239`, `:407-420`).

### 5.3 Block proposals
- Duties: `getProposerDuties` (v1) pre-Gloas each epoch plus a boundary poll at 9 167 bps of the last slot of the epoch; `getProposerDutiesV2` post-Gloas with next-epoch prefetch (EIP-7917 lookahead) (`packages/validator/src/services/blockDuties.ts:13-29`, `:136-187`, `:245-256`, `:305-346`).
- Head-event `dep_root` mismatch triggers a refetch of the affected epoch (`:189-234`).
- Per-slot notification de-duplicated per pubkey; late detections counted by `vc_new_proposal_duties_detected_total` (`:258-303`). Multiple proposers for one slot logged as a warning and all produced (`block.ts:79-85`).

### 5.4 Sync committee
- Per slot (post-Altair): skip if node optimistic; wait for block or `SYNC_MESSAGE_DUE_BPS`; head root from `ChainHeaderTracker` or `GET /eth/v1/beacon/blocks/head/root`; skip if head optimistic; sign+publish messages; at `CONTRIBUTION_DUE_BPS` produce and publish contributions per subcommittee (`packages/validator/src/services/syncCommittee.ts:61-131`, `:142-206`, `:218-269`).
- Duties per sync period for current and next period; subscriptions sent 2 epochs ahead; **no dependentRoot/reorg handling** (TODO) — duties are overwritten each epoch (`syncCommitteeDuties.ts:168-254`, `:290-311`).

### 5.5 PTC (payload timeliness committee, Gloas)
- Per slot post-Gloas: wait for `execution_payload_available` SSE for the **canonical head** at that slot or `PAYLOAD_ATTESTATION_DUE_BPS`; `producePayloadAttestationData` (204/undefined → skip); sign and `submitPayloadAttestationMessages` (`packages/validator/src/services/ptc.ts:51-162`).
- Duties: `GET /eth/v1/validator/duties/ptc/{epoch}` for current+next epoch with dependentRoot reorg handling mirroring attestations (`ptcDuties.ts:97-236`).

### 5.6 Gloas proposer/builder preferences
- `ProposerPreferencesService`: signs and submits `SignedProposerPreferences` (fee recipient, target gas limit) 8 slots (`SLOTS_PER_EPOCH/4`) before each local proposal, re-submits on dependent-root shift, only marks submitted after success (`packages/validator/src/services/proposerPreferences.ts:21`, `:54-132`).
- `BuilderPreferencesService`: pre-signs builder request auths and submits builder preferences on the same schedule for keys with external builders configured (`builderPreferences.ts:17`, `:46-141`).

### 5.7 Head events
- Consumers: `waitForBlockSlot` (attestation/sync), duty reorg handlers, PTC canonical payload check, sync-committee head root (`packages/validator/src/services/emitter.ts:36-52`; see 1.7).

---

## 6. Block production and MEV

### 6.1 Pre-Gloas flow (`produceBlockV3`)
- `signRandao` → `produceBlockV3(slot, randaoReveal, graffiti, feeRecipient, builderSelection, strictFeeRecipientCheck, blindedLocal, builderBoostFactor)` → parse `executionPayloadBlinded`/`executionPayloadSource` → `signBlock` → `publishBlindedBlockV2` or `publishBlockV2` with `broadcastValidation` (`packages/validator/src/services/block.ts:89-168`, `:391-447`). Metrics `vc_block_produced_total`, `vc_block_published_total`, `vc_block_proposing_errors_total{error}`, step timings.
- `--useProduceBlockV3` is deprecated/hidden; V3 is always used (`options.ts:315-319`).

### 6.2 Builder selection and boost factor
- **Flags:** `--builder` (alias for `--builder.selection default`), `--builder.selection default|maxprofit|builderalways|executionalways|executiononly` (`builderonly` rejected), `--builder.boostFactor <uint64>` (default 100, only used for `maxprofit`) (`options.ts:261-281`; parsing `packages/cli/src/util/proposerConfig.ts:151-185`).
- Defaults: pre-Gloas `executiononly`; post-Gloas `default` (boost 90, "slightly favors local block") (`validatorStore.ts:159-200`, `:336-378`). Post-Gloas `builderonly→builderalways`, `executiononly→executionalways` normalisation; an explicit per-key `boostFactor` forces `maxprofit`.
- Docs: `docs/pages/run/validator-management/vc-configuration.md:81-111`.

### 6.3 Validator registrations (pre-Gloas MEV-Boost)
- Every epoch (from `BELLATRIX_FORK_EPOCH-1`, not pre-genesis, stopped from Gloas), for keys whose selection is not `executiononly`, signs `ValidatorRegistrationV1{feeRecipient,gasLimit,timestamp,pubkey}` and calls BN `POST /eth/v1/validator/register_validator` in chunks of 512 (`packages/validator/src/services/prepareBeaconProposer.ts:65-123`). Registrations are cached and only re-signed when fee recipient or gas limit changes (`validatorStore.ts:1117-1137`). The VC never talks to relays directly (the BN's `--builder.url` does).

### 6.4 `prepareBeaconProposer`
- Every epoch from `BELLATRIX_FORK_EPOCH-1`, sends `{validatorIndex, feeRecipient}` for all known indices in chunks of 512 to `POST /eth/v1/validator/prepare_beacon_proposer` (`prepareBeaconProposer.ts:19-56`).

### 6.5 Gloas flow (`produceBlockV4`, in-protocol builders)
- **Flags:** `--builder.urls <url[#0xauth]...>`, `--builder.minBid <gwei>` (default 0), `--builder.maxExecutionPayment <gwei>` (default 0), `--allowDangerousTrustedPayments`, `--payloadLocal` (default true iff a single BN is configured) (`options.ts:283-313`, `:333-338`; URL/auth parsing `proposerConfig.ts:244-275`).
- Flow: build `builders[]` (per-entry pre-signed `BuilderRequestAuth`, pubkeys, payment caps, boost) → `produceBlockV4(..., includePayload: !payloadLocal, builderConfig)` → sign + `publishBlockV2` echoing `builderUrl` → if self-build: **stateless** (`payloadLocal=false`, envelope+blobs returned with the block, published via any node) or **stateful** (`payloadLocal=true`, `getExecutionPayloadEnvelope` from the *same* node then `publishExecutionPayloadEnvelope`); if builder bid, builder reveals (`block.ts:170-389`). Errors metric `vc_payload_envelope_proposing_errors_total`.
- **HA note:** with >1 `--beaconNodes` the VC automatically prefers the stateless flow so the envelope can be published through any node (`validator.ts:273-275`; `options.ts:336-337`).
- Startup "Builder config" log when Gloas is scheduled (`validator.ts:394-409`).

### 6.6 Broadcast validation
- `--broadcastValidation gossip|consensus|consensus_and_equivocation`, default `gossip` (`options.ts:321-325`; `handler.ts:306-319`; `validatorStore.ts:168-169`).

### 6.7 Fee recipient, gas limit, graffiti sourcing
- Fee recipient: per-key (keymanager/proposer file) → `--suggestedFeeRecipient` → `0x000…000` (`validatorStore.ts:281-292`; `options.ts:242-247`).
- Gas limit: per-key → `--defaultGasLimit` → network `GAS_LIMIT_SCHEDULE` (EIP-8261, evaluated per epoch from Gloas) → `60_000_000`; warns if configured > scheduled (`validatorStore.ts:390-413`; `options.ts:254-259`; schedule log `proposerPreferences.ts:134-146`).
- Graffiti: per-key → `--graffiti` (32 chars) → none; the Lodestar BN appends client info unless `--graffitiAppend false` on the BN (`options.ts:217-220`; `validatorStore.ts:312-334`; docs `proposer-config.md:9`).

---

## 7. Validator and account management

### 7.1 Keymanager API server
- **Flags:** `--keymanager` (default false), `--keymanager.auth` (default true), `--keymanager.tokenFile`, `--keymanager.port` (5062), `--keymanager.address` (127.0.0.1), `--keymanager.cors` (`*`), hidden `--keymanager.headerLimit`, `--keymanager.bodyLimit` (20 MB default, sized for interchange uploads), `--keymanager.stacktraces` (`options.ts:106-160`; defaults `keymanager/server.ts:17-25`).
- Bearer token: read from `--keymanager.tokenFile` or auto-generated as `api-token-0x<32 bytes>` at `$dataDir/validator-db/api-token.txt` (0600) (`server.ts:47-56`, `:67-75`; `handler.ts:233-235`). Fastify `@fastify/bearer-auth` (`packages/beacon-node/src/api/rest/base.ts:150-152`). Warns when bound to a non-localhost address (`base.ts:206-208`).
- Writes to proposer settings return **403** when `--proposerSettingsFile` is in use (`handler.ts:209-215`; `keymanager/impl.ts:40-44`).

### 7.2 Routes implemented (`packages/api/src/keymanager/routes.ts:579-910`; impl `packages/cli/src/cmds/validator/keymanager/impl.ts`)
| Route | Behaviour |
|---|---|
| `GET /eth/v1/keystores` | Lists **local** signers only; `derivationPath:""`, `readonly:false` (`impl.ts:114-126`) |
| `POST /eth/v1/keystores` | Imports EIP-2335 keystores with passwords; optional `slashing_protection` interchange imported first; duplicates reported; decrypt in thread pool; persisted+locked before live add (`impl.ts:128-201`) |
| `DELETE /eth/v1/keystores` | Removes local signers from store and all duty services, deletes files, returns v5 interchange; statuses `deleted/not_active/not_found/error` (`impl.ts:203-267`) |
| `GET /eth/v1/remotekeys` | Lists remote signers `{pubkey,url,readonly:false}` (`impl.ts:269-282`) |
| `POST /eth/v1/remotekeys` | Adds remote signers live and persists to `remoteKeys/` (`impl.ts:284-324`) |
| `DELETE /eth/v1/remotekeys` | Removes remote signer and duties, deletes definition (`impl.ts:326-358`) |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/feerecipient` | Per-key fee recipient, persisted to `proposerConfigs/<pubkey>` (`impl.ts:46-65`) |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/graffiti` | Per-key graffiti; GET 404 when unset (`impl.ts:67-90`) |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/gas_limit` | Per-key gas limit; GET resolves schedule for current slot (`impl.ts:92-112`) |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/builder_boost_factor` | Per-key boost (`impl.ts:360-382`) |
| `GET/POST/DELETE /eth/v1/validator/{pubkey}/builder_config` | Per-key Gloas builder config (`minBid`, `builderBoostFactor`, `builders[]` with url/authData/pubkeys/caps); trusted-payment guard (`impl.ts:384-424`) |
| `GET /eth/v0/validator/{pubkey}/proposer_config` | Lodestar-specific: full effective per-key proposer config (`impl.ts:426-451`) |
| `POST /eth/v1/validator/{pubkey}/voluntary_exit?epoch=` | Returns a signed voluntary exit (does not publish) (`impl.ts:453-456`; `validator.ts:454-469`) |
- Metrics `vc_keymanager_api_rest_*` (`metrics.ts:380-411`).

### 7.3 Proposer settings file
- `--proposerSettingsFile <yaml>` with `proposer_config.<pubkey>` and `default_config` sections: `graffiti`, `strict_fee_recipient_check`, `fee_recipient`, `builder.{gas_limit,selection,boost_factor,min_bid,max_execution_payment,builders[]}`; CLI flags override `default_config`; `--builder.urls` plus file `builders` is an error (`packages/cli/src/util/proposerConfig.ts:16-130`, `:220-237`; docs `docs/pages/run/validator-management/proposer-config.md`). Marked alpha in the flag description (`options.ts:236-240`).
- Precedence at startup: persisted keymanager configs (if any) win and conflict with the file (`handler.ts:243-285`).

### 7.4 Runtime key changes
- `ValidatorStore.addSigner/removeSigner` plus `Validator.removeDutiesForKey` remove duties from block/attestation/PTC/sync services immediately (`validatorStore.ts:610-638`; `validator.ts:415-420`). Sources: keymanager API and external-signer sync.

### 7.5 CLI subcommands
- `validator import` (7.2 above / `import.ts`), `validator list` (bypasses locks, prints pubkeys grouped by signer URL) (`list.ts`, `signers/logSigners.ts:9-55`).
- `validator voluntary-exit [--pubkeys ...] [--exitEpoch N] [--yes] [--saveExitsPath dir]`: resolves indices via BN, signs locally or via external signer, publishes or writes `validator_<index>_exit.json`; handles `ALREADY_EXISTS` (`voluntaryExit.ts:29-190`).
- `validator bls-to-execution-change --publicKey --fromBlsPrivkey --toExecutionAddress`: signs with phase0 domain and publishes (`blsToExecutionChange.ts:18-91`).
- `validator slashing-protection import|export` (3.2).

---

## 8. Observability

### 8.1 Metrics
- **Flags:** `--metrics` (default false), `--metrics.port` (5064), `--metrics.address` (127.0.0.1) (`options.ts:451-470`). Server via `getHttpMetricsServer`; Node.js runtime metrics collected; a registry is also created (without a server) when only `--monitoring.endpoint` is set (`handler.ts:122-140`).
- **Metric families** (`packages/validator/src/metrics.ts`):
  - Info/config: `lodestar_version{version,commit,network}`, `vc_default_configuration{builderSelection,broadcastValidation}`.
  - Timing histograms relative to due deadlines: `vc_attester_step_call_{produce,publish}_{attestation,aggregate}_seconds`, `vc_sync_committee_step_call_*_seconds`, `vc_ptc_step_call_*_seconds`, `vc_proposer_step_call_{produce,publish}_block_seconds`.
  - Counters/gauges: `vc_published_{attestations,aggregates,sync_committee_message,sync_committee_contribution,payload_attestations}_total`, `vc_attestation_service_participants_in_aggregate_total`, `vc_attestation_service_errors{error}`, `vc_ptc_service_errors{error}`, `vc_block_produced_total`, `vc_block_published_total`, `vc_block_proposing_errors_total{error}`, `vc_payload_envelope_proposing_errors_total{error}`.
  - Duties: `vc_attester_duties_count`, `vc_attester_duties_epoch_count`, `vc_attestation_duties_reorg_total`, `vc_attestation_duty_slot` (Lighthouse-compatible name for Rocket Pool dashboards), `vc_proposer_duties_epoch_count`, `vc_proposer_duties_reorg_total`, `vc_new_proposal_duties_detected_total`, `vc_sync_committee_duties_*`, `vc_ptc_duties_*`, `vc_ptc_duty_slot`, `vc_indices_count`, `vc_discovered_indices_total`.
  - Signing: `vc_signers_count`, `vc_local_sign_time_seconds`, `vc_remote_sign_time_seconds`, `vc_remote_sign_errors_total`, `vc_sign_errors_total`, `vc_slashing_protection_{block,attestation}_errors_total`.
  - Beacon connectivity: `vc_beacon_health` (READY=0/SYNCING=1/ERROR=2), `vc_rest_api_client_request_time_seconds{routeId}`, `vc_rest_api_client_stream_time_seconds{routeId}`, `vc_rest_api_client_request_errors_total{routeId,baseUrl}`, `vc_rest_api_client_request_to_fallbacks_total{routeId,baseUrl}`, `vc_rest_api_client_urls_score{urlIndex,baseUrl}`.
  - Keymanager REST: `vc_keymanager_api_rest_{response_time_seconds,requests_total,errors_total,active_sockets_count,sockets_bytes_*}`.
  - DB: `vc_db_{read,write}_{req,items}_total{bucket}`, `vc_db_size_bytes_total`, `vc_db_approximate_size_time_seconds`.
  - Doppelganger: `vc_doppelganger_validator_status_count{status}`, `vc_doppelganger_epochs_checked_total`.

### 8.2 Remote monitoring (beaconcha.in style)
- **Flags:** `--monitoring.endpoint <url>`, `--monitoring.interval` (60 000 ms), hidden `--monitoring.initialDelay` (30 000), `--monitoring.requestTimeout` (10 000), `--monitoring.collectSystemStats` (false) (`options.ts:474-511`). `MonitoringService("validator", ...)` posts client stats (`validator_total`, `validator_active`, optional system stats) periodically; logs only the endpoint host (`handler.ts:142-158`; `packages/beacon-node/src/monitoring/service.ts:55-93`; `clientStats.ts:18`, `:181-193`).

### 8.3 Logging
- `--logLevel` (info), `--logFile` (default `$dataDir/validator.log`, `none` to disable), `--logFileLevel` (debug), `--logFileDailyRotate` (5), hidden `--logFormatGenesisTime`, `--logPrefix`, `--logFormat`, `--logLevelModule` (`packages/cli/src/options/logOptions.ts:16-70`; `handler.ts:59-65`). Old log files cleaned at start.
- HA-relevant log lines: "Primary beacon node is unhealthy" (epoch), "Requesting fallback URL" (debug), "Node is syncing"/"Node is synced", "Failed to check syncing status", "Doppelganger(s) detected", "Skipped slot due to task taking more than one slot to run", "Failed to fetch public keys from external signer", "Added/Removed remote signer".

### 8.4 Health endpoints
- **Not supported:** the VC exposes no `/health`/`/healthz` or readiness endpoint. The keymanager server registers only keymanager routes (`packages/api/src/keymanager/server/index.ts:13-19`). The metrics server is the only HTTP probe surface; `vc_beacon_health` and `vc_rest_api_client_urls_score` are the closest health signals.

---

## 9. Deployment and operational

### 9.1 Configuration mechanisms
- Flags as above; `--rcConfig <file.yml|.yaml|.json>` (nested maps or dotted keys); `--network mainnet|gnosis|sepolia|hoodi|plataberget|chiado|ephemery|dev` (default mainnet); `--paramsFile`; hidden `--params.<KEY>` overrides, `--preset`, `--presetFile`; `--dataDir` (default per network) (`packages/cli/src/options/globalOptions.ts:20-93`; `paramsOptions.ts`; `packages/cli/src/networks/index.ts:27-38`; `packages/cli/src/paths/global.ts:16-22`).
- `--externalSigner.urls` accepts a plain string in rc files for backward compatibility (`options.ts:401-407`).

### 9.2 Process model
- Single Node.js process; worker threads only for keystore decryption. Graceful shutdown on signal runs registered callbacks (abort controller, DB close, metrics/keymanager servers) (`handler.ts:78-97`, `:115`, `:138`, `:157`, `:204`, `:238`). Doppelganger detection self-terminates via SIGINT (`handler.ts:83-87`).
- `@lodestar/validator` is consumable as a library: `Validator.initializeFromBeaconNode({api: {clientOrUrls: ApiClient | string | string[]}})` accepts a **custom `ApiClient`**, allowing an embedder to supply its own multi-node/fan-out client (`packages/validator/src/validator.ts:62-69`, `:195-213`; exports `packages/validator/src/index.ts`).

### 9.3 Database
- One LevelDB directory (`validator-db`) holds slashing protection and metadata (GVR, genesis time). Also hosts the auto-generated keymanager `api-token.txt`. No remote/shared DB option.

### 9.4 Running multiple VC instances
- **Guards present:** per-keystore lockfiles (same host only, `--force` bypass); optional doppelganger protection (opt-in, ~2 epochs downtime, terminates the *later* starter); `validator import` warning about using keystores in another client.
- **Not present:** leader election / active-passive coordination, shared or replicated slashing DB, VC-to-VC communication, heartbeat between instances, automatic hand-off. Docs contain **no HA or multi-instance guidance**: the only VC docs are `docs/pages/run/validator-management/{vc-configuration,external-signer,proposer-config}.md` and the generated CLI reference `docs/pages/validator-management/validator-cli.md`; `doppelganger-detection.md` and `slashing-protection.md` are one-line stubs.
- The generated CLI reference in `docs/pages/validator-management/validator-cli.md` is stale relative to `options.ts` (e.g. still lists `--externalSigner.url` as a single string, `--defaultGasLimit` default 30 000 000, `builderonly` selection, goerli/holesky networks).

### 9.5 Networks
- `mainnet, gnosis, sepolia, hoodi, plataberget, chiado, ephemery, dev` (`packages/cli/src/networks/index.ts:27-38`). Fork order supported through Gloas (PTC, proposer/builder preferences, `produceBlockV4`).

### 9.6 Container/orchestration artefacts
- Not in the files scoped for this inventory — **unverified**.

---

## 10. Other notable features

- **Keystore decrypt cache** (2.2) — significantly faster restarts for large key counts.
- **SSZ request/response negotiation** with automatic per-route JSON fallback on 415 (1.4).
- **Gas limit schedule (EIP-8261)** consumed from network config with per-epoch evaluation and operator override logging (6.7; commit `b2cbfa50c2`).
- **Builder request auth pre-signing/caching** keyed by proposal slot and auth data, pruned per slot (`validatorStore.ts:1080-1115`).
- **Voluntary exit to file** (`--saveExitsPath`) for offline/pre-signed exits (commit `b2b4af3e21`).
- **Multiple external signers** (fetch mode) added in commit `21f758891e` ("feat: support connecting multiple external signers to validator client").
- **Fork-info forwarding to remote signer** fixed in `3932675174`.
- **`--http.requestTimeout`** added in `d73eccfa56`.
- **`--clock.skipSlots`** (hidden) added in `dcab62468a`.
- **Distributed aggregation selection once per epoch** (`493cc12d2f`) and resubscribe on current-epoch reorg (`e6d0f574ee`).
- Hidden testing flags: `--interopIndexes`, `--fromMnemonic`, `--mnemonicIndexes`, `--afterBlockDelaySlotFraction`, `--scAfterBlockDelaySlotFraction`, `--keystoresDir`, `--secretsDir`, `--remoteKeysDir`, `--proposerDir`, `--validatorsDbDir` (`options.ts:166-199`, `:222-234`, `:513-541`).

### Complete `validator` CLI flag list (from `packages/cli/src/cmds/validator/options.ts`)
`--keymanager`, `--keymanager.auth`, `--keymanager.tokenFile`, `--keymanager.port`, `--keymanager.address`, `--keymanager.cors`, `--keymanager.headerLimit`(h), `--keymanager.bodyLimit`(h), `--keymanager.stacktraces`(h), `--keystoresDir`(h), `--secretsDir`(h), `--remoteKeysDir`(h), `--proposerDir`(h), `--validatorsDbDir`(h), `--beaconNodes`, `--force`, `--graffiti`, `--afterBlockDelaySlotFraction`(h), `--scAfterBlockDelaySlotFraction`(h), `--proposerSettingsFile`, `--suggestedFeeRecipient`, `--strictFeeRecipientCheck`, `--defaultGasLimit`, `--builder`, `--builder.selection`, `--builder.boostFactor`, `--builder.minBid`, `--builder.urls`, `--builder.maxExecutionPayment`, `--allowDangerousTrustedPayments`, `--useProduceBlockV3`(h, deprecated), `--broadcastValidation`, `--blindedLocal`, `--payloadLocal`, `--importKeystores`, `--importKeystoresPassword`, `--disableKeystoresThreadPool`(h), `--doppelgangerProtection`, `--http.requestWireFormat`, `--http.responseWireFormat`, `--http.requestTimeout`, `--clock.skipSlots`(h), `--externalSigner.urls`, `--externalSigner.pubkeys`, `--externalSigner.fetch`, `--externalSigner.fetchInterval`, `--distributed`, `--metrics`, `--metrics.port`, `--metrics.address`, `--monitoring.endpoint`, `--monitoring.interval`, `--monitoring.initialDelay`(h), `--monitoring.requestTimeout`(h), `--monitoring.collectSystemStats`(h), `--interopIndexes`(h), `--fromMnemonic`(h), `--mnemonicIndexes`(h); plus log options (`--logLevel`, `--logFile`, `--logFileLevel`, `--logFileDailyRotate`, hidden `--logFormatGenesisTime`, `--logPrefix`, `--logFormat`, `--logLevelModule`) and global options (`--dataDir`, `--network`, `--paramsFile`, `--rcConfig`, hidden `--preset`, `--presetFile`, `--params.*`). `(h)` = hidden.
