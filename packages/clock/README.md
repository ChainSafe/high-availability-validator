# @lodestar/clock

Application time behind one synchronous `Clock` interface, with two implementations: `QuorumClock` for an untrusted host (asynchronous startup and background synchronization against independent sources) and `SystemClock` for a trusted host (host wall clock, no I/O). This package does not change the OS clock and has no runtime dependencies on Ethereum, stores or the signer.

## Untrusted host

The application supplies authenticated source adapters and a qualified elapsed counter:

```ts
import {QuorumClock} from "@lodestar/clock";

const clock = new QuorumClock({
  sources: authenticatedTimeSources,
  monotonicNowMs: platform.monotonicNowMs,
  maxDriftPpm: platform.verifiedMaxDriftPpm,
});

try {
  await clock.start(); // Establish a quorum before accepting requests.
  const interval = clock.nowIntervalMs(); // Synchronous; never queries a source.
  const estimatedUtcMs = clock.nowMs(); // Midpoint, within 1 second under the stated assumptions.
  // Pass clock to consumers; it refreshes itself in the background.
} finally {
  await clock.close(); // Stop consumers first, then close the clock and its source transports.
}
```

`ClockUnavailableError` means a required time reading must not be used. Neither `nowMs()`, `nowIntervalMs()`, `estimateNowMs()` nor `status()` performs I/O or schedules a refresh. Expired or unavailable reads throw immediately; `estimateNowMs()` returns null instead. The application can observe `status()` for readiness, error, interval, original sample age and eligible operators.

Concurrent startup calls share one round. A failed startup rejects and stops polling; call `start()` again explicitly to retry. After successful startup, refresh failures invalidate the serving snapshot and trigger background retries. Reads resume only after a successful consistent round. Shutdown invalidates time immediately, aborts pending queries and ignores late replies. `close()` is terminal; create a new instance after restart or a fatal fault. The application owns the clock and adapter transports and must close them, including after failed startup.

## Trust contract

- Configure five independent administrative operators where possible. Defaults require four usable observations and tolerate one faulty operator. Four responses require three-way interval coverage; five require four-way coverage. Missing sources never reduce the fixed fault budget.
- The result is the hull of **all** feasible regions, not a selected cluster or median point. The midpoint error is at most 1000 ms only when honest source intervals contain UTC and the counter meets its declared rate/continuity bounds.
- A `TimeSource` is trusted adapter code. It must verify authentication and request freshness, include reference error, path asymmetry and time-scale conversion, retain the original measurement instant, and honor provider polling limits. A network JSON assertion is not verification. Several hosts belonging to one operator are one source.
- `timeSampleFromExchange()` conservatively includes the full measured RTT and the counter's rate bound. It does not assume symmetric paths. NTS key exchange alone and generic HTTPS Date headers cannot establish these samples.
- `monotonicNowMs` and `maxDriftPpm` are required. There is no implicit trusted platform counter or hardware drift assumption. A counter which an adversary can stop or slow without detection cannot support the guarantee, even after startup synchronization. Suspend/migration must preserve qualified elapsed time or invalidate/reconstruct the clock before use.
- Original sample age and uncertainty are checked on **every read**, so delayed background timers cannot extend validity. Counter rollback, invalid/throwing counter reads and disjoint successive quorums latch refusal. Continuity evidence survives failed refreshes. No stored sample survives reconstruction.

The package includes no production NTS network adapter or certificate-bootstrap mechanism. Use a mature authenticated implementation inside the trusted boundary. Source connection setup, authentication, operator independence, leap policy and platform qualification remain required application work; see [the sourced research](../../specs/remote-signer/08-clock.md).

## Defaults and operational behavior

| Setting                        | Default |
| ------------------------------ | ------- |
| Faulty operators allowed       | 1       |
| Minimum usable operators       | 4       |
| Maximum midpoint error         | 1000 ms |
| Maximum original sample age    | 128 s   |
| Successful-round polling delay | 64 s    |
| Failed-round retry delay       | 1 s     |
| Additional delay jitter        | 0–10%   |
| Adapter deadline               | 2 s     |

Polling delays start after the previous round completes; rounds never overlap. Background timers do not keep Node alive. A timed-out adapter that ignores cancellation remains quarantined until its original promise settles, preventing unbounded accumulation of calls. Its late result cannot publish. Adapters must still clean up their transport resources. The deadline is also checked against elapsed time when a response arrives, so a delayed event-loop timer does not silently admit a late reply.

Configured poll intervals do not guarantee continuous availability: network latency, old adapter caches or a wide initial interval can exhaust the age/error budget sooner. That causes refusal until a new acceptable quorum arrives. Match provider rate limits and choose refresh margins using measured latency and source uncertainty.

## Trusted host

`SystemClock` is the second `Clock` implementation, for a trusted platform: a known operator and OS, no TEE, time synchronized by the host. It reads the OS wall clock synchronously and needs no startup, sources, timers or external calls:

```ts
import {SystemClock} from "@lodestar/clock";

const clock = new SystemClock(); // Ready immediately; nothing to close.
```

Its interval has zero width. That is the operator's assertion, not a measurement: the class does not detect a wrong or stepped host clock, and makes no ±1 s claim. Monitor host synchronization outside it. Do not use it where the host is not trusted.
