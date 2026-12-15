# 08 — Clock

Reviewed against PR #3 (`be03c22`), primary specifications, implementation documentation, deterministic fault tests, and live probes. Research began 2026-11-18; probe files record their actual UTC run times.

## Decision and implementation status

Use authenticated NTP (NTS) from **five independently operated sources**, with a fixed allowance of **one faulty operator**, and expose an **interval containing time**. Serve its midpoint only while the interval's radius is at most **1000 ms**. Use conservative interval endpoints for signing. HTTPS `Date`, store time, and platform time are separate cross-checks; agreement between them is useful evidence, but does not create a precision guarantee.

The guarantee is conditional: at most one selected operator lies or violates its advertised error bound; the other sources' intervals contain UTC; cryptographic verification is correct; and the local elapsed counter satisfies the platform's accepted rate and progress assumptions. For Nitro these are accepted through the provider trust decision below; other platforms retain their qualification requirements. This is an error budget, not a measured probability such as “99.99% confidence”. An adversary can always deny time by withholding traffic.

**Built in this PR:** a separate [`@lodestar/clock`](../../packages/clock/README.md) package with asynchronous startup/background synchronization and synchronous reads; interval quorum and exchange-bound calculation; sample ageing, timeout, retry, shutdown and continuity checks; clock status; corrected store sampling; one `Clock` interface for Guarded and Slashable signing, with `SystemClock` for trusted hosts; adversarial tests. `QuorumClock` is transport independent and takes trusted `TimeSource` adapters. It has no dependency on Ethereum, stores or the signer.

**Built 2026-11-23, the time source:** `NtsTimeSource`, an NTS client in the signer's own process, as a `TimeSource`; see [NTS adapter](#nts-adapter). Verified against an in-process NTS server and, on the wire, against one public operator (Netnod). No quorum of public operators was reachable from the test network.

