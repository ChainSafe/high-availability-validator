# 08 — Clock

Where the signer gets time on each platform, what can make it wrong, and what the design must do about it.

Status: research + design. The injected `Clock`, `SystemClock` and `StoreClock` are built (02). Not built: boot checks, quorum clock. Every factual claim cites a source (S-numbers, bottom). Anything not backed by a primary source is listed under Open items and is not relied on.

## What uses time

| Check | Doc | Unsafe if the signer's clock is | Effect |
| --- | --- | --- | --- |
| Time bound (Slashable) | 03 | Ahead | Far-future block / attestation signed: key lockout, latent surround vote (03b) |
| Not future (Guarded) | 02 | Ahead | Payload envelope / payload attestation signed for a future slot |
| Future only (Guarded) | 02 | Behind | Proposer preferences signed for a current or past slot. Not slashable. |
| Fork range | 02 | Either | Wrong set of forks accepted. Domain still comes from config. |

The check that protects funds fails only when the clock is **ahead**. A clock that is behind refuses valid duties (liveness), same as dropping requests.

## How a clock works

`now = start value + elapsed`.

| Part | Linux | Node |
| --- | --- | --- |
| Wall time | `CLOCK_REALTIME`: settable, jumps when set [S12] | `Date.now()` → `gettimeofday` [S14] |
| Elapsed | `CLOCK_MONOTONIC`: not settable, no jumps, rate still follows frequency adjustments [S12] | `performance.now()` → `uv_hrtime` → `clock_gettime(CLOCK_MONOTONIC)` [S13] |

Both read the kernel's current clocksource (`kvm-clock` or `tsc` in a VM). Three ways to be wrong:

| Failure | Cause |
| --- | --- |
| Wrong start value | Whoever supplies wall time at boot lies or is wrong |
| Wrong rate (drift) | Counter frequency error; nothing corrects it without a sync |
| Manipulation | Whoever supplies the counter or the wall time changes it at runtime |

## Platform facts

### `none`, embedded, `mock`

Machine and operator are trusted (README, `--tee none`). System clock, kept by the operator's NTP. `mock` is a child process on the same machine.

### Nitro

| Fact | Source |
| --- | --- |
| The hypervisor is the root of trust. The parent instance has no access to the enclave's vCPUs and memory. | S1 |
| The enclave kernel has `kvm-clock` and `tsc`; `kvm-clock` is the default. | S3 |
| `kvm-clock` data (wall clock at boot, running system time) is written into guest memory by the hypervisor. | S5 |
| Enclave kernel config has `CONFIG_PTP_1588_CLOCK_KVM=y`, no RTC class driver. | S4 |
| `ptp_kvm` reads the hypervisor's `CLOCK_REALTIME` through the `KVM_HC_CLOCK_PAIRING` hypercall. | S6 |
| The enclave clock is not synchronised after start and drifts about 1 s/day; AWS support suggested syncing to `/dev/ptp0`. | S7 (vendor blog relaying AWS support) |
| An open-source enclave runtime requires `/dev/ptp0` in the enclave and syncs to it. | S8 (third party) |
| The attestation document carries `timestamp`: "UTC time when document was created, in milliseconds since UNIX epoch". The document is generated and signed by the hypervisor. | S2 |
| An attacker who controls enclave time can make expired certificates valid and replay. | S3 |
| AWS publishes nothing on whether the parent instance can influence enclave time. A direct question on AWS re:Post has no AWS answer. | S9 |

Conclusion: every time input of the enclave (`kvm-clock`, `ptp_kvm`, NSM) is a hypervisor interface, and the hypervisor is already trusted (A1). Parent-independence follows from the architecture but is **not stated by AWS**. Treated as open (O1).

### Intel TDX

| Fact | Source |
| --- | --- |
| "The TSC inside a TD is guaranteed to be synchronized and monotonous, but not necessarily matching real time." | S10 |
| `kvmclock` "uses untrusted input from the host"; must be disabled with `no-kvmclock`. The kernel command line is measured and attestable. | S10 |
| The RTC is not hardened; wall time from it is "a potential security threat". | S10 |
| Recommended wall time source: a remote authenticated time server. | S10 |
| The guest kernel forces `X86_FEATURE_TSC_RELIABLE` ("TSC is the only reliable clock in TDX guest"). | S11 |
| `kvmclock` has no TDX-specific skip in the mainline kernel; only `no-kvmclock` or the rating rule removes it. | S11 |

