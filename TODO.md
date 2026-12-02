# TODO

Remaining work for the remote signer. Updated 2026-12-01. What is built: [09-implementation.md](specs/remote-signer/09-implementation.md).

Open branches: `feat/nitro-native` (no PR yet).

Research behind the items below: [network I/O through `TeePlatform`](specs/research/network-io-through-tee.md) (N#), [image measurement](specs/research/image-measurement.md) (O#), [AWS Nitro](specs/remote-signer/05a-tee-aws.md) (05a), [GCP Confidential Space](specs/remote-signer/05b-tee-gcp.md) (05b), [Azure confidential containers](specs/remote-signer/05c-tee-azure.md) (05c).

## Decisions needed

| # | Decision | Options | Ref |
| --- | --- | --- | --- |
| D-e | GCP Confidential Space launch policy | `allow_cmd_override` true or false; env allowlist for `LaunchConfig` | O3 |
| D-h | Forwarder packaging on the Nitro parent | systemd + host install (Lido tee-signer), or a container with `/dev/nitro_enclaves`, hugepages and vsock (unverified). Next to discuss. | 05a |
| D-m | Lock the AWS KMS key policy (no account-root statement, nobody with `kms:PutKeyPolicy` / `kms:CreateGrant`) and have the signer check it at boot | Leaning locked (2026-11-22). Concern: the burden of a new KMS key and new bundles per release. Unlocked: the operator's cloud administrators are trusted. Candidate that keeps the lock without a key per release: sealed key policy + a publisher-owned approval tag compared in a protected IAM policy (`feat/aws-infrastructure`, unmerged, mocked plans only; it compares `ImageSha384` alone, so PCR1–3 need adding). | 05a |
| D-j | GCP as a production target | No / only with explicit acceptance in the bundle / only with an external key broker. Cloud KMS release is plain mutable IAM; no lock exists. | 05b |
| D-k | GCP hardware | TDX only (recommended), or also SEV | 05b |
| D-l | GCP: pin project number and service account in the provider condition | Both (recommended) | 05b |
| Z-a … Z-i | Azure: build at all, vault key type, immutable release policy, SNP report access, addon naming, stdio, network, bundle source, vault tier | See 05c "Decisions needed". Z-a waits on a live-vault test (05c O5). | 05c |
| D-n | NTS inside the enclave (follows D-g) | To confirm: an own client in the signer was built (`NtsTimeSource`, 2026-11-23) on the instruction to build the network time adapters. Alternative: a mature implementation as a second process in the image exporting per-operator observations (08 recommends; chrony, ntpd-rs). Either needs the forwarder datagram relay. | 08 "NTS adapter" |
| D-p | Default time sources (follows D-g) | Built in: PTB, Netnod, Cloudflare, BEV, System76, NIC.br. To confirm the set, and whether to ask the operators before a fleet depends on them. Only Netnod is verified end to end. | 08 "Time sources" |

## Decided

2026-11-22.

| # | Decision | Answer | Applied in |
| --- | --- | --- | --- |
| D-a | Credentials for KMS and the secret source on Nitro | The forwarder reads the instance-role credentials and passes them in `LaunchConfig`. No metadata-service path into the enclave. | 04, 05, 05a, 06 |
| D-c | Store credentials as static IAM keys in the bundle (Q8) | Accepted for now: static keys tied to a store-only service role. To refine later. | README Q8 |
| D-d | Nitro kernel | Own build, new enough for Node 26. Not the AWS 4.14.256 blob. | 05a Kernel; items 38, 27 |
| D-o | Kernel line, selected during implementation 2026-11-24 | 6.12 LTS, starting at 6.12.119. Node 26.13.1 preferred, 24.22.3 fallback, glibc on both architectures. Nitro qualification pending. | [Research](specs/research/nitro-node-compatibility.md); [local results](enclave/kernel/README.md) |
| D-f | Addon package | Stays `@lodestar/native-nitro` in this repo, as built. Azure naming remains Z-e. | — |
| D-g | Clock in a TEE | Build it: `QuorumClock` on NTS sources; on Nitro through a datagram relay in the forwarder. | 08; item 39 |
| D-i | Pin PCR3 (parent IAM role) in the KMS key policy | Yes. PCR4 (instance ID) stays unpinned so an instance can be replaced. | 04, 05a |

## `@lodestar/signer`

| # | Item | Spec | Notes |
| --- | --- | --- | --- |
| 1 | `SlashingInterchange`: EIP-3076 import and export | 03, 06 Boot step 6, Q3 | Next. Without import no existing validator can move onto this signer safely. A bundle with `interchange` refuses to start until then. |
| 3 | History export | 03c | Needed by `remote-signer history export` |
| 4 | DynamoDB 400 KB item limit | 03c | A history segment can exceed it. Follow-up to PR #2. |
| 5 | Tests against real services | — | Postgres SQL ran on PGlite (PostgreSQL 18.6) only. Real PostgreSQL / RDS: pool concurrency, SCRAM channel binding, certificate names (N3). Real S3 / DynamoDB conditional writes (N2). |
| 6 | Clock boot checks and quorum clock | 08 | Follow-up to PR #3 |
| 7 | SSZ header root cache hazard | 02 | |
| 8 | `TODO(mkeil)` in `historyStore.ts` `add` | 03c | |
| 9 | Differential test against lodestar's slashing protection | — | Exists only outside the repo; bring it in |

## `@chainsafe/remote-signer`

Built without a TEE (09): bundle with `passphrase` release and `file://` source, plaintext mode, `TeePlatform` `none`, API server with bearer roles, metrics, `start`, `bundle create`, `bundle inspect`, Dockerfile, kurtosis config.

Built for a TEE (09): forwarder (TCP, datagram relay, stop request), `nitro` platform, `enclave` entry point, `start --tee nitro`, hardware probe, image targets, and a test-only `mock` platform (`test/utils/mock`). `mock` runs end to end; `nitro` is untested in an enclave and lacks the items below. First hardware step: run the probe ([`enclave/README.md`](enclave/README.md)).

| # | Item | Spec | Notes |
| --- | --- | --- | --- |
| 10 | Run it on Hoodi, and for longer | 09, `docs/pages/remote-signer/testing.md` | Done on a kurtosis devnet (2026-11-21), about half an hour per run. Not yet: a public network, other validator clients, TLS and tokens end to end, days of running. |
| 36 | Performance work for 8,000 keys | `specs/performance-optimization.md` | Measured, nothing applied. First: `bundle create` storing raw keys; keystore thread pool and cache in plaintext mode; file store write path. |
| 37 | Open audit items | [10-audit.md](specs/remote-signer/10-audit.md) | Attested query fan-out; per-client connection limits; body limit against Gloas payload envelopes; a wrong host clock is untested |
| 11 | Networked stores in the application: `postgres`, `s3`, `dynamodb` on `platform.dial` | N-doc §9 | Needed for more than one signer. `Transport` module (`connectTls`, agents, `pg` stream factory) comes with it. |
| 12 | lodestar validator client flag to send a bearer token | 06 | Until then a lodestar client needs a signer without tokens |
| 15 | Leak detector as the `mock` test suite: patch `net.Socket.prototype.connect` and `dns`, fail on any use | N8 | Until then nothing proves the seam is complete. `mock` exists now. |
| 16 | AWS: `aws-kms` release, `s3://` and `awssm://` sources, explicit `credentials` on every client | 04 | Credentials come from `LaunchConfig.credentials` (D-a) and reach `selectKeyRelease` / `selectSecretSource` as `BundleContext`, with the platform to dial through. Trusted-host `aws-kms`, `awssm://` and `ssm://` exist on `feat/aws-infrastructure`, not on `dial`. |
| 17 | Nitro: `aws-kms-nitro` release (RSA keypair, CMS decryption of `CiphertextForRecipient`) | 04, 05, 06 | CMS decryption is not written or researched. Platform, forwarder, launch and the instance-role credentials in `LaunchConfig` (D-a) are built. |
| 39 | Clock in a TEE (D-g), remainder: counter qualification for platforms that require it; coarse time for certificate validity before the quorum; clock state in metrics and `/healthcheck`; a run against the default operators from EC2 | 08 | Built: `NtsTimeSource`, `QuorumClock` in `SignerNode` with default and bundle time sources. One public operator verified on the wire. Nitro counter trust accepted 2026-12-01; x86 TSC or kvm-clock, with the existing 500 ppm operating assumption. See [decision](specs/remote-signer/08-clock.md#nitro-elapsed-time-decision). |
| 18 | Root CA set per destination, passed as explicit `ca` | N6 | AWS services, RDS; later GCP, Azure |
| 19 | Latency of TLS over a non-socket stream on the signing path | N4 | Benchmark `mock` against `none` |
| 33 | `bundle tls`, `history export` | 04, 03c | |
| 34 | `signer_history_buffer_entries` | 06 | Needs a hook in `Signer` |
| 35 | kurtosis: `remote_signer_type` for this signer in `ethereum-package` | `kurtosis/README.md` | Replaces the argument-translating entry point |

## Native addon (`feat/nitro-native`)

| # | Item | Notes |
| --- | --- | --- |
| 20 | Review and merge | No PR opened yet |
| 21 | Run on Nitro hardware | vsock inside an enclave and the `/dev/nsm` call are untested. Loopback vsock on Linux 6.10 passes. (N1, N2) |
| 22 | Descriptor written to a listener's control socket but never read | Stays open until its remote peer disconnects. Only at shutdown. |
| 23 | Test-only unix-path exports (`vsock.testing`) | Keep, or move behind a build option |
| 24 | CI | The repo has no CI. Needs: Zig 0.16.0, `zig build test:vsock test:nsm`, binding tests on Linux with `vsock_loopback`. |
| 25 | lodestar's `test:tidy` Zig lint | Not copied |
| 26 | Publishing per-platform packages with zapi | Not set up |
| 32 | NSM `GetRandom` | 05 seeds entropy from it; the addon implements `Attestation` only (05a O5) |

## Image build and release

The [Nitro probe assembly procedure](enclave/hardware/README.md) is implemented
and hardware-tested; the full reproducible signer/Azure image spec remains open.
The three release follow-ups from [hardware qualification PR #18](https://github.com/ChainSafe/high-availability-validator/pull/18)
are tracked here: EIF pipeline integration (27), complete application reproducibility
(28), and hardware release gating (40). They follow the qualification PR; the clock
selection decision is already resolved in [08](specs/remote-signer/08-clock.md#nitro-elapsed-time-decision).

| # | Item | Ref |
| --- | --- | --- |
| 27 | **Integrate explicit EIF assembly into the normal build pipeline.** The probe assembly already works on hardware. Add a documented command/CI job consuming one recorded kernel run's manifest and matching architecture artifacts, application revision and pinned runtime digest. Use pinned AWS init and locked `eif_build`, preserve command-line bytes and omit `nsm.ko`; keep production and diagnostic targets separate. Complete when the job publishes the application EIF, input manifest, hashes, PCR0–2 and matching parent runtime together, validates architecture/input hashes/bootstrap contents, and verifies builder measurements against `nitro-cli describe-eif`, without manual source overlays or artifact selection. Azure `confcom` remains separate image-build work. | Image doc §7; [working assembly](enclave/hardware/README.md); item 38 |
| 28 | **Make the complete application image reproducible.** Investigate differing files and metadata in independent rootfs builds; pin remaining package/toolchain inputs, make generated files deterministic, and normalize timestamps/archive metadata using recorded inputs such as `SOURCE_DATE_EPOCH`. Complete when two clean builds on separate runners for each architecture produce identical EIF hashes and PCR0–2, plus identical OCI digests where published; publish `measurements.json`. Preserve diffs and fail the release check on disagreement. Same-input EIF assembly and kernel rebuilds already reproduce; independent application rootfs builds do not yet. x86 and ARM have separate expected outputs. | O2; [reproducibility finding](specs/research/nitro-kernel-hardware-results.md#findings-failures-and-limits); items 27, 30 |
| 40 | **Gate Nitro releases on hardware qualification.** Test the exact candidate EIF/manifest on supported x86, Graviton3 and Graviton4 hosts. Reuse stock controls, large payloads, kernel state, accepted clock policy, normal attestation, test-only KMS release/changed-image/debug denial, bounded pressure and lifecycle checks. Complete when individual result files determine pass/fail, overload acceptance criteria are explicit, and promotion references the reviewed tested EIF hash/PCR set; a successful orchestration exit alone is insufficient. Use reviewed Terraform plans and the logging wrapper; clean up on success or failure and permanently retain sanitized evidence, append-only resource history and KMS deletion dates. Keep hostile-parent limits explicit. | [Hardware procedure](enclave/kernel/HARDWARE-VALIDATION.md); [tooling](enclave/hardware/README.md); [results and limits](specs/research/nitro-kernel-hardware-results.md); items 27–29 |
| 29 | Nitro probe complete on c6i/G3/G4: predicted PCR0–2 match verified normal-mode attestation; approved KMS release and changed/debug denial pass. Final signer and Azure remain. | [Results](specs/research/nitro-kernel-hardware-results.md), O11 |
| 30 | Reproducibility of pinned binaries: Node, `@chainsafe/blst` prebuilds; addon built on Linux | O8, O9, O10 |
| 31 | No image was built in the research (registry unreachable). `linuxkit` determinism unverified; avoided by not using `nitro-cli build-enclave`. | O1 |
| 38 | Kernel build complete locally: signed/pinned 6.12.119, built-in NSM, ported vsock fix, hardening checks; both architectures reproduce and boot both Node majors in QEMU. AWS's design and every deviation from it are in 05d (2026-11-25). Nitro probe EIF integration and c6i/G3/G4 qualification complete without removing deviations. I10 source selection accepted 2026-12-01. Remaining: bounded-test limits and other open 05d decisions; final signer qualification. | [05d](specs/remote-signer/05d-nitro-kernel.md), [Build](enclave/kernel/README.md), [hardware gates](enclave/kernel/HARDWARE-VALIDATION.md), 05a O10 |

## Spec edits from the research

| Spec | Edit | Ref |
| --- | --- | --- |
| 04 | Two values per key during an upgrade. Never pin PCR8 alone. | Image doc §1 |
| 04 | Store TLS must verify the server; an unverified or plaintext store connection is refused at boot. | N-doc §9 |
| 05 | Rules: default credential chains and vendor metadata clients are forbidden; the rule is enforced by the leak-detector test | N-doc §9 |
| 05 | "Later" table: GCP Confidential Space pins `image_digest`; Azure ACI pins the CCE policy hash (`x-ms-sevsnpvm-hostdata`). Plain confidential VMs on both clouds are not targets. | Image doc §2, §3 |
| 05 | Nitro section: `eif_build` instead of `nitro-cli build-enclave`; publish PCR0–2; drop the CID 3 peer check. Parent vsock port 9000 is reserved for the `nitro-cli` heartbeat. | 05a |
| 05 | Rules: `sha512(publicKey ‖ nonce)` as report data fits neither GCP (token nonce 10–74 bytes) nor Azure (report data must be SHA-256 of the runtime data; the key travels as a JWK). Define the binding per platform. Format name `gcp-oidc` → `gcp-cs-jwt`. | 05b, 05c |
| 04 | Key release table: add `gcp-kms` and `azure-skr`; on Azure the vault key is exported into the TEE. Secret sources for GCP and Azure (`file://` is unusable on both). "No other principal may have `kms:Decrypt`" must also exclude the account-root statement and `kms:CreateGrant`. | 05a, 05b, 05c |
| 06 | `--tee` values for GCP and Azure; on GCP the API and metrics ports are fixed by the image's `EXPOSE`. | 05b, 05c |
| Image research §2, §3 | GCP condition example lacks `hwmodel`, digest and service-account tests; label table defaults for `log_redirect` and `monitoring_memory_allow`; Azure policy block lacks `x-ms-sevsnpvm-vmpl` and the single-authority rule; hash depends on the `confcom` version. | 05b, 05c |
| 05 | Q7 answered: native addon, not `socat`. Node cannot adopt an `AF_VSOCK` descriptor; the addon bridges to a unix socket pair. | `feat/nitro-native` |
| 06 | Server: fastify `serverFactory`; the application closes the listener; no client address. On GCP / Azure `LaunchConfig` arrives as allowlisted environment variables, not argv. | N-doc §9, image doc §7 |
| 08 | NTS on Nitro needs a datagram relay (N7) | N-doc §8 |

## Not verified

Listed in full in each research document's open items. The ones that could change a decision:

- Nitro: elapsed-counter trust accepted 2026-12-01 ([08 decision](specs/remote-signer/08-clock.md#nitro-elapsed-time-decision)); authenticated external quorum integration remains. Other follow-ups: real KMS attestation round trip and the CMS shape of its response (N2, 05a O2); Node on the own kernel under the Nitro hypervisor (05a O1, O10); forwarder in a container (05a O6).
- GCP: nothing was run. Provider condition and binding on a real project; restart after the image's `STABLE` attribute expires (05b).
- Azure: nothing was run. Whether an immutable release policy also stops a later `key_ops` change or survives backup / restore; without that, a vault crypto role may decrypt bundles outside the TEE (05c O5).
- Bare metal: SNP ID block behaviour (O5), TDX events per RTMR (O6), key broker defaults (O7). Only if bare metal becomes a target.
- GCP and Azure SDK clients against real endpoints (N9). Only if those platforms are built.

## Deferred (README Todos)

- Post-quantum keys.
- Stateless attestation validity checks.
- Validator registration content policy.
- Keymanager API on the remote signer.
