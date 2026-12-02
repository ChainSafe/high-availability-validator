# AWS implementation research

Status: **deployment research and benchmark proposal; not a validated production configuration**.
Recorded 2026-11-22. No AWS resources were provisioned for this research.

Workload, latency targets, and availability assumptions are in
[00 — Design assumptions](./00-desgin-assumptions.md). The enclave's trust boundary, image,
attestation, and transport design remain in [05a — AWS Nitro](./05a-tee-aws.md).

## Scope and starting recommendation

Compare Linux On-Demand EC2 instances in **US East (Ohio), `us-east-2`**, with exactly **4 vCPUs**
and explicit Nitro Enclaves support. Use shared tenancy and no paid OS or application license.
Spot is excluded because capacity can be reclaimed. Savings Plans and Reserved Instances can be
evaluated later; the current comparison assumes no spending commitment.

The initial benchmark recommendation is **`m7g.xlarge` with PostgreSQL data and WAL on gp3 EBS**.
It provides four Graviton3 cores and 16 GiB RAM, giving PostgreSQL and the parent OS more headroom
than the 8 GiB compute-optimized alternatives. This is an engineering starting point, not evidence
that it can already meet the 10,000-validator target.

Start with two cores and 4 GiB reserved for the signer enclave. The parent then has two cores and
12 GiB for PostgreSQL, the forwarder, the OS, and filesystem cache. The database cannot use enclave
memory or CPUs. Verify startup memory, key-loading behavior, and runtime headroom before keeping
this allocation. [AWS enclave allocation](https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-run-enclave.html)

The intended layout is PostgreSQL on the parent and the signer inside the enclave, communicating
through the forwarder with TLS ending at the signer and database. Nitro enclaves have no persistent
storage or direct external networking. Colocation reduces transport distance but retains the
forwarder/TLS path and a shared host failure domain.
[Nitro Enclaves model](https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html)

## Instance and pricing snapshot