Conclusion: elapsed time is trustworthy only when the clocksource is `tsc`. Wall time from the system clock is host-controlled.

### AMD SEV-SNP

| Fact | Source |
| --- | --- |
| Without Secure TSC the hypervisor controls TSC calculation: it can stop guest time, roll it back, or run it fast. | S15 |
| Secure TSC lets the guest use `RDTSC` securely; parameters come from the AMD security processor. | S15 |
| Guest support is in Linux 6.14 (absent in 6.13). KVM host support is in Linux 6.18 (absent in 6.17). | S11 |
| A paper argues the hypervisor can still influence the Secure TSC frequency. | S16 |

Conclusion: elapsed time is trustworthy only with Secure TSC, with a published caveat. Wall time from the system clock is host-controlled, as on TDX.

### Later platforms

| Platform | Hardware | Source | Clock |
| --- | --- | --- | --- |
| GCP Confidential Space | AMD SEV or Intel TDX Confidential VM; hardened Container-Optimized OS image | S17 | Docs say nothing about time. TDX rows above apply. SEV (non-SNP) not researched. Guest kernel is Google's (O4). |
| Azure confidential containers (ACI) | AMD SEV-SNP, Hyper-V isolated | S18 | Docs say nothing about time. SNP rows above apply. Guest kernel is Microsoft's (O4). |
| Bare metal SEV-SNP / TDX | As above | — | Rows above apply; we control the kernel command line. |

## Time sources

| Source | Authenticated to the signer | Who must be honest | Resolution | Available |
| --- | --- | --- | --- | --- |
| System clock | No | Whoever feeds the guest clock (hypervisor / host) + image | ns | Everywhere |
| System clock + `/dev/ptp0` sync | No | Hypervisor | ns | Nitro (S7, S8) |
| NSM attestation `timestamp` | Yes (hypervisor signature) | Nitro hypervisor | 1 ms | Nitro |
| Store server time | Yes (TLS ended in the signer) | Store operator (already A5, A6) | Per backend, below | Everywhere a network store is used |
| NTS (RFC 8915) | Yes | NTS server | Not researched | Needs an extra outbound dependency |

Store server time per backend:

| Backend | Value | Resolution | Source |
| --- | --- | --- | --- |
| `s3`, `dynamodb` | HTTP `Date` header. Present on live responses of both services. An origin server with a clock must send it on 2xx / 3xx / 4xx. | 1 s (`IMF-fixdate` has no fractions) | S19, S20 |
| `postgres` | `now()` = start of the current transaction, not the current instant. `clock_timestamp()` is the current instant. | µs | S21 |
| `memory`, `file` | Local system clock | ms | 03 |

## Authenticated sample + elapsed counter

`estimate(t) = sample + elapsed since the sample was received`.

- The server stamps the sample before sending; the signer receives it later. With a correct server clock (A6) and an honest elapsed counter, `estimate ≤ true time + resolution error`.
- Resolution error: < 1 s for `Date`. RFC 9110 does not say whether servers truncate or round, so it can be in either direction. Covered by `FUTURE_TOLERANCE_MS`.
- Response delay only moves the estimate back. A host that delays the response makes the signer refuse more, never less.
- So beyond the resolution error the estimate can be **behind, never ahead**: the direction that refuses, not the direction that signs far-future messages.
- The same bound holds for any authenticated source; RFC 8915 states that delay attacks cannot be fully prevented by cryptography and bounds their error by half the round-trip delay [S22].
- The Slashable flow uses the raw sample of its own read, with no elapsed term. It holds even when the elapsed counter is untrusted.
- Drift over a sample's life is negligible: 60 s (`TIME_SAMPLE_MAX_AGE_MS`) at 1 s/day ≈ 0.7 ms.
- A one-time sample at startup is not enough: at 1 s/day the 2 s tolerance is used up in two days.

