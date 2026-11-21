# Performance and optimization

Measurements of `@chainsafe/remote-signer` as built on 2026-11-21 (branch `test/kurtosis-adversarial`), and the optimizations they point to. **Nothing here is applied.** Target: one signing cluster for about 8,000 keys.

## Verdict

| Question | Answer |
| --- | --- |
| Can one signer process serve 8,000 keys? | Yes for CPU and memory, with large headroom. Storage decides. |
| What limits it today? | The `file` store: every attestation waits on disk syncs, one after another. |
| What blocks a real 8,000-key deployment? | Start-up from 8,000 keystores (hours), and the lack of a shared store for more than one signer. Both are known work, not tuning. |

## Load per slot for 8,000 mainnet keys

| Duty | Requests | Store write |
| --- | --- | --- |
| Attestation | 250 per slot (8,000 per epoch), all at the same moment of the slot | Yes |
| Aggregation selection proof | Up to 250 per slot | No |
| Aggregate and proof | A few per slot (aggregators only) | No |
| Block, randao | About 1 per 4 epochs | Block: yes |
| Sync committee | Only for keys in the 512-member committee: usually 0 to 8 keys | No |

So: one burst of about 250 store writes and 250 to 500 pure signatures every 12 seconds.

On the kurtosis devnet the mix is different (every validator is in the sync committee): 128 keys produced about 52,000 sync selection proofs in four epochs. That is a devnet artifact, not the mainnet shape.

## Method

`packages/remote-signer/test/perf/loadTest.mjs <keys> <file|memory> <concurrency>`: builds a bundle of raw keys, starts the executable, and fires the bursts over keep-alive HTTP. Apple M-series laptop, 14 cores, internal NVMe, Node 24.22.1, macOS. One run each; treat the numbers as order of magnitude. A server with a network disk will be slower at everything that syncs.

## Results, 8,000 keys

| Measurement | `file` store | `memory` store |
| --- | --- | --- |
| Start to ready (bundle of raw keys) | 1.1 s | 1.1 s |
| Memory after start | 272 MB | 273 MB |
| Randao, 8,000 at once | 3,450 / s | 3,470 / s |
| Selection proof, 8,000 at once | 3,510 / s | 3,580 / s |
| **Attestation, one slot (250 at once), new records** | **0.81 s** (307 / s) | 0.08 s (3,270 / s) |
| **Attestation, one slot (250 at once), existing records** | **0.85 s** (294 / s) | 0.08 s (3,130 / s) |
| Attestation, all 8,000 at once, new records | 46 s (173 / s) | 2.4 s (3,310 / s) |
| Attestation, all 8,000 at once, existing records | 53 s (150 / s), **38 answered `500`** | 2.4 s (3,330 / s) |
| One slot's attestations per second for 32 seconds | Falls behind: worst slot 16 s | Worst slot 0.11 s |
| Clean stop | 36 ms | 24 ms |

Single operations: BLS signature 0.235 ms; scrypt keystore decryption (launchpad parameters, N = 262144) 351 ms; PBKDF2 keystore 23 ms.

## What the numbers say

1. **CPU is not the limit.** One process signs about 3,400 messages per second, parsing and HTTP included. 8,000 keys need about 60 per second on average and 500 in a burst. BLS is 0.235 ms of the roughly 0.29 ms per request.
2. **The file store is the limit.** Signing is identical in both columns; only the store differs, and it costs a factor of ten. 250 attestations take 0.8 s, about 3.3 ms each, and they do not overlap: the disk serializes the syncs.
3. **It is enough for mainnet's shape on this disk**, with little margin: 0.8 s of a 12 s slot, and attestations are due 4 s in. A disk with 3 ms syncs instead of 1 ms would take about 2.5 s.
4. **It does not survive a catch-up burst.** 8,000 attestations at once took 46 to 53 s and 38 requests failed: a store call waited more than its 2 s timeout in the queue and was refused (`STORE_UNAVAILABLE`). Refusing is safe. It is a missed duty.
5. **Throughput drops as the directory grows**: 307 / s with 250 records, 150 to 173 / s with 8,000 files in one directory.
6. **Memory is flat**: about 34 KB per key, mostly the key map and Node itself.

## Where the time goes on a file-store write

One `put` (`packages/signer/src/slashingStore/stores/file.ts`), each line a round trip through libuv's four-thread pool:

| Step | Calls |
| --- | --- |
| Create the record's directory | `mkdir` |
| Take the lock file | write temp, `link`, remove temp |
| Read the current record and hash it | `readFile` |
| Write the new record | create temp, write, **`fsync`**, close |
| Publish it | `rename`, open directory, **`fsync` directory**, close |
| Release the lock | `rm` |

Before that, slashing protection has already read the same record once to decide. So one attestation is about 13 file system calls, two of them syncs, and the record is read twice.

## Optimizations, ranked

Not applied. Each needs its own review; the first three need care because they touch the slashing path.