**Built 2026-11-23, in the application:** `QuorumClock` in the application (`node/clock.ts`), on one `NtsTimeSource` per operator through the platform's `dial` and `dialDatagram`; the datagram relay in the forwarder (05); built-in default operators and a bundle field for the operator's own ([Time sources](#time-sources)). The signer starts only with a quorum.

**Still required for production:** counter qualification where the platform policy requires it (Nitro's elapsed-counter trust is accepted below); certificate bootstrap; a run of the default operators from the deployment's network; clock state in metrics and health reporting; application integration measurements. The application's 500 ppm allowance is an operating assumption, not a measured hardware bound. `SystemClock` and `StoreClock` make **no ±1 s claim**.

**Decided 2026-11-22 (D-g):** the TEE clock is to be built: NTS `TimeSource` adapters, a datagram relay in the Nitro forwarder, `QuorumClock` in the application ([TODO](../../TODO.md) 39).

**D-n, decided by building, to confirm:** the instruction of 2026-11-23 was to build the network time adapters. That was read as: an own client in the signer, no second process in the enclave. It departs from the recommendation below (a mature implementation as a helper). What it costs and what limits it: [NTS adapter](#nts-adapter).

The [original research snapshot](https://github.com/ChainSafe/high-availability-validator/blob/be03c22fda935afe474199f0646763c2d957aac1/specs/remote-signer/08-clock.md) preserves the earlier platform and other-signer survey. Claims below distinguish what was independently checked from what remains unresolved.

### Nitro elapsed-time decision

**Decided 2026-12-01:** AWS controls the Nitro hypervisor, which is trusted by this
design. Accept its elapsed-time counter for measuring request duration and
advancing the clock's estimate between periodic external time-source rounds.
Adversarial manipulation of that counter's rate or progress by the Nitro
hypervisor is outside this threat model. A separate provider-proof or adversarial
counter qualification is not a prerequisite for Nitro application integration.

On x86_64, either `tsc` or `kvm-clock` is acceptable; on aarch64, use the
architectural counter. The application consumes elapsed time through its existing
monotonic API and does not need to select one x86 clocksource over the other.
Kernel requirement [I10](./05d-nitro-kernel.md#clock-policy) follows this policy.

`QuorumClock` obtains wall-time observations from authenticated external sources,
combines them using the existing quorum policy, and uses the local counter between
rounds. Keep the existing refresh, sample-expiry, interval-budget and counter-error
checks. The parent and network remain untrusted: delay, packet loss and unavailable
quorum are still handled by those checks. The existing 500 ppm application
allowance remains an operating assumption; this decision does not turn it into a
measured result or an AWS accuracy guarantee.

The hardware observations remain evidence of availability and operation, not a
new clock-accuracy experiment. Follow-up development, if needed, concerns wiring
and exercising the existing clock path on Nitro; this decision requires no kernel
or application code change.

## Review findings and corrections

| Finding | Evidence and consequence | Resolution |
| --- | --- | --- |
| Failed `StoreClock` refresh publishes time before validating `meta` | The wrapper invoked `onStoreTime` before `verifyMeta` completed. After a mismatching/corrupt record rejected the first call, a second call could use the cached timestamp. | Publish only after validation; test repeated failures. |
| Injected clocks can return invalid numbers | Unlike store reads, the injected boundary did not validate time. `NaN`/infinities must never reach comparisons used for signing. | Validate every interval reading; tests cover it. |
| A better injected clock did not protect blocks/attestations | Slashable writes used only store time. A quorum on Guarded flows alone leaves the central early-signing decision dependent on one provider. | The injected clock's lower endpoint is the time bound inside the CAS loop, before each attempted write. |
| HTTP resolution was treated as an accuracy bound | RFC 9110 specifies a seconds-format timestamp and approximate origination time, without a numerical UTC-error SLA. Caching/proxies add other uncertainty. | Do not use generic `Date` headers as ±1 s quorum voters. [HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-6.6.1) |
| “Behind, never ahead” omitted assumptions | A timestamp can be ahead if its source is wrong; an extrapolation can also run ahead because of counter drift. Delays make a raw correct timestamp older but do not bound its age. | Distinguish a one-sided safety argument from a two-sided accuracy guarantee. |
| Fresh reads without trusted elapsed time were presented as a clock solution | Where an adversary controls elapsed time, it can hide response age. A nonce proves request association, not a maximum response age. | Require an elapsed counter accepted by the platform policy; Nitro uses the provider trust decision above. The synchronous compatibility `StoreClock` also rejects `trustElapsed: false`. |
| The quorum policy did not define outages precisely | “3 agree” is incomplete unless the fault budget, eligible observations, and missing-source policy are fixed. | Define `F`, `minSources`, and `m-F` below; never reduce `F` after failures. |
| SecureTSC caveat was too broad | The cited paper demonstrates host-selected frequency **at launch** and says the host cannot change it afterwards (Fig. 3); its attack concerns co-location. | Verify the conversion to elapsed seconds; do not cite this paper as a runtime rate-manipulation demonstration. [Paper](https://gruss.cc/files/securetsc.pdf) |
| PostgreSQL transaction timestamp caveat is real | `now()` is transaction-start time; `clock_timestamp()` is current time. Neither itself proves synchronization to UTC. | Resolved in the PostgreSQL backend: reads use `clock_timestamp()` (03). This avoids transaction-start staleness but does not establish UTC accuracy. [PostgreSQL §9.9.5](https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT) |

## What consumes time

| Decision | Required conservative time | Failure effect |
| --- | --- | --- |
| Boot floor (03), captured once | Interval **upper** endpoint + 2000 ms tolerance | Fence every duty prior signers could already have authorized |
| Block slot / attestation target epoch may have started | Interval **lower** endpoint | Prevent far-future signing and watermark advancement |
| Payload envelope / payload attestation may have started | Lower endpoint | Refuse if the interval does not yet allow the duty |
| Proposer preferences must remain in the future | Interval **upper** endpoint | Refuse when any possible current time has reached the slot |
| Fork range / history retention | Interval midpoint (fork range), non-throwing estimate (retention); not a slashing-safety input | Wrong time can affect accepted forks or retention |

The existing 2000 ms early tolerance is **not increased** by clock uncertainty:

```text
not future: slotStart <= earliest + 2000
future only: slotStart > latest
slashable: slotStart <= earliest + 2000
```

All intervals returned through `Clock.nowIntervalMs()` are validated as finite, ordered Unix milliseconds with width at most 2000 ms. A malformed/unavailable bounded reading produces `TIME_UNAVAILABLE`; failure occurs before signing and before the next slashing-store write. Each CAS retry rechecks time. Already-safe early checks remain safe if execution is delayed afterwards; future-only decisions inherently need timely execution after checking.

### Clock per platform

| Platform | Clock | Interval | Time I/O |
| --- | --- | --- | --- |
| Trusted host: known operator and OS, no TEE (`--tee none`) | `SystemClock` | Zero width at `Date.now()` | None |
| Untrusted host: TEE | `QuorumClock` | Measured, radius <= 1000 ms | Background source rounds only |
| Single-source compatibility | `StoreClock` | Zero width at store sample + elapsed | Background `meta` read only |

`Clock` is one interface; the signer has one code path and no default. The injected clock is its only time authority: store time is not a signing input, except through a `StoreClock`. A zero-width interval is an assertion by the application that the source is trusted, not a measurement and not a ±1 s claim. `SystemClock` requires a trusted operator and operating system with host time synchronization monitored outside it; it has no startup, timers or sources. `StoreClock` refreshes in the background once started, with synchronous reads that refuse expired time. The application owns every clock's lifecycle.

## Time measurement and uncertainty

[NTS (RFC 8915)](https://datatracker.ietf.org/doc/html/rfc8915) authenticates NTP exchanges. Its §8.6 explains why authentication cannot eliminate asymmetric network delay. A successful TLS/ALPN key exchange is **not** an authenticated NTP time measurement: the subsequent UDP reply must also be verified. NTP's timestamps and reference-error fields are described in [RFC 5905](https://www.rfc-editor.org/rfc/rfc5905.html).

The following conservative derivation is our design, not an assumption of symmetric paths. For a response timestamp `T` generated during the authenticated request:

```text
r = local receive counter - local send counter
rho = bound on abs(local counter rate / real rate - 1)
e = bound on the server timestamp's UTC error

real round trip <= r / (1 - rho)
UTC at receipt is in [T - e, T + e + r / (1 - rho)]
```

`timeSampleFromExchange()` implements this and rounds outwards to milliseconds. It includes the entire measured round trip, including server processing and local scheduling delays. It deliberately avoids subtracting remote processing time; that optimization is unnecessary for a 1 s target and would require more error accounting. For NTS, `T` can be the authenticated transmit timestamp. The adapter must derive `e` from validated root delay/dispersion, precision, and any time-scale conversion allowance. Advertising “stratum 1” is insufficient.

A sample at counter `m0` is projected to `m` as:

```text
a = m - m0
[earliest + a / (1 + rho), latest + a / (1 - rho)]
```

The reciprocal terms matter: `a * rho` is a convenient approximation, not the exact worst-case allowance. Production sources must use the **same counter and epoch** as the quorum engine. Cached adapter observations retain their original sample instant; reading a cache does not make it fresh.

Illustrative budget, not measured deployment performance: RTT 400 ms, server error 20 ms, `rho = 500 ppm`, sample age 64 s gives about **253 ms radius**, including outward rounding. At 128 s it is about 285 ms. This leaves substantial margin to the 1000 ms ceiling. Validate source exchanges and apply the platform's counter policy; Nitro accepts the counter assumption above without a separate rate-proof gate. The engine refuses samples or results whose budget is exhausted.

## Quorum policy and correctness argument

Configure five operators where possible. Default policy is `F = 1`, `minSources = 4`. Multiple machines/IPs of one operator count as one source, including S3 and DynamoDB under AWS. Independent names do not prove independent clocks, CAs, infrastructure, GNSS receivers or administration; audit those dependencies in the deployment manifest.

For each round:

1. Query configured adapters concurrently with deadlines. Keep only authenticated, well-formed, sufficiently fresh, sufficiently narrow samples. Authentication is an adapter responsibility, never an assertion accepted from an untrusted network JSON response.
2. Project every eligible sample to the same local counter instant. Require at least four distinct operator observations. Do not lower the minimum after network failures.
3. Let `m` be the number of eligible observations. Keep **all points covered by at least `m-F` intervals**. Thus five observations require four-way coverage; four observations require three-way coverage. `F` remains one in both cases.
4. Take the hull of the complete feasible set, including disconnected components. Reject an empty set or a hull wider than 2000 ms. Return the midpoint for display and the two endpoints for safety decisions.

Proof: at most `F` of the `m` observations are wrong. Every honest observation contains true time at the common instant, so true time occurs in at least `m-F` intervals and belongs to the feasible set and its hull. The midpoint is at most half the hull width from any point inside it. A short interval chosen from just one convenient cluster would not have this property.

For example, `[0,10], [0,10], [0,2], [8,10]` with one allowed fault has feasible pieces `[0,2]` and `[8,10]`. Returning only one piece is unjustified. Our result is `[0,10]`. Quorum endpoints can touch; the intervals are closed.

This is fault-tolerant estimation, not a distributed consensus protocol with leader election or replicated state. With five configured sources it supports one silent source **and** one incorrect responding source, provided the remaining honest intervals meet the error budget. With only three usable responses it refuses even if those responses agree. Two compromised operators are outside this policy; a larger fixed fault budget requires more operators.

## Clock lifecycle

`QuorumClock` has no implicit platform counter and no fallback to `Date.now()` or store time. The application must provide `monotonicNowMs` and `maxDriftPpm` under the platform's counter policy. Nitro accepts its existing elapsed counter and operating allowance under the decision above.

| Setting | Default | Meaning |
| --- | --- | --- |
| Maximum midpoint error | 1000 ms | Configurable only downwards |
| Maximum original sample age | 128 s of local elapsed time | Includes time cached by adapters; uncertainty still grows |
| Refresh interval | 64 s | Background delay after a successful round completes, plus 0–10% jitter |
| Adapter deadline | 2 s | Query from an established association or a local helper; use separate bounded startup NTS-KE handling |
| Failed-round retry backoff | 1 s | Background delay plus 0–10% jitter; adapters also enforce operator polling limits |
| Counter drift | No default | 500 ppm is an example design allowance, not a hardware fact |

The application calls `await clock.start()` before `Signer.init({clock, ...})`. This establishes an application UTC estimate anchored to the accepted elapsed counter; it does not set the OS clock. Concurrent startup calls share one round. Failed startup rejects and stops polling; retry `start()` explicitly. After successful startup, polling runs independently of signing traffic. Successful rounds schedule the next refresh; failed rounds immediately invalidate the serving snapshot and schedule a retry. Only a successful consistent background round restores service.

`nowMs()`, `nowIntervalMs()`, `estimateNowMs()` and `status()` are synchronous and never query a source or schedule a refresh. Every read projects the interval, checks original sample age and enforces the error budget. Expiration immediately refuses time even if CPU starvation delayed the polling timer; `estimateNowMs()` returns null. The signer maps unavailable bounded time to `TIME_UNAVAILABLE` and reports not ready. Startup calibration alone cannot provide indefinite confidence: counter uncertainty grows and background synchronization must renew it.

Counter rollback, invalid/throwing reads and disjoint successive quorum intervals latch refusal until explicit reconstruction after diagnosis. Continuity evidence survives failed rounds. No persisted wall-time sample is reused after restart. `status()` reports lifecycle state, current interval, oldest usable observation age, eligible operators and the last synchronization/fatal error, without I/O. These fields support application health reporting; they are not a statistical confidence score.

Rounds never overlap. Deadlines abort source queries; a transport which ignores cancellation is quarantined until its original promise settles, so retries cannot accumulate more calls to that source. Late results cannot update the quorum. Response handling also checks the elapsed deadline, because an event-loop pause can delay timeout callbacks. `close()` immediately invalidates time, clears polling, aborts queries and prevents late publication. Shutdown is terminal and does not wait for an uncooperative underlying transport; the application must close adapter resources. Stop all clock consumers before closing a shared injected clock. Closing a signer only closes its own default compatibility clock.

## Linux and TEE requirements

`CLOCK_MONOTONIC` avoids wall-clock steps but may be frequency-adjusted and excludes suspended time; `CLOCK_MONOTONIC_RAW` avoids frequency adjustments but also excludes suspend. `CLOCK_BOOTTIME` includes suspend, with other kernel-clock properties still relevant. A clock API name alone is not a trust argument. [Linux clock_gettime](https://man7.org/linux/man-pages/man2/clock_gettime.2.html)

| Platform | Evidence / accepted trust basis | Application requirements |
| --- | --- | --- |
| Trusted Linux (`none`, embedded) | Operator controls the kernel and time discipline | Monitor synchronization, include slew in rate budget; disable suspend or invalidate samples on resume |
| Intel TDX | Intel recommends authenticated remote time and disabling host-fed `kvmclock`; it describes the TSC as monotonic but not necessarily real time | Measured command line/current clocksource, trusted conversion and rate bound, pause/migration tests. `tsc` alone does not establish a particular ppm bound. [Intel specification](https://intel.github.io/ccc-linux-guest-hardening-docs/security-spec.html#tsc-and-other-timers) |
| SEV-SNP with SecureTSC | SecureTSC frequency is selected at launch and then fixed in the cited measurements | Check activation, firmware/kernel versions, authenticated frequency parameters and their use by the guest. Do not interpret raw ticks as seconds without calibration. [SecureTSC paper §2.3/Fig. 3](https://gruss.cc/files/securetsc.pdf) |
| SEV-SNP without a trustworthy counter | Original research identifies host control of elapsed time | Unsupported for a two-sided ±1 s claim; live requests alone cannot solve unbounded hidden delay |
| Nitro | Trusted AWS hypervisor and elapsed counter, accepted 2026-12-01; x86 `tsc` or `kvm-clock`, ARM architectural counter | Use the counter between authenticated external quorum rounds; retain the existing operating allowance and failure checks. No separate adversarial counter/rate qualification gate. Kernel wall time, PTP and attestation timestamps are not quorum time sources |
| GCP Confidential Space / Azure ACI | Service-level attestation is not a clock-rate guarantee | Verify actual guest hardware, kernel and clocksource per deployment; do not inherit a blanket trust conclusion from the provider name |

The earlier kernel-version claims and third-party Nitro drift reports remain historical research leads. The original clock review had no TDX/SNP/Nitro hardware. Subsequent [Nitro probe qualification](https://github.com/ChainSafe/high-availability-validator/pull/18) records clock availability and operation; the 2026-12-01 decision accepts the elapsed counter through the Nitro trust model. A Linux Docker test validates code and network behavior, not hardware properties.

## Time sources

A time source is one operator's NTS service: a key exchange server (TCP 4460) that names an NTP server (UDP). Several servers of one organisation are **one** source: they fail and lie together.

### In the application

| | |
| --- | --- |
| Where configured | Bundle field `clock.sources` (04); `bundle create --clock.sources <file>` (06). Not a start flag: whoever chooses the sources chooses the time, and the launch configuration is not trusted. |
| No `clock` in the bundle | Trusted host: the host clock. TEE: the defaults below, which are part of the measured image. |
| `clock` in the bundle | The quorum clock on these sources, on any platform |
| Count | 4 to 16. One wrong operator is tolerated; four must answer. With six: two silent, or one silent and one wrong. |
| Start | Key exchange with every source, then up to 5 rounds 2 s apart. No quorum: the signer exits and names the reason per operator. |
| Running | A round about every 64 s. A source that does not answer counts with its last sample until that is 128 s old. A round without a quorum: the signer refuses to sign at once, retries every second, and logs both changes. |
| Poll rate | One request per operator per round. Not configurable per source yet. |

```json
[
  {"operator": "ptb", "host": "ptbtime1.ptb.de"},
  {"operator": "netnod", "host": "nts.netnod.se", "ntpServers": ["*:4123"]},
  {"operator": "own", "host": "nts.example.org", "port": 4460, "ntpServers": ["ntp.example.org:123"], "ca": "<PEM>"}
]
```

`ntpServers`: what the key exchange may hand the signer to, `host:port` or `*:port`. Default: `host` on port 123. `ca`: for an operator's own servers; default, the public root certificates.

### Defaults

Chosen on three conditions: the operator's own page says the service is open to the public; nothing says it smears leap seconds; the key exchange worked from the test network. To confirm (D-p).

| Operator | Kind | Key exchange host | NTP | What its page says |
| --- | --- | --- | --- | --- |
| PTB, Germany | National metrology institute | `ptbtime1.ptb.de` | 123 | Free, no registration [T1] |
| Netnod, Sweden | Internet exchange operator; national time service | `nts.netnod.se` | 4123, address differs per key exchange | "A free service available to anyone, anywhere in the world" [T2] |
| Cloudflare | Company, anycast | `time.cloudflare.com` | 123 | Under its general terms: as is, may end at any time, no rate given [T3]. "Does not implement leap smearing" [T4] |
| BEV, Austria | National metrology institute | `bevtime1.metrologie.at` | 123 | NTS on all its NTP servers; no liability for outages [T5] |
| System76 | Company | `virginia.time.system76.com` | 123 | "Free to use anywhere in the world" [T6] |
| NIC.br, Brazil | Registry | `a.st1.ntp.br` | 123 | Public and free; access from outside Brazil may be blocked temporarily when capacity is short [T7] |

- Verified end to end (authenticated NTP replies): **Netnod only**. The test network drops UDP 123, so for the other five only the key exchange is verified ([Verification](#verification-and-reproducibility)). A run from the deployment's network is required before these defaults are relied on.
- None of these pages gives a rate limit, a service level, or a statement on use by a commercial service. Asking the operators is open (D-p).
- Cloudflare's terms forbid "automated bots" on its online services [T3]; whether that is meant for a time client is for a person to read.
- Leap seconds: only Cloudflare states its policy. The others say nothing; the national institutes serve their realisation of UTC.

### Other operators

Each completed a key exchange from the test network on 2026-11-23, on TCP 4460 with NTP on UDP 123 (`research/nts-sources-probe-macos.json`). None could be verified beyond that there.

| Operator | Kind | Key exchange hosts | Note |
| --- | --- | --- | --- |
| PTB | (default) | `ptbtime2.ptb.de`, `ptbtime3.ptb.de`, `ptbtime4.ptb.de` | Alternates of the default |
| BEV | (default) | `bevtime2.metrologie.at`, `time.metrologie.at` | Alternates |
| Netnod | (default) | `sth1`, `sth2`, `gbg1`, `mmo1`, `lul1`, `svl1` `.nts.netnod.se`; `nts.ntp.se` | Per site; NTP on 4123, answered from the test network |
| System76 | (default) | `ohio`, `oregon`, `paris`, `brazil` `.time.system76.com` | Per region |
| NIC.br | (default) | `c.st1.ntp.br`, `d.st1.ntp.br`, `gps.ntp.br` | `b.st1.ntp.br` did not answer |
| TimeNL (SIDN Labs), Netherlands | Registry | `ntppool1.time.nl`, `ntppool2.time.nl`, `any.time.nl` | No leap smearing. Fair-use policy: its example of a rate within limits is one request per 1024 s, sixteen times slower than ours. Hard-coding its names into products "marketed on a large scale" is against its terms: contact first [T8]. Not a default for both reasons. |
| DFM, Denmark | National metrology institute | `time.dfm.dk` | Offers UTC(DFM) over NTS; conditions of use not stated [T9] |
| Paris Observatory, France | National time laboratory | `ntp.obspm.fr` | Not read directly by us; reported: open to the community, regular users asked to send a message |
| Meta | Company, anycast | `nts.meta.com`, NTP at `time.meta.com:123` | "Live and free". Leap policy not stated for this service; its earlier public NTP service smeared [T10]. Not a default until Meta states it. A second key exchange 2.5 s after the first timed out. |
| Canonical | Company | `1.ntp.ubuntu.com` … `4.ntp.ubuntu.com` | For Ubuntu systems; no policy for other use found |
| University of Cambridge; RWTH Aachen; FAU; Vienna; Strasbourg; Zagreb (FER) | Universities | `ntp0.cam.ac.uk`, `ntp1.rwth-aachen.de`, `ntp3.fau.de`, `ts11.univie.ac.at`, `ntp1.unistra.fr`, `nts1.ntp.hr` | Run for their own networks, or no public statement found. Ask before use. |
| ROA, Spain; MBIX, Canada; Hetzner; Wiktel | Naval observatory; exchange; companies | `nts1.roa.es`, `time1.mbix.ca`, `ntp1.hetzner.de`, `ntp1.wiktel.com` | No statement of public NTS found |

Not usable:

| Operator | Why |
| --- | --- |
| Google Public NTP | No NTS; smears leap seconds [T11] |
| Amazon Time Sync (`169.254.169.123`, `time.aws.com`) | No NTS found; smears leap seconds (firewall-settings F3). The parent instance's own clock uses it. |
| NIST, NPL, METAS | Their pages do not mention NTS; no answer on TCP 4460 |
| Servers run by individuals | Not an operator a validator should depend on; one of them asks for no commercial use without contact |

### Choosing

- Independent organisations, not independent names: two sources that share a provider, a reference clock or an administrator are one fault.
- Do not mix operators that smear leap seconds with operators that do not (RFC 8633; Cloudflare and Google say the same).
- Prefer operators in or near the deployment's region for the round trip, and at least two outside it.
- Allow outbound TCP 4460 and the operators' NTP ports ([firewall-settings](./firewall-settings.md)).
- More than five sources buys availability, not a larger fault allowance: still one wrong operator.

| # | Source. Read directly 2026-11-23 unless noted. |
| --- | --- |
| T1 | https://time.ptb.de/index.html — "kostenlos und ohne vorherige Anmeldung" |
| T2 | https://www.netnod.se/nts/network-time-security |
| T3 | https://www.cloudflare.com/website-terms/ (effective 2025-08-01) via https://developers.cloudflare.com/time-services/tos/. Read through a summarising fetch: re-read before relying on a clause. |
| T4 | https://developers.cloudflare.com/time-services/ntp/ |
| T5 | https://www.bev.gv.at/en/Topics/Metrology-Service/Metrological-Subject-Fields/Time-Services/Internet-Time-Synchronization.html; the liability sentence from the German page, through a summarising fetch |
| T6 | https://system76.com/time |
| T7 | https://ntp.br/faq/ |
| T8 | https://time.nl/index_en.html |
| T9 | https://dfm.dk/en/ntp/ |
| T10 | https://engineering.fb.com/2026/10/06/production-engineering/nts-authenticated-time-at-meta/, https://engineering.fb.com/2020/03/18/production-engineering/ntp-service/. Through a summarising fetch. |
| T11 | https://developers.google.com/time/faq. Through a summarising fetch. |

Rows without a source number rest on the key exchange alone and on third-party lists used as leads (github.com/jauderho/nts-servers).

## Sources and independent checks

Operators: [Time sources](#time-sources). Failures from one test location do not prove global outages. Terms and reachability change; monitor both. A fleet should not burst every public service at once on startup.

Use additional methods for different purposes:

| Method | Appropriate use | Limitation |
| --- | --- | --- |
| NTS operator quorum | Primary bounded time | Authentication cannot prevent delay; bounds and quorum are mandatory |
| HTTPS `Date` from unrelated origins | Coarse discrepancy alarm, e.g. tens of seconds; log RTT, cache headers and origin | No numerical accuracy contract; never narrow the NTS interval or silently replace it |
| Store time | Retain the existing conservative signing gate and compare for operational diagnosis | Same provider is one failure domain, not several votes |
| Nitro NSM timestamp / PTP / trusted OS clock | Platform cross-check, or qualified bootstrap input | Trust, accuracy, time scale and read delay must be established separately |
| Roughtime | Candidate for authenticated coarse startup time using pinned signing keys | Cloudflare's “within 10 s” motivation is not a universal protocol resolution limit; inspect each reply radius and protocol version |

Cloudflare still documents [Roughtime on port 2003](https://developers.cloudflare.com/time-services/roughtime/usage/); its [deprecation notice](https://developers.cloudflare.com/time-services/roughtime/deprecation/) concerns **port 2002**. Do not conclude that the whole service is deprecated, or that every Roughtime implementation is inherently too coarse.

## NTS implementation and bootstrap recommendation

Prefer a mature NTS implementation running **inside the same trusted Linux/TEE boundary**. [chrony](https://chrony-project.org/doc/4.8/chrony.conf.html) and [ntpd-rs](https://docs.ntpd-rs.pendulum-project.org/) implement NTS. [Meta's Go implementation](https://github.com/facebook/time/tree/62fc415c683e157653af71e4ac34216eedaf5879/ntp) provides another integration/probing candidate. This survey did not establish a maintained, audited Node NTS client; that is not proof none exists. Avoid adding a new JavaScript cryptographic implementation just to fit the application language.

For a host-trusted Linux deployment, chrony with independent NTS servers and `minsources` is a practical OS discipline layer. Its [tracking documentation](https://chrony-project.org/doc/4.8/chronyc.html#tracking) gives an error estimate involving system offset, root dispersion and half root delay, conditional on the reference clock. Monitor those values and freshness; `Date.now()` alone does not expose synchronization health. `minsources` does not automatically reproduce this PR's fixed-fault-budget interval policy.

For the TEE deployment, use a helper that exports **per-operator authenticated observations**, including original measurement instants and error components, to `TimeSource` adapters over enclave-local IPC. Do not count multiple outputs of a single fused chrony clock as independent sources. A host-side helper's unsigned JSON is not trustworthy. The existing TCP dialer can carry NTS-KE; Nitro also needs an untrusted UDP relay to the negotiated NTP server/port. Authenticate replies inside the enclave. The relay may delay or drop packets, so include its entire delay in the interval.

The adapter must reject authentication/nonce mismatches, duplicates/replays, unsynchronized replies, bad strata, invalid era conversion, nonfinite/error fields and rate-limited replies. Respect NTS-KE's negotiated target and port within policy. A build-time era pivot is a sanity bound, not current time. Establish associations before entering the normal two-second sample deadline; observed cold TLS exchanges can exceed it.

### NTS adapter

`NtsTimeSource` in `@lodestar/clock` (`packages/clock/src/nts/`). One instance per operator. All I/O through an injected `NtsTransport` (`dial` for NTS-KE, `dialDatagram` for NTP), so a TEE platform supplies its forwarder and the adapter trusts neither.

| Concern of this section | In the adapter |
| --- | --- |
| No new JavaScript cryptography | No cipher is implemented. AEAD_AES_SIV_CMAC_256 is OpenSSL's `aes-128-siv` through `node:crypto` (Node 24.22.1 / OpenSSL 3.5.9, and the `node:24` Linux image / 3.5.8). The constructor runs RFC 5297 A.2 and refuses a runtime that fails it. New code is protocol framing: NTS-KE records, NTP header, four extension fields |
| Key exchange outside the sample deadline | `establish()` before `clock.start()`; later runs start in the background and `sample()` fails at once meanwhile |
| Authentication, nonce, replay | Unique identifier (32 random bytes), random transmit timestamp echoed as origin, AEAD under the S2C key: checked in that order before any header field is read. Datagrams that fail are ignored, so a forger cannot end an exchange early |
| Unsynchronized, bad stratum, error fields | Refused: leap indicator 3, stratum 0 or above 15, zero timestamp, `root delay / 2 + root dispersion + precision` above `maxServerErrorMs` (default 250 ms) |
| Rate-limited replies | `RATE` doubles the poll interval; `DENY`/`RSTR` stop the source; `NTSN` leads to a new key exchange after one more poll |
| Negotiated target within policy | Refused unless in `allowedNtpServers` |
| Era conversion | Timestamp placed in the 2^32 s from a build-time pivot (2026-01-01); never used as time |
| Polling policy | `minPollIntervalMs` per source (default 16 s, RFC 5905 MINPOLL). NTS-KE retries follow RFC 8915 4.2 |
| Cached observations | Returned with the original instant: inside the poll interval, and when a request goes unanswered. `QuorumClock` ages and expires them |
| Cancellation | Abort and `close()` close the exchange's socket and timer |
| Relay delay | The interval spans the whole measured round trip, relay included |
| Time scale | `additionalServerErrorMs` per source widens the bound for an operator that does not serve UTC. Default 0 |
| Certificates | Always verified. Additionally every server timestamp must lie inside the validity period of the certificate that authenticated the key exchange (RFC 8915 8.5) |

Deviations and limits:

| Item | State |
| --- | --- |
| Helper process recommended above | Not used (D-n). The adapter is new, unaudited protocol code on audited primitives |
| "Same IP address as the NTS-KE server" (RFC 8915 4.1.7) | Kept by `NodeNtsTransport`. Behind a forwarder the name is resolved again for UDP: a different server of the same operator may answer with an NTS NAK, which costs a key exchange |
| Unauthenticated kiss codes | RFC 8915 5.7 requires compliance when the unique identifier matches. Honoured only if no authentic reply to the same request arrives; anyone on the path can produce one. A forged `DENY` then stops a source until restart |
| Leap seconds | Announcement reported in `status()`, not acted on |
| Certificate bootstrap | Open, as below. The validity-period check bounds what an expired stolen key can assert; it is not a time source |
| Persisted cookies (RFC 8915 5.7 SHOULD) | Not implemented: every start runs NTS-KE |
| Operators' servers | Netnod named a different NTP address at each of several key exchanges (port 4123), so its policy entry is `*:4123`, and a firewall rule must cover all of them |

Certificate bootstrap is a separate dependency. RFC 8915 §8.5 discusses the circular dependency between accurate time and certificate validity. Pinning a CA does not remove expiration checks, and globally disabling certificate validation is unacceptable. Provision a bounded coarse time from an appropriately trusted platform source or an independently authenticated pinned-key service; check certificate validity across that interval, then require the NTS quorum before signing. Define key rotation and expired-image recovery. The production bootstrap mechanism remains open.

Use one documented time scale. [RFC 8633](https://www.rfc-editor.org/rfc/rfc8633.html) warns against mixing smear policies. [AWS](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/set-time.html) distinguishes smeared NTP from its PTP clock; [Google](https://developers.google.com/time/smear) documents its smear. Either select compatible unsmeared sources with an explicit UTC-to-Unix leap policy, or explicitly convert and include conversion uncertainty. Detect leap-window ambiguity and stop if the bound cannot be maintained. Agreement among sources sharing one smear mistake is not independent validation.

## Verification and reproducibility

Three different methods support the proposal:

1. **Primary-source audit:** protocol specifications, Linux/TEE documentation, the SecureTSC paper, operator policies, PostgreSQL semantics and implementation sources. The [Lido design at the originally cited commit](https://github.com/lidofinance/tee-signer/blob/557558c4ace8dd1c4cc713998e511bc32670e1e4/trusted-time/docs/nts.md) was checked and does describe authenticated interval selection and coarse checks. It is useful comparison material, not a proof of our platform assumptions. The remaining signer survey was not independently re-audited.
2. **Independent mathematical/fault checks:** the unit suite exhaustively checks **419,664** combinations of three honest intervals and one arbitrary interval against a separately chosen true instant. Another **162** cases vary path asymmetry, processing time, server error and counter rate. Tests exercise suppressed responses, disagreement, disconnected regions, stale caches, timeout/cancellation, counter rollback, discontinuities, failure backoff, poisoned metadata and pre-write signing behavior.
3. **Live transport probes:** `research/clock-probe.mjs` performs one HTTPS request and one NTS-KE request per endpoint, with certificate validation, deadlines, no redirects and no credentials. It reports cached-response indicators and RTT. It does not verify an NTS UDP timestamp or establish absolute accuracy. Separately, `research/nts-probe.go` uses the pinned Meta implementation to verify NTS UDP authentication, unique identifiers and origin timestamps. The unmodified upstream `ntsketest` provides an additional client check. Both successes and failures are retained below.

The first exploratory macOS run (`2026-11-19T01:14:44Z`) found valid NTS-KE negotiations with Cloudflare, Netnod, BEV and Meta; PTB and NIC.br disconnected before TLS completed. HTTP request RTTs ranged from 241 to 3538 ms, and header offsets relative to the local midpoint ranged from approximately -1137 to +1282 ms. This machine was not a calibrated UTC reference. These results illustrate the latency and resolution costs of a cross-site `Date` comparison; they do not establish absolute UTC accuracy or that any provider clock was wrong. Raw exploratory data is retained in `research/clock-probe-macos.json`.

The Linux/arm64 IPv4 probe (`research/clock-probe-linux.json`, Node 24.22.0) completed NTS-KE with Cloudflare, PTB, Netnod, NIC.br and Meta; BEV disconnected before TLS completed. Netnod negotiated UDP port 4123. KE durations were 1965–3233 ms. HTTPS RTTs were 2476–3089 ms. An initial automatic-address-family run timed out; explicitly selecting IPv4 resolved that in this environment. IPv6 reachability is not qualified by these results.

The authenticated Linux UDP probe (`research/nts-probe-linux.json`, Go 1.26.0) succeeded with **Netnod on port 4123**, with a 190 ms RTT and **95.5 ms conditional interval radius**. This radius assumes the advertised reference error and a 500 ppm local-counter bound; it is not a calibrated measurement of UTC accuracy. The unmodified Meta CLI independently completed a Netnod exchange and exited successfully (`research/ntsketest-netnod-linux.txt`); the two probes share Meta's cryptographic library, so this is a separate client path, not independent cryptographic implementation verification. Cloudflare, PTB, NIC.br and Meta passed key exchange but timed out on UDP port 123; BEV failed key exchange. The unmodified Meta CLI also passed Cloudflare key exchange and timed out on its UDP reply (`research/ntsketest-linux.txt`). This pattern is consistent with a path restriction on UDP/123, but does not identify its cause. One usable operator is insufficient: **this environment must refuse quorum time**. TLS reachability alone would have hidden that deployment failure.

The earlier signer implementation passed **451 unit tests across 25 files**, type checking, Biome lint, the TypeScript build and built-package imports in **Linux/arm64 with Node 24.22.1**. Historical output is retained in `research/clock-linux-validation.txt`. The checks include direct use of the public slashing-protection API, where an invalid lower-bound callback must also fail before writing.

The separate clock package and synchronous signer integration passed **463 unit tests across 26 files** and all four workspace packages passed type checks, lint, builds and built-package imports in the same Linux runtime. New tests cover shared startup, background recovery, immediate expiration without I/O, delayed timeout callbacks, cancellation-ignoring source quarantine, terminal shutdown, overflowing observations, signer readiness and shared-clock ownership. The first full run found only two Markdown formatting errors after tests and types passed; after formatting, lint/build/import checks passed. Both runs are retained in `research/clock-package-linux-validation.txt`, with exact code and local image revisions in `research/clock-package-validation-environment.json`. Existing upstream configuration warnings remain visible.

**NTS adapter (2026-11-23).** 166 tests. Since 2026-12-10 the 77 that run in memory are in `packages/clock/test/unit/nts/`, and the 89 that use the TLS server on loopback or real sockets are in `packages/clock/test/e2e-mainnet/nts/`: RFC 5297 A.1/A.2 and 2,000 random comparisons of OpenSSL's AES-SIV with an independent S2V/CMAC; record and packet parsing on hostile input; a complete in-process NTS server (real TLS 1.3 from a throwaway CA, datagrams in memory) for forged, replayed, modified, delayed and dropped replies, kiss codes, cookie exhaustion, cancellation; five such operators through `QuorumClock` with one liar and one silent. This shows the adapter against its own reading of the RFCs, not against other implementations.

Live probe, `packages/clock/test/scripts/ntsLiveProbe.mjs`, one network path, three runs on macOS/arm64 (Node 24.22.1) and one in the `node:24` Linux/arm64 image (`research/nts-adapter-probe-macos.json`, `research/nts-adapter-probe-linux.json`):

| Operator | NTS-KE | NTP server named | Authenticated NTP replies | Round trip | Radius |
| --- | --- | --- | --- | --- | --- |
| PTB | 3 of 4 | `ptbtime1.ptb.de:123` | 0 of 6 | — | — |
| BEV | 4 of 4 | `bevtime1.metrologie.at:123` | 0 of 6 | — | — |
| Netnod | 4 of 4 | four addresses, port 4123 | 5 of 8 | 228–286 ms | 115–144 ms |
| Cloudflare | 3 of 4 | `time.cloudflare.com:123` | 0 of 6 | — | — |
| NIC.br | 3 of 4 | `a.st1.ntp.br:123` | 0 of 6 | — | — |
| Meta | 4 of 4 | `time.meta.com:123` | 0 of 8 | — | — |

- Port 123: a plain NTP request from the same host to Cloudflare, Meta, BEV and `time.apple.com` got no reply either, while Netnod's port 4123 answered. The path drops UDP/123, as in the probe above. Nothing here says the adapter works with those operators' NTP servers.
- Netnod's three unanswered requests are not explained; plain NTP to the same address answered minutes later, and three Netnod-only runs answered 6 of 6. After a loss the next request carried a placeholder and the cookie count returned to eight.
- Four key exchanges in one run ended before End of Message; the same servers answered in the next run. Not explained; the network was dropping connections that day.
- `QuorumClock` refused time in every run: one usable operator. That is the required outcome.
- The radius assumes a 500 ppm counter and each server's stated error. The host is not a reference.

Linux is the target runtime. Build the isolated research image from this worktree (no Go/client installation on the host):

```sh
docker build -f specs/remote-signer/research/clock.Dockerfile -t ha-validator-clock-research .
docker run --rm ha-validator-clock-research
docker run --rm ha-validator-clock-research pnpm check-types
docker run --rm ha-validator-clock-research pnpm lint
docker run --rm ha-validator-clock-research pnpm build
docker run --rm ha-validator-clock-research pnpm check-build
docker run --rm ha-validator-clock-research node specs/remote-signer/research/clock-probe.mjs
docker run --rm ha-validator-clock-research ntsketest --addr time.cloudflare.com:4460 --requests 1 --timeout 5s
docker run --rm ha-validator-clock-research ntsketest --addr nts.netnod.se:4460 --requests 1 --timeout 5s
docker run --rm ha-validator-clock-research ntsprobe
```

The image pins Node 24.22.1, Go 1.26.0, pnpm 11.0.0 and the Meta client source revision, and installs the repository lockfile. It verifies the Go archive against the official release-manifest SHA-256. The cached `node:24` base can be selected with `--build-arg NODE_IMAGE=node:24`; the image still installs the exact required Node binary inside the container. The `tests` build target omits the Go diagnostics. The commands above use no host mounts or elevated capabilities and cannot set the host clock. It is a diagnostic/test image, not a proposed signer runtime image. Local image IDs, source revision and the validation setup are recorded in `research/validation-environment.json`.

The package refactor added no external dependencies. Its Linux validation reused the recorded container dependency image, checked the workspace lockfile offline, linked the new local package and rebuilt all packages. Reproduce that incremental validation where the local base image is available:

```sh
docker build -f specs/remote-signer/research/clock-package-validation.Dockerfile -t ha-validator-clock-package-verified .
docker run --rm ha-validator-clock-package-verified
```

The incremental recipe disables pnpm's automatic dependency reinstall before scripts and uses no host dependencies. The clean recipe above now includes the clock manifest and builds workspace exports before testing. A fresh full dependency download was not rerun; the earlier registry-download limitation remains recorded. The live transport probes and hardware qualification limits are unchanged by this refactor.

Production acceptance still requires repeated authenticated measurements in every intended region, explicit provider poll policies, restart/partition/rate-limit tests, asymmetric delay injection, host clock steps and CPU starvation checks. Counter qualification and suspend/migration tests follow each platform's policy; Nitro's elapsed-counter trust is accepted above and is not an open production gate. An independent calibrated reference is needed to advertise measured UTC accuracy or a statistical SLA, not to adopt the Nitro counter policy. Report healthy/degraded/unavailable state, interval radius, oldest observation age, participating operators, rejected-source reasons, and disagreement with coarse/store/platform time. Start with an operational warning at 500 ms radius and refuse at 1000 ms.