Prices were retrieved on **2026-11-22** from
[AWS's Ohio Linux On-Demand price feed](https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/US%20East%20%28Ohio%29/Linux/index.json).
Its manifest publication timestamp was **`2026-11-21T00:48:16Z`**, with source
`ec2-ondemand-without-sec-sel` and currency `USD`.

The selection joins the feed's `vCPU = 4` rows to the families and exclusions in
[AWS's enclave requirements](https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html#nitro-enclave-reqs),
then sorts numerically by hourly price. Nitro hardware alone does not imply enclave support.
For example, burstable T instances and `c6g.medium` are ineligible.

The table includes the ten cheapest eligible types from that snapshot, plus `m8g.xlarge`,
`m5.xlarge`, and `m7gd.xlarge` as newer-CPU, familiar-price, and local-storage comparison points.
All rows have four vCPUs. **Thirty-day cost is hourly price multiplied by 720**, without rounding
the hourly input first. EBS, public IPv4, network charges, backups, and taxes are additional.

| Instance | Architecture | Processor | RAM | USD/hour | USD/30-day month |
| --- | --- | --- | ---: | ---: | ---: |
| `c6g.xlarge` | Arm64 | AWS Graviton2 | 8 GiB | 0.13600 | 97.92 |
| `c7g.xlarge` | Arm64 | AWS Graviton3 | 8 GiB | 0.14450 | 104.04 |
| `c6a.xlarge` | x86_64 | AMD EPYC 7R13 | 8 GiB | 0.15300 | 110.16 |
| `c6gd.xlarge` | Arm64 | AWS Graviton2 | 8 GiB | 0.15360 | 110.59 |
| `c5a.xlarge` | x86_64 | AMD EPYC 7R32 | 8 GiB | 0.15400 | 110.88 |
| `m6g.xlarge` | Arm64 | AWS Graviton2 | 16 GiB | 0.15400 | 110.88 |
| `c8g.xlarge` | Arm64 | AWS Graviton4 | 8 GiB | 0.15896 | 114.45 |
| `m7g.xlarge` | Arm64 | AWS Graviton3 | 16 GiB | 0.16320 | 117.50 |
| `c5.xlarge` | x86_64 | Intel Xeon Platinum, Skylake/Cascade Lake | 8 GiB | 0.17000 | 122.40 |
| `c6i.xlarge` | x86_64 | Intel Xeon, Ice Lake | 8 GiB | 0.17000 | 122.40 |
| `m8g.xlarge` | Arm64 | AWS Graviton4 | 16 GiB | 0.17952 | 129.25 |
| `m5.xlarge` | x86_64 | Intel Xeon Platinum, Skylake/Cascade Lake | 16 GiB | 0.19200 | 138.24 |
| `m7gd.xlarge` | Arm64 | AWS Graviton3 | 16 GiB | 0.21360 | 153.79 |

Processor and memory sources: AWS's
[compute-optimized specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html),
[general-purpose specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html),
[C5 processor variations](https://aws.amazon.com/ec2/instance-types/c5/), and
[M5 processor details](https://aws.amazon.com/ec2/instance-types/m5/).
The processor descriptions are AWS's advertised hardware, not measurements of a launched host.

`c6g.xlarge` is the cheapest qualifying instance in this snapshot; `c6a.xlarge` is the cheapest
x86_64 choice. `m7g.xlarge` costs about $6.62/month more than `m6g.xlarge`, and $13.46/month more
than `c7g.xlarge`, in exchange for a newer processor or twice the RAM respectively. The additional
memory is the main reason to prefer the M family for the colocated database evaluation.

Re-fetch the pricing feed before purchasing. The older `a0.awsstatic.com/pricing/1/ec2/linux-od.min.js`
endpoint inspected during this research had a 2019 last-modified date and omitted newer families;
it was not used for this table. These prices are On-Demand rates, not the regional minimum Spot
prices discussed earlier. [AWS On-Demand pricing](https://aws.amazon.com/ec2/pricing/on-demand/)

## Selection criteria beyond hourly price

| Criterion | What to evaluate |
| --- | --- |
| RAM after enclave reservation | Database working set, indexes, OS cache, connection memory, and checkpoint headroom. More cache helps reads but does not remove WAL durability waits. |
| Physical cores and signing speed | Four Graviton vCPUs correspond to four cores. The older x86 types in this table expose four threads on two cores. Benchmark native BLS and the actual Node process; do not assume equal vCPU counts mean equal throughput. |
| Architecture compatibility | Validate the full Linux Arm64 or x86_64 image, native bindings, TLS/forwarder path, and enclave measurements. A supported build target is not a completed deployment test. |
| Durable write latency | Measure SQL execution, WAL synchronization, lock/pool waits, and end-to-end tails under slot bursts. Separate these from average storage I/O latency. |
| EBS limits | Check sustained instance bandwidth and IOPS as well as the provisioned volume limits. Maximum advertised instance performance may be a burst value. |
| Recovery | Preserve acknowledged slashing state and measure restart/replacement time; a cheaper instance or local disk must not weaken the failure envelope. |

The current signer calls BLS synchronously in its Node process, so extra allocated CPUs do not
automatically parallelize signing. PostgreSQL and background work can still use their assigned
cores. Measure event-loop delay and CPU utilization before selecting a larger instance or adding
workers. [Signer source](../../packages/signer/src/signer.ts)

For example, AWS lists `m7g.xlarge` baseline EBS performance as 1,250 Mbps (156.25 MB/s) and 6,000
IOPS at 16 KiB I/O, with higher maximum values. The instance and volume limits both apply, and I/O
size affects which limit is reached first. Buying more volume IOPS does not bypass the instance
limit. [AWS EBS-optimized instance limits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ebs-optimized.html)

## PostgreSQL storage options

An NVMe device name does not establish that the storage is local. EBS volumes are exposed as NVMe
devices on Nitro instances too. The relevant choice is **persistent, network-attached EBS versus
host-attached instance storage**, followed by the volume's latency and throughput characteristics.
[EBS and NVMe](https://docs.aws.amazon.com/ebs/latest/userguide/nvme-ebs-volumes.html)

| Option | Documented characteristics | Role in this evaluation |
| --- | --- | --- |
| gp3 EBS | Includes 3,000 IOPS and 125 MiB/s, independently of capacity; AWS describes single-digit millisecond latency. Provisioned volume performance does not depend on burst credits. | Initial data and WAL volume; measure whether it meets the application's tail-latency budget. |
| io2 Block Express EBS | AWS describes average latency below 500 microseconds for 16 KiB I/O and fewer latency outliers than general-purpose volumes. | First storage upgrade to compare if durable commits are the measured bottleneck. |
| Local NVMe instance storage | Physically attached to the host; available on variants such as `m7gd.xlarge` with a 237 GB NVMe SSD. Data is erased on stop or termination and is not transferred to a replacement host. | Consider for authoritative state only with a proven replication and recovery design. Scratch use is a separate decision. |

Sources: [gp3 performance](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html),
[io2 Block Express](https://docs.aws.amazon.com/ebs/latest/userguide/provisioned-iops.html),
[instance-store persistence](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-store-lifetime.html),
and [M7gd storage specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html).

These are vendor storage characteristics, not measured PostgreSQL commit latencies, p99 guarantees,
or signer response times. In particular, 3,000 IOPS does not mean 3,000 durable transactions/second.
A transaction can cause multiple I/Os, and concurrent transactions can share a WAL flush through
group commit. Additional gp3 IOPS can address saturation, but should not be assumed to remove the
base synchronization latency of an otherwise idle write.

PostgreSQL acknowledges a normal synchronous commit after flushing its write-ahead log (WAL).
Data pages need not each be written synchronously for that transaction to commit. This makes WAL
flush latency, concurrency, and group commit more relevant than a headline sequential-read number
for these small conditional updates. Keep `fsync=on`, `synchronous_commit=on`, and normal integrity
settings in every comparison. [PostgreSQL commit behavior](https://www.postgresql.org/docs/current/wal-async-commit.html)

Use a dedicated EBS volume for database data and WAL initially, separate from the OS volume.
Provision capacity from retained data, WAL, maintenance space, and free-space requirements; key
count alone does not determine it. Separating WAL onto another persistent volume is an experiment
if data writes or checkpoints demonstrably interfere with commits, not an initial requirement.

EBS can survive instance replacement if the volume is retained, but it remains tied to an
availability zone. Configure lifecycle handling to preserve database volumes. Neither EBS nor a
snapshot keeps the colocated service running during a host failure. For host/AZ-loss availability,
benchmark the selected synchronous replication and failover design too. A replica on another host
adds network and remote-storage acknowledgment; local NVMe cannot eliminate that path.
[EBS persistence](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html),
[PostgreSQL synchronous replication](https://www.postgresql.org/docs/current/warm-standby.html#SYNCHRONOUS-REPLICATION)

## Evidence and benchmark plan

The existing [performance report](../performance-optimization.md#results-8000-keys) compared file
and memory stores on an Apple M-series laptop with internal NVMe. At 8,000 loaded keys, a burst of
250 attestations against existing records took about 0.85 s with the file store and 0.08 s with the
memory store. This motivates investigating the persistence path. It does not measure PostgreSQL,
gp3, io2, Linux, or Nitro, and does not establish that a network disk is slower for every workload.
The memory store's lack of durability makes it unsuitable as a production storage candidate.

The application still needs its networked PostgreSQL transport wired and validated as tracked in
[TODO.md](../../TODO.md). Use a disposable test database and test keys for performance work.

1. **Establish the baseline.** Use `m7g.xlarge`, the proposed enclave/parent split, a separate gp3
   database volume at its included performance, and production-equivalent durability and TLS.
   Record AMI, kernel, PostgreSQL/Node/native-library versions, instance/AZ, volume capacity and
   settings, and enclave allocation with each result.
2. **Measure the real SQL path.** Exercise the primary-key read plus version-conditional update
   or insert used by the backend. Use a bounded reusable connection pool. Include independent keys,
   repeated keys, conflicts, and retries. Compare a custom
   [pgbench workload](https://www.postgresql.org/docs/current/pgbench.html) with the complete signer
   to separate database cost from transport and cryptography.
3. **Exercise the duty schedule.** Load 10,000 keys and existing records, then use the slot bursts,
   overlapping duties, 1,000-request/second stress point, and catch-up overload scenario from
   [00 — Design assumptions](./00-desgin-assumptions.md#initial-latency-and-overload-design-points).
   Measure offered load and queueing, rather than relying only on a closed-loop throughput figure.
4. **Include maintenance and recovery.** Run long enough to observe repeated checkpoints,
   autovacuum, audit flushing/pruning, and any instance EBS burst-credit exhaustion. Exercise
   cold startup, restart, backups, and the intended failure/failover cases. Replicated tests must
   verify that no acknowledged authorization is lost or bypassed on identical-request retries.
5. **Compare one bottleneck at a time.** Repeat on io2 with recorded, appropriate IOPS provisioning.
   Increase gp3 IOPS when its queue or limits indicate saturation. Compare `m8g.xlarge` or a larger
   host if CPU, memory, or instance EBS limits dominate. Local NVMe enters the comparison only after
   its durability and recovery requirements are met.

Record client-observed p50/p95/p99/p99.9, complete burst time, errors/timeouts, and queue depth.
Correlate them with `signer_sign_duration_seconds`, `signer_store_duration_seconds`,
`signer_lock_wait_seconds`, event-loop delay, database pool/lock waits, WAL sync timing, checkpoints,
CPU/memory, and EBS latency, queueing, and exceeded-limit metrics.

[`pg_test_fsync`](https://www.postgresql.org/docs/current/pgtestfsync.html) on the intended WAL
filesystem is a useful diagnostic, but its average sync time alone cannot predict end-to-end
throughput or tail latency. Choose storage based on the same successful workload, latency budget,
and failure guarantees, then compare total instance, volume, IOPS, backup, and replica costs.

## Decision status

- **Fixed for this comparison:** Ohio, Linux On-Demand, four vCPUs, Nitro Enclaves support.
- **Proposed starting point:** `m7g.xlarge` with gp3 and the 2-core/4-GiB enclave allocation.
- **Conditional upgrade:** io2 when measured durable-commit tails justify its cost; more instance
  resources when CPU, memory, or EBS limits require them.
- **Not established:** 10,000-key capacity on this hardware, achieved latency, exact volume sizing,
  native Arm64 versus x86_64 performance, or production failover behavior.
- **Local NVMe:** no demonstrated requirement for this workload; do not make its ephemeral copy
  the only authoritative slashing state.