## Design

`Signer` takes time through an injected clock and does not know its source. The application selects per platform.

```ts
interface Clock {
  /** Unix ms, for slot guards. May refresh its source. Rejects if no trustworthy time is available. */
  nowMs(): Promise<number>;
  /** Best estimate without I/O, any age. null if none yet. Not a safety input: fork range (02), history retention (03c). */
  estimateNowMs(): number | null;
  /** `Signer` reports the `serverTimeMs` of every slashing store read. Optional. */
  onStoreTime?(serverTimeMs: number): void;
}
```

| Implementation | Options | Platform rows below |
| --- | --- | --- |
| `SystemClock` | — | System clock |
| `StoreClock` | `store`, `genesisValidatorsRoot`, `storeTimeoutMs`, `trustElapsed` (default true) | Store time; `trustElapsed: false` where Elapsed = None |

Boot checks (Conditions column) belong to the application's platform code (05). Not built.

| Platform | Wall time | Elapsed | Conditions |
| --- | --- | --- | --- |
| `none`, embedded, `mock` | System clock | — | Operator runs NTP |
| `nitro` | Store time (today). System clock + `/dev/ptp0` sync, or NSM `timestamp`, once O1 / O2 are closed. | `kvm-clock` | Boot check: `current_clocksource` = `kvm-clock` (S3) |
| TDX | Store time | TSC | `no-kvmclock` on the measured command line, or boot check: `current_clocksource` = `tsc` |
| SEV-SNP with Secure TSC | Store time | TSC | Boot check: Secure TSC active, clocksource `tsc`; S16 caveat accepted |
| SEV-SNP without Secure TSC | Store time, fresh sample per check | None | No elapsed term anywhere: Guarded flows read the store each time |

Unchanged: the Slashable time bound keeps using the `serverTimeMs` of its own read (03) on every platform. It costs nothing and does not depend on the injected clock.

## Other signers

Read from source at the commits below.

| Signer | Runs in a TEE | Time check on signing | Time source |
| --- | --- | --- | --- |
| Lido tee-signer | Yes (Nitro, Azure, GCP) | Yes | Own trusted clock: NTS quorum, HTTPS `Date` quorum as coarse check |
| Puffer secure-signer | Yes (SGX) | None | — |
| Dirk | No | None | — |
| Web3Signer | No | None | — |
| Nimbus signing node | No | None (no slashing protection either) | — |
| tmkms, Horcrux (Cosmos) | No | None; height / round / step only | — |

Signers without a time check accept a far-future slot or epoch if it passes the slashing rules: Dirk and secure-signer compare against the stored watermark only (`rules/standard/signbeaconattestation.go`; `src/eth2/slash_protection.rs`), Web3Signer against its database. Their `time.Now` / `Instant` uses are tracing, metrics, certificate display and nonce expiry.

tee-signer, the only one with a time check:

| Aspect | Behaviour | File |
| --- | --- | --- |
| System clock | Treated as host-set on all three TEEs. A release build refuses to start on `nitro`, `azure` or `gcp` with the system clock. | `tee-signer/docs/runner.md`, `trusted-time/docs/nts.md` |
| Signing clock | NTS (RFC 8915) to servers of distinct operators, pinned roots, TLS ended in the TEE. At least 3 must agree. | `trusted-time/docs/nts.md` |
| Fail closed | No time if the error bound exceeds 100 ms, or the oldest sample of the quorum is over 60–90 s old | same |
| Elapsed | `CLOCK_MONOTONIC_RAW`; bound aged at 500 ppm; drift over 500 ppm against a 17-minute-old quorum refuses | same |
| Coarse check | Median of HTTPS `Date` readings, every 15 s, advance capped at 5 intervals, never goes back. NTS time must be within −30 s / +31 s of it. Signing never reads it. | `trusted-time/clock/clock.go`, `httpsdate.go` |
| Slot rule | Block, attestation, PTC vote, payload envelope: slot must have started, margin 2 s. Other types: epoch ≤ clock epoch + `max_epochs_ahead`. | `signer-core/README.md` |
| Nitro transport | NTS-KE through `vsock-proxy`, NTP through a UDP relay on the parent | `platform-aws/deploy/README.md` |
| Nitro counter | States that the parent cannot run the enclave's counter because the hypervisor keeps it. No AWS source cited (same gap as O1). | same |
| SNP without Secure TSC | Named as a platform where the host can slow the counter | `trusted-time/docs/nts.md` |