| # | Change | Expected effect | Risk |
| --- | --- | --- | --- |
| 1 | **`bundle create` decrypts keystores and stores raw secret keys in the bundle** (the bundle is encrypted and is the trust boundary anyway). Today it copies each keystore and password in, and the signer decrypts every one at each start. | Start-up for 8,000 launchpad keystores from about 47 minutes on this laptop (351 ms each, serial) to about 1 second, as measured with raw keys | Low. The format already allows raw keys. |
| 2 | **Plaintext mode: lodestar's two keystore optimizations.** (a) A thread pool for keystore decryption. (b) Lodestar's keystore cache: after the first start, all secret keys are stored concatenated in one EIP-2335 keystore whose password is all the passwords joined, so later starts run one key derivation instead of one per key (`packages/cli/src/cmds/validator/keymanager/keystoreCache.ts`). | First start divided by the core count; later starts about 1 s | Low. Proven in lodestar. The cache file is as sensitive as the keystores. |
| 3 | **Drop the per-record lock file.** The store now claims its directory for one process (`acquire`), and in-process callers are already serialized per key. The lock file adds four calls per write and protects nothing once ownership is held. | About a third fewer calls per write | Medium: it is slashing-path code. Only valid while directory ownership holds, so the two must stay tied together. |
| 4 | **Do not read the record twice.** Hand the version the decision was made on to `put`, or cache the last written record per key in memory (the store is single-owner, so the cache cannot go stale behind the signer's back; rollback detection already keeps a floor per key). | One read and one SHA-256 less per write; with a cache, zero reads on the hot path | Medium. A cache must be invalidated on any failed write. |
| 5 | **Group commit.** Collect the writes that arrive within a few milliseconds, sync them together, sync each directory once, then answer all of them. A slot's 250 attestations arrive together, so nearly all of them would share two syncs. | The dominant cost. 250 attestations in tens of milliseconds instead of 800. | Medium to high: an answer must never leave before its own record is durable. |
| 6 | **Raise `UV_THREADPOOL_SIZE`** (default 4) for the file store, e.g. 16 to 32. | Helps on disks that sync in parallel (most network disks, RAID). Little on a single consumer SSD. One environment variable. | Low |
| 7 | **Shard the record directories** (`attestation/ab/0xab…`). | Removes the slowdown seen at 8,000 files in one directory | Low. Needs a migration for existing directories. |
| 8 | **Queue admission instead of a blind timeout.** Under a burst, requests wait in the store queue until the 2 s timeout fails them at random. Refuse early when the queue is too deep, or give slashable writes priority over reads from the attested query. | Predictable behaviour under overload instead of scattered `500`s | Low |
| 9 | **Bound the attested query.** One request may ask for 4,096 keys and starts all the reads at once, ahead of signing writes in the same queue. Deduplicate and read with a small concurrency limit. | Protects signing latency from a heavy reader | Low |
| 10 | **BLS in worker threads.** | Only matters beyond about 3,000 signatures per second in one process. Not needed for 8,000 keys. | Medium |
| 11 | **Cheaper strict decoding.** Each message is decoded and re-encoded to prove it says what was sent. | A few tens of microseconds per request. Not worth trading safety for. | — |

## Beyond the file store

One signer per data directory is now enforced, so the file store is a single-instance design. A cluster needs a shared store, and its cost model is different: every compare-and-swap is a network round trip of a few milliseconds, but they run in parallel.

| Store | Per write | 250 at once | Notes |
| --- | --- | --- | --- |
| `file`, this laptop | 3.3 ms, serial | 0.8 s | Measured |
| `memory` | 0.3 ms | 0.08 s | Measured. No durability. |
| Postgres, DynamoDB, S3 | Not measured through the application | Expected well under a second with a connection pool, since writes overlap | The backends exist in `@lodestar/signer` and are not wired into the application yet. Measure before deciding. |

The first measurement worth doing after wiring a networked store: this same load test against it, from the machine and region where it will run.

## Other limits to know

| Limit | Value | Why it matters at scale |
| --- | --- | --- |
| Open connections | 768 | A validator client that opens one connection per in-flight request could reach it in a catch-up burst. Lodestar's client reuses connections; watch `signer_api_requests_total` and connection errors. |
| Request body | 1 MiB | An execution payload envelope (Gloas) may be larger than that as JSON. Unmeasured. |
| Store call timeout | 2 s | The source of the `500`s in the 8,000-at-once test |
| History | One file per 12 s flush per signer | About 7,200 files a day in dated directories. Fine; prune with `--history.retention`. |
| Sign latency reported by the signer | `signer_sign_duration_seconds`, `signer_store_duration_seconds`, `signer_lock_wait_seconds` | These three tell CPU, store and queueing apart in production |

## Not measured

- A server-class machine or a network disk (EBS, Persistent Disk). The file-store numbers will be worse there.
- More than one validator client at a time.
- TLS on the API (expected cost: handshakes only, with keep-alive).
- Real launchpad keystores at 8,000 keys end to end; the start-up figure for them is 351 ms multiplied out.
- Start-up with 8,000 existing records (the store reads nothing at start, so no change is expected).
