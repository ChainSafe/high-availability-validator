# Remote signer design audit

Date: 2026-11-11. Reviewed all 11 documents in `specs/remote-signer` at
`074a6344ed10`, including the working-tree README update. Design review only;
no signer implementation, cloud deployment, or hardware validation.

**Recommendation: resolve P0 findings before implementing the signing and migration paths.**
The windowed CAS design is viable under A5/A6. Bundle composition and interchange
handling currently break its safety argument.

Priorities: **P0** signing-safety blocker; **P1** resolve before production;
**P2** compatibility or operational correction. Attestation examples use `(source, target)`.

## P0 findings

### R1 — Key bundles are not bound to their safety configuration

References: [04, Payload](../remote-signer/04-secrets.md#payload-plaintext-json),
[04, Key release](../remote-signer/04-secrets.md#key-release),
[02, start](../remote-signer/02-signer.md#start).

Every field is optional in an individual bundle; launch flags select the bundle set.
An operator can combine a genuine keys-only bundle from deployment A with a genuine
configuration bundle from B. B's honest store has no history for A's keys. Both
deployments can then authorize conflicting signatures. Equality checks see no
conflict because the keys-only bundle contains no configuration.

**Required:** bind each key-bearing bundle to its network, authoritative store identity,
policy, and required import/configuration manifest. Reject omitted or substituted
members. Successful KMS decryption alone does not authenticate a bundle's authority
over another bundle's keys. Preserve this binding through credential and TLS rotation.

### R2 — Import does not establish EIP-3076 lower bounds

Reference: [03, EIP-3076](../remote-signer/03-slashing-store.md#eip-3076).

Importing a minimal file containing only block slot `100` leaves `lowerBound = null`
because the window does not overflow. The draft then accepts slot `99`, which the
previous signer may already have signed. Likewise, importing `(5, 10)` permits
`(5, 9)`. Neither request conflicts with the retained entry; both enter unknown history.

[EIP-3076 conditions 2, 4, and 5](https://eips.ethereum.org/EIPS/eip-3076#conditions)
require import floors independently of pruning.

**Required:** raise slot/source/target floors on every import, including singleton files
and repeated imports. Preserve existing stronger floors. Specify known-root retry
exceptions and empty-list handling.

### R3 — Import discards information needed for surround checks

Reference: [03, EIP-3076](../remote-signer/03-slashing-store.md#eip-3076).

For duplicate target `12`, the merge retains the higher source: `(4, 12)` and
`(8, 12)` become `(8, 12, unknown-root)`. The draft then permits `(6, 11)`, although
the discarded `(4, 12)` surrounds it. Include an earlier `(2, 8)` entry and this
still passes the import floors required by R2. Conflicting input may already represent a
slashable history; import must not authorize further conflicting signatures.

Pruning also assumes surround-free history, but import never establishes that invariant.

**Required:** reject/quarantine conflicting histories, or conservatively collapse the
affected key to maxima with no retry exceptions. Validate the merged history before
pruning; retaining only the higher source at a duplicate target is insufficient.

### R4 — Combining incomplete history with compact state produces unsafe exports

References: [03c, Reading and export](../remote-signer/03c-signing-history.md#reading-and-export),
[03, EIP-3076](../remote-signer/03-slashing-store.md#eip-3076).

Counterexample:

1. Block `101` was signed; its asynchronous log entry was lost.
2. Current state retains `103..110`, with lower bound `102`; audit history still contains `100`.
3. Export emits `100`, synthetic `102`, and `103..110`.
4. A complete importer establishes minimum slot `100` and may sign a conflicting `101`.

The synthetic entry does not encode a separate floor once older audit entries lower
the file's minimum. This follows from the
[interchange conditions](https://eips.ethereum.org/EIPS/eip-3076#conditions).

**Required:** separate migration export from audit export. A conservative minimal
migration export can use authoritative slot/source/target maxima with unknown roots.
Include detailed entries only if they preserve the required floors. Enumerate keys
from authoritative inventory; history alone misses keys whose log never flushed.

## P1 findings

### R5 — Migration has no exclusive handover protocol

References: [02, start](../remote-signer/02-signer.md#start),
[03c, Reading and export](../remote-signer/03c-signing-history.md#reading-and-export),
[04, Tooling](../remote-signer/04-secrets.md#tooling).

A read-only export can finish while another signer writes a later authorization.
Starting the destination from that export loses the later reservation. Boot-time
import also lacks a rule excluding already-running peers. Replaying an old bundle
after a store migration can reactivate the old authority.

**Required:** define a per-key migration lifecycle: disable source signing across all
instances, drain requests, export, import durably, then activate the destination.
Prevent old instances/bundles from resuming. Apply imports through CAS without
overwriting concurrent state; persist completion before readiness. These constraints
match [EIP-3076 migration guidance](https://eips.ethereum.org/EIPS/eip-3076#general-recommendations).

### R6 — A visible reservation is not necessarily durable authorization

References: [03, Algorithm](../remote-signer/03-slashing-store.md#algorithm),
[03d, PostgreSQL retry](../remote-signer/03d-storage-considerations.md#postgresql-identical-request-retry).

Already identified in 03d, but absent from the normative interface. PostgreSQL can
expose a locally committed reservation whose replication wait was cancelled. Another
signer can take `allow, no write` and return its signature; failover can then lose
that reservation. [Patroni documents this visibility/durability gap](https://patroni.readthedocs.io/en/latest/replication_modes.html#synchronous-mode).

**Required:** define durability for both new writes and identical retries under the
chosen failure model. A read must establish durable authorization, or retries must
complete a backend-specific durability barrier before signing. Specify safe promotion
and stale-writer exclusion; “primary only” is insufficient.

### ~~R7 — The universal fork gate rejects valid voluntary exits~~

**Addressed (2026-11-12, `e69e069`, `b32a5b3`):** [02, Signing](../remote-signer/02-signer.md#signing) derives every domain from the signer's own config, has a separate Exit flow, and lists the signed object, domain type and signing slot per method. Fork-boundary and EIP-7044 tests remain under Validation.

~~Reference: [02, sign pipeline](../remote-signer/02-signer.md#sign-pipeline).~~

~~The pipeline accepts only current/previous `fork.currentVersion`. Post-Deneb exits
use the Capella signing domain, even after Capella leaves that pair.
[The consensus rule](https://ethereum.github.io/consensus-specs/specs/deneb/beacon-chain/#modified-process_voluntary_exit)
and [Lodestar's pinned client](https://github.com/ChainSafe/lodestar/blob/d2440f7e84/packages/validator/src/util/externalSignerClient.ts#L332)
agree. An enabled exit can therefore be rejected before signing.~~

~~The generic root-computation step also omits each type's signed object, domain, and
epoch selector. Request wrappers are not always the signed object: a sync message
signs its block root; aggregation selection signs a slot.~~

~~**Required:** specify a per-type signing table and derive domains from trusted network
configuration. Validate client metadata against those rules. Separate supported SSZ
forks from historical domain exceptions;~~ test fork boundaries and EIP-7044 exits.

### R8 — Policy remains optional on an unauthenticated signing API

References: [README, Q1](../remote-signer/README.md#open-questions),
[04, Payload](../remote-signer/04-secrets.md#payload-plaintext-json),
[07, Access control](../remote-signer/07-load-balancing.md#access-control).

**Partly addressed (2026-11-12, `3e3eaa2`):** exits need a separate `admin` role and are refused until API authentication exists (D21, [06, Roles](../remote-signer/06-cli-api.md#roles-d21)). Registrations are signed for any `signing` client with no content policy (decision; README todos). API authentication is still open (Q11).

~~This is acknowledged but unresolved.~~ Any reachable client can request ~~exits or~~
fee-recipient registrations. Operator-controlled network rules cannot protect against
the stated malicious operator. No mandatory policy/default behavior is specified.

**Required:** ~~close Q1 before implementation. Disable exits by default;~~ require an
explicit registration policy and define behavior when it is absent. ~~State whether
exit enablement authorizes every caller.~~ A registration allowlist cannot verify the
execution fee recipient inside an opaque `BLOCK_V2.body_root`.

### R9 — `attested = yes` does not establish trusted cluster activity

References: [03, Query rules](../remote-signer/03-slashing-store.md#algorithm),
[06, Extension](../remote-signer/06-cli-api.md#extension-attested-query-d18),
[HA startup procedure](../ha-validator/doppelganger-protection.md#procedure-proposed).

The response includes reservations written before signing, imported records, and
synthetic lower bounds. The HA client treats `yes` as permission to skip doppelganger
detection. A recent imported vote from an external signer can therefore produce
`VerifiedSafe` without establishing a verified cluster session. Unauthenticated
requests can also create recent reservations.

**Required:** describe this endpoint as reservation evidence. Do not use it alone to
certify key ownership or safe startup. Specify separate, trusted cluster verification
state and provenance, or retain the startup observation period. This concerns the HA
extension's promise; A7 already excludes external key copies from core signer safety.

## P2 findings

| ID | Finding | Required change |
| --- | --- | --- |
| R10 | [06](../remote-signer/06-cli-api.md#web3signer-api) specifies `/upcheck` as `OK`; [Lodestar](https://github.com/ChainSafe/lodestar/blob/d2440f7e84/packages/validator/src/util/externalSignerClient.ts#L190) requests JSON and expects `{"status":"OK"}`. | Specify content negotiation and the JSON response; run a real client compatibility fixture. |
| R11 | [03](../remote-signer/03-slashing-store.md#algorithm) permits three attempts with two 2-second calls each: nearly 12 seconds before queueing/signing. [07](../remote-signer/07-load-balancing.md#settings) promises failover within a slot from `5 s × 2` alone. | Define an end-to-end duty deadline, bounded queues, transport retries, and client failover. Include health-check timeout and routing delay; [NLB intervals are approximate and health decisions distributed](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/target-group-health-checks.html#health-check-settings). |
| R12 | [05](../remote-signer/05-tee.md#forwarder-nitro-mock) kills startup after 120 seconds, while [Q6](../remote-signer/README.md#open-questions) permits keystore loading estimated at approximately 15 minutes for 1000 keys. | Size/configure the boot deadline for supported bundles; benchmark keystore loading and rolling-restart capacity. |

## Decisions still required

- **Trust model:** retain A5/A6 for v1, or select the stronger authority proposed in
  [03d](../remote-signer/03d-storage-considerations.md#decisions-required). Hostile storage
  administrators are outside the current guarantee. The in-memory maximum is only
  partial rollback detection; 03d already disproves the broader claim in 01.
- **Production backend:** select one and specify durability, regional failures, time
  semantics, bootstrap, and recovery. Never infer “unused key” merely from missing state.
- **Custody lifecycle:** specify credential rotation without recovering discarded raw
  keys, old-image/bundle revocation, and trusted KMS policy administration. Restrict
  `ReEncryptFrom` and grant creation as well as direct decryption;
  [KMS re-encryption has separate permissions](https://docs.aws.amazon.com/kms/latest/developerguide/kms-api-permissions-reference.html).
- **Compatibility target:** name supported networks, forks, and client versions.
  ~~The pinned Lodestar client already contains additional Gloas/Heze request types;
  support must be explicit before advertising compatibility with those forks.~~
  (Addressed 2026-11-12: the five types are specified in 02; D13 covers the previous fork onward.)
- **History contract:** call it best-effort audit. “Every signature,” “complete export,”
  and a one-flush-interval loss bound contradict disabled history, retry backlogs,
  overflow drops, and crash-before-flush behavior.

## Validation and acceptance

Review validation: reproduced R2–R4 with a small executable model. Exhaustively checked
611,520 request/state/window combinations over epochs `0..6`, histories up to four
entries, and window sizes `1..3`; pruning accepted no conflicting vote from valid,
surround-free histories. This is bounded evidence, not a proof or implementation test.
Cross-checked EIP-3076, consensus signing rules, AWS/Patroni documentation, and the
Lodestar client at `d2440f7e84`.

Before production, require:

| Area | Acceptance case |
| --- | --- |
| Bundle trust | Mix genuine bundles from different deployments; omit required configuration/import; replay a retired configuration. Startup must refuse. |
| Import/export | Singleton/minimal files, repeated imports, conflicting sources, missing roots, pruned history gaps, and compact export into a complete importer. No previously protected duty reopens. |
| Concurrency | Conflicting and identical requests across signers; lost CAS responses; crash after reservation. Conflicts never both sign; identical retries remain safe. |
| Durability | Cancel PostgreSQL replication wait, retry elsewhere, then fail over. A returned signature's reservation must survive. |
| Migration | Source receives requests during export and after cutover. It must be fenced before destination activation. |
| Protocol/API | Known signature vectors for every supported type, fork transitions, EIP-7044 exits, and the pinned client's actual wire requests. |
| Availability | Store latency, signer loss, client retry, keystore boot, and rolling upgrade under duty load. Measure deadline completion, not only request rate. |