Takeaways:

- Only tee-signer defends against far-future signing, and it does not use the system clock in any TEE.
- Its sources are independent of the slashing store. Ours is the store itself: no new party, but one source and no quorum.
- Its 2 s slot margin equals our `FUTURE_TOLERANCE_MS`.
- Its 1 s `Date` resolution is used only as a coarse check; ours is the signing clock on S3 / DynamoDB (F1).

| Repo | Commit |
| --- | --- |
| lidofinance/tee-signer | `557558c` (2026-11-12, pre-release) |
| PufferFinance/secure-signer | `e016932` (2024-04-23) |
| attestantio/dirk | `9429ac8` (2026-08-27) |
| Consensys/web3signer | `b881527` (2026-10-30) |
| status-im/nimbus-eth2 | `0abc0dd` (2026-10-23), `beacon_chain/nimbus_signing_node.nim` |
| iqlusioninc/tmkms | `8178cb9` (2026-09-17) |
| strangelove-ventures/horcrux | `fb49be9` (2025-03-07) |

## External time sources

Free, public sources the signer can authenticate itself, for a quorum independent of the slashing store. "Live" = answered an NTS key exchange (TLS 1.3, ALPN `ntske/1`, port 4460, valid certificate) from a test machine on 2026-11-13.

### NTS (RFC 8915): authenticated NTP

| # | Operator | Host | Kind | Terms (operator's page) | Live |
| --- | --- | --- | --- | --- | --- |
| 1 | PTB, Germany | `ptbtime1.ptb.de` … `ptbtime4.ptb.de` | National metrology institute; servers fed by PTB's atomic clocks over fibre, independent of GPS | Free, no registration [T1] | Yes (1, 2) |
| 2 | BEV, Austria | `bevtime1.metrologie.at`, `bevtime2.metrologie.at` | National metrology institute; stratum 1, "directly connected to the atomic clocks" | Open to all users; no liability for outages [T2] | Yes |
| 3 | NIC.br, Brazil | `a.st1.ntp.br`, `gps.ntp.br` | Uses the atomic clocks of the National Observatory, independent of GPS | "Publicly and freely available"; foreign access may be blocked temporarily under load [T3] | Yes |
| 4 | Netnod, Sweden | `nts.netnod.se` + 10 site hosts | Internet exchange operator | "A free service available to anyone, anywhere in the world" [T4] | Yes |
| 5 | Cloudflare | `time.cloudflare.com` | Anycast CDN | Documented service; page states no terms or limits [T5] | Yes |
| 6 | Meta | `nts.meta.com` | Company | "Live and free" [T6] | Yes |

Also answered live, terms not researched: `ohio.time.system76.com`, `ntppool1.time.nl` (TimeNL; tee-signer's catalog records a fair-use poll interval of 1024 s).

Not usable:

| Source | Why |
| --- | --- |
| NIST (`time.nist.gov`) | No NTS ("Not yet"). Authenticated NTP uses a symmetric key requested by postal mail or fax and bound to up to four static IPv4 addresses [T7]. No answer on port 4460. |
| Ubuntu (`ntp.ubuntu.com`) | No answer on port 4460 in the live test |

### Other protocols

| Source | How it is authenticated | Resolution | Notes |
| --- | --- | --- | --- |
| HTTPS `Date` header of any TLS site | Server certificate | 1 s | Works over plain TCP. Read live from `cloudflare.com`, `google.com`, `nist.gov`, `ptb.de`, `sts.us-east-1.amazonaws.com`: all within 1 s of each other. No operator offers it as a time service. tee-signer uses its cloud's own endpoints (KMS, STS) as a coarse check. |
| Roughtime (`roughtime.cloudflare.com:2003`) | Signed timestamp, published public key [T8] | Target "within 10 seconds of real time" [T8] | Too coarse for a 2 s tolerance. Protocol status not researched. |

### Quorum

As tee-signer does (previous section):

- Each sample gives an interval: server time ± (half the round trip + the server's stated error). RFC 8915 bounds a delay attack by half the round-trip delay [S22].
- `n` sources from distinct operators; tolerate `F` wrong ones; need `2F + 1`, and never fewer than 3 in agreement. Result = the range covered by at least `n − F` intervals.
- Between rounds: elapsed counter (platform table above). Fail closed when samples are too old or the bound is too wide.
- No quorum → no time → refuse to sign.

### What it costs us

| Item | NTS | HTTPS `Date` |
| --- | --- | --- |
| Transport | TLS to port 4460, then **UDP** 123 (Netnod: 4123). `TeePlatform.dial` is TCP only; Nitro needs a UDP relay in the forwarder. | TCP 443 through the existing `dial` |
| Client code | NTS-KE + NTPv4 + AES-SIV. No Node implementation identified (O7). | A `HEAD` request |
| Trust anchors | Pinned root per operator in the image | Same |
| Egress | 3+ extra hosts on the forwarder allowlist | Same |
| Precision | ms | 1 s, direction unspecified |

Suggested path: keep store time for the Slashable time bound (free, already there). Add a quorum clock behind the injected `Clock` for TEE platforms. First step HTTPS `Date` quorum (no new transport, enough to cross-check the store's time); NTS quorum as the target once O7 is closed.

| # | Terms source |
| --- | --- |
| T1 | PTB — https://time.ptb.de/index.html ; https://www.ptb.de/cms/en/ptb/fachabteilungen/abt4/fb-44/ag-442/dissemination-of-legal-time/time-dissemination-via-the-internet.html |
| T2 | BEV — https://www.bev.gv.at/Themen/Mess-und-Eichwesen/Messtechnische-Fachbereiche/Zeitdienste/Zeitsynchronisation-Internet.html |
| T3 | NTP.br — https://ntp.br/faq/ |
| T4 | Netnod — https://www.netnod.se/nts/network-time-security |
| T5 | Cloudflare — https://developers.cloudflare.com/time-services/nts/ |
| T6 | Meta — https://engineering.fb.com/2026/10/06/production-engineering/nts-authenticated-time-at-meta/ |
| T7 | NIST — https://www.nist.gov/pml/time-and-frequency-division/time-services/nist-authenticated-ntp-service |
| T8 | Cloudflare Roughtime — https://developers.cloudflare.com/time-services/roughtime/ |

## Findings against the current spec

| # | Finding | Where |
| --- | --- | --- |
| F1 | `Date`-header backends give 1 s resolution, in an unspecified direction, against `FUTURE_TOLERANCE_MS` = 2000. About 1 s of the tolerance is spent on resolution; the rest covers the round trip and early requests. | 03 |
| F2 | `postgres` `now()` is the transaction start. Correct only if the read is the first statement of its transaction; `clock_timestamp()` has no such condition. | 03 |
| F3 | The elapsed counter is trusted on every platform today. Not valid on TDX with `kvmclock`, nor on SNP without Secure TSC. | 02, `clock.ts` |
| F4 | `--tee none` and embedded use pay for store time (extra read, store coupling) with no trust gain. | 02 |
| F5 | 03b lists the Nitro clock as unverified. Now: mechanism verified, parent-independence still undocumented (O1). | 03b |

## Open items

Not relied on until closed.

| # | Item | How to close |
| --- | --- | --- |
| O1 | Nitro: can the parent instance influence the enclave's `kvm-clock`, `/dev/ptp0` or NSM `timestamp`? | AWS statement, or test on hardware: step the parent clock, compare the three inside the enclave |
| O2 | Nitro: is `/dev/ptp0` present in an enclave built from the current AWS kernel, in every region? Cost of one NSM attestation call? | Test on hardware |
| O3 | Do AWS, GCP and Azure enable Secure TSC for SNP guests? | Provider docs or guest test (`dmesg`, `SEV_STATUS`) |
| O4 | GCP Confidential Space / Azure ACI: which clocksource does the provider's guest kernel use, and is it visible in the attestation? | Provider docs or test |
| O5 | Measured drift of a Nitro enclave under our load | Test on hardware |
| O6 | Accuracy of the `Date` header of S3 / DynamoDB (A6). AWS publishes no bound. | AWS statement; otherwise remains an assumption |
| O7 | Is there a maintained NTS client usable from Node, or do we write one (NTS-KE, NTPv4, AES-SIV-CMAC)? UDP support in `TeePlatform` and the forwarder. | Library survey; design in 05 |
| O8 | Usage terms and rate limits of Cloudflare and Meta time services; reachability of every chosen host from our deployment regions | Operator terms; measurement |

## Sources

Retrieved 2026-11-12.

| # | Source |
| --- | --- |
| S1 | AWS, "What is Nitro Enclaves?" — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html |
| S2 | AWS, "Verifying the root of trust" (attestation document) — https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html |
| S3 | Trail of Bits, "A few notes on AWS Nitro Enclaves: Attack surface" — https://blog.trailofbits.com/2024/09/24/notes-on-aws-nitro-enclaves-attack-surface/ |
| S4 | AWS enclave kernel config — https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/main/kernel/microvm-kernel-config-x86_64 |
| S5 | Linux, `Documentation/virt/kvm/x86/msr.rst` (`MSR_KVM_WALL_CLOCK_NEW`, `MSR_KVM_SYSTEM_TIME_NEW`) |
| S6 | Linux, `Documentation/virt/kvm/x86/hypercalls.rst` (`KVM_HC_CLOCK_PAIRING`) |
| S7 | Evervault, "Resolving clock drift in Nitro Enclaves" — https://evervault.com/blog/how-we-built-enclaves-resolving-clock-drift-in-nitro-enclaves |
| S8 | ArkLabs enclave runtime README — https://github.com/ArkLabsHQ/enclave |
| S9 | AWS re:Post, "Is the Nitro Enclave system clock secure?" — https://repost.aws/questions/QULNomPP3QT12AlDfueSV3_A/is-the-nitro-enclave-system-clock-secure |
| S10 | Intel, TDX Linux guest kernel security specification, "TSC and other timers" — https://intel.github.io/ccc-linux-guest-hardening-docs/security-spec.html |
| S11 | Linux source: `arch/x86/coco/tdx/tdx.c`, `arch/x86/kernel/kvmclock.c` (master); `arch/x86/coco/sev/core.c` at v6.13 / v6.14; `arch/x86/kvm/svm/sev.c` at v6.17 / v6.18 |
| S12 | `clock_gettime(2)` — https://man7.org/linux/man-pages/man2/clock_gettime.2.html |
| S13 | Node `src/node_perf.cc` (v24.x); libuv `src/unix/linux.c` `uv__hrtime` (v1.x) |
| S14 | V8 `src/base/platform/time.cc`, `Time::Now` (POSIX) |
| S15 | AMD, "Secure TSC for AMD SEV-SNP guests", Linux Plumbers 2023 — https://lpc.events/event/17/contributions/1525/ |
| S16 | Juffinger, Neela, Gruss, "Not So Secure TSC" — https://gruss.cc/files/securetsc.pdf |
| S17 | Google, Confidential Space overview — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-overview |
| S18 | Microsoft, Confidential containers on ACI — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-confidential-overview |
| S19 | RFC 9110 §5.6.7, §6.6.1 — https://www.rfc-editor.org/rfc/rfc9110 |
| S20 | AWS, DynamoDB low-level API (response format); live `HEAD` / `POST` to `s3.us-east-1` and `dynamodb.us-east-1` endpoints |
| S21 | PostgreSQL, "Date/Time Functions", §9.9.5 — https://www.postgresql.org/docs/current/functions-datetime.html |
| S22 | RFC 8915 §8.6 — https://www.rfc-editor.org/rfc/rfc8915 |
