# 11 — AWS PostgreSQL deployment

Status: intended deployment and acceptance requirements. Infrastructure provisioning does not establish
that the signer, database failover, or Nitro integration is production ready. No AWS deployment has been
performed. The sustained three-host run follows host provisioning and runtime integration.

## Deployment options

Retain these as separate deployment options. Changing an option for active keys is a migration, not a
safe in-place topology toggle. Preserve the existing authoritative database and fence obsolete writers.

| Option | Placement | Administration |
| --- | --- | --- |
| Managed PostgreSQL | Signer parents plus existing private Multi-AZ RDS | Existing protected database administration; RDS has its own failover behavior. |
| Split EC2 | Three signer parents plus three PostgreSQL hosts; one of each per AZ | Database hosts, disks, credentials and failover configuration can have separate administration. |
| Shared EC2 | Three parents, each with a signer enclave, PostgreSQL, Patroni and one etcd member | Anyone controlling a combined host must be trusted for database integrity. |

The EC2 database has one writable primary and two standbys. Every signer uses the current primary for
authoritative reads and writes, even when a standby runs on its own host. Three local databases are not
three independent signing authorities. Use three distinct AZs in one region. Place etcd on the database
hosts in both EC2 options; its membership and PostgreSQL replication are separate protocols.

## Trust assumptions

Physical separation alone does not remove trust in an administrator. An administrator able to control
both tiers retains the same ability to modify the database. Split placement limits a signer-parent
compromise only when that principal cannot also administer database hosts, disks, backups, credentials,
membership or failover. Separate IAM roles, state access and protected configuration make that separation
meaningful; an unrestricted account administrator remains trusted in either layout.

Shared placement preserves enclave isolation of private keys, but makes parent root a database
administrator. PostgreSQL replication does not protect against an administrator making destructive
changes that replicate. Encryption, TLS and keeping client passwords inside the enclave do not change
that fact. Shared mode therefore explicitly accepts trusted database-host administration; it does not
meet the stronger HSE objective of resisting a compromised combined-host administrator.

Both EC2 options retain A5: honest database administration, correct CAS and no rollback. Removing A5
requires the separate work in [storage considerations](./03d-storage-considerations.md). Protect the
KMS policy, approved image, offline keys and configuration authority separately in every option.

## Intended failure behavior

This table applies to the three-member EC2 database/etcd topology, with correct synchronous replication,
safe promotion and fencing. It describes slashable signing. Non-slashable operations are not evidence
that the cluster can safely authorize a block or attestation.

| Event | Required behavior |
| --- | --- |
| One signer crashes | Other signers continue |
| One host or AZ disappears | Remaining hosts continue after any necessary database promotion |
| Network splits into two hosts and one host | Only the eligible majority side may continue signing |
| Two hosts disappear | Stop slashable signing safely |
| One host undergoing maintenance, then another fails | Stop safely; three hosts have no remaining quorum |
| Region outage | Outside this topology's availability guarantee |

In split mode, "two hosts" in the quorum rows means two database/etcd hosts. Losing two signer-only
hosts leaves the database quorum intact and the remaining signer may serve if it has capacity. Under
asymmetric partitions, permission follows access to the safely elected database authority, not a count
of reachable signer processes. A majority alone cannot authorize promotion of a stale replica.

Zero lost signing authorizations under one host/AZ failure is required. Zero missed duties during
promotion is not promised. Measure detection, fencing, promotion and client reconnection time together.
Perform maintenance on one failure domain at a time and restore replication before touching another.

## CPU architecture and images

`amd64` and `x86_64` name the same instruction-set architecture. Intel and AMD EC2 CPUs can use the
same portable x86-64 Linux binaries; do not compile native libraries for instructions only available
on the build machine. Graviton is ARM, named `arm64` or `aarch64`. It needs matching native addons/BLS
libraries, Node executable, Linux kernel, AMI and EIF. TypeScript logic and PostgreSQL schema do not
change. Rebuild and test the complete native image for ARM; changing the measured EIF requires a new
approved PCR0. Changing CPU vendor while keeping the identical compatible EIF does not itself change
that image measurement. No x86 emulation is part of the proposed deployment.

Terraform checks the pinned AMI against the instance architecture and verifies Nitro capacity. EIF
compatibility and actual CPU topology remain image/runtime acceptance checks. Retain the existing x86
path for the first shared-host run; ARM remains an instance/image option.

## Database operation

- Patroni manages PostgreSQL promotion and synchronous membership. Initial target:
  `synchronous_mode: quorum`, `synchronous_mode_strict: true`, `synchronous_node_count: 1`.
  Do not automatically fall back to asynchronous commits or force promotion of a stale node.
- Require `fsync=on`, `full_page_writes=on`, and durable synchronous commits to at least one standby.
  Successful signatures, including identical retries, must not depend on merely visible local state.
  See [the PostgreSQL backend contract](./03-slashing-store.md).
- Three etcd voters use authenticated TLS. PostgreSQL replication, client connections and Patroni's
  management API also require authenticated TLS. Restrict management traffic to database members.
- Use a primary-aware route on every signer parent or a qualified client connector; no single proxy
  host. Fence the former primary before allowing a replacement to serve. Validate watchdog behavior
  under process stalls, CPU starvation and loss of coordination connectivity.
- Failover timeout values are a measured tradeoff. Patroni defaults can exceed a 12-second slot.
  Do not shorten leases without testing false failovers and fencing under load.
- Bounded connection pools and query admission protect duty bursts. Reads that establish durable
  authorization may generate WAL; include them, retries and audit traffic in capacity measurements.

## Initial sizing and storage

Sizing is provisional for about 8,000 keys, not a certified capacity limit. The existing laptop
measurements exclude replicated PostgreSQL and Nitro.

| Resource | Initial shared-host allocation |
| --- | --- |
| EC2 | 4 vCPUs, 16 GiB; existing x86 `m6i.xlarge` path or validated ARM `m7g.xlarge` |
| Enclave | 2 vCPUs and 2,048 MiB reserved before PostgreSQL starts |
| Parent | Remaining 2 vCPUs and approximately 14 GiB, less kernel/service overhead |
| PostgreSQL buffers | Start around 2–3 GiB; leave memory for connections, maintenance and OS cache |
| Database disk | Separate encrypted 100 GiB gp3 EBS volume per member; 3,000 IOPS / 125 MiB/s initially |
| etcd disk | Separate encrypted gp3 volume to reduce PostgreSQL WAL/checkpoint interference |

Size every database host for the full primary workload and every signer for the intended degraded-mode
traffic. Four x86 vCPUs commonly mean two SMT cores; four Graviton vCPUs are four cores. Validate the
exact instance, architecture, approved AMI, EIF and allocator CPU topology before deployment.

Keep authoritative data off disposable root disks. Persist data volumes independently of instances and
retain them on termination. Never format a volume with existing data during bootstrap. A replacement
must verify its cluster identity and rejoin safely; a surviving disk is not permission to become primary.

Cap retained WAL/replication slots and audit retention, alert on free space and replica lag, and throttle
base backups and replica catch-up. A separate etcd volume still shares the instance's EBS bandwidth.
Measure fsync tail latency, queue depth and EBS limits during rebuilds as well as steady state.

Backups and WAL archives belong outside these hosts, with protected retention and key administration.
A restored old database must not resume signing until the safe-recovery procedure establishes current
authority and fences old writers. Best-effort signing history alone cannot establish that continuity.

## Enclave restart on a database host

With a persistent allocator reservation, ordinary enclave stop/start does not require returning all
resources to general host use and repartitioning them. The Linux driver returns terminated-enclave CPUs
to the enclave CPU pool; bringing that pool online is a separate operation. Reserved hugepages can be
reused by the next enclave. Verify this behavior on the pinned kernel and Nitro CLI build.

1. Configure and validate the allocator at boot before PostgreSQL/etcd start. Keep the CPU pool and
   hugepage reservation stable across signer restarts. Do not stop/reconfigure the allocator in the
   signer's normal restart unit.
2. Budget PostgreSQL against the remaining host memory even while the enclave is down. If PostgreSQL
   uses explicit hugepages, reserve a separate budget; initially disable its explicit hugepage use so
   it cannot consume the enclave's reservation. Do not allow unrelated processes into that pool.
3. Enclave-only restart removes that signer from service, closes its vsock/TLS/database connections,
   then reattests, reloads keys, establishes trusted time and reconnects. Keep PostgreSQL and etcd up;
   restart them only for their own faults. Require real signer readiness before routing traffic again.
4. Keep parent headroom for loading the EIF, forwarding and restart bursts. Preload the EIF; compile
   images elsewhere. A new enclave cannot overlap the old one on a reservation sized for one enclave.
5. Changing reservation size, unloading the driver, changing kernel/AMI or rebooting is host maintenance.
   Drain the signer, switch away from a local primary, verify the surviving quorum, then change one
   host. Hugepage allocation after PostgreSQL fills memory may fail due to fragmentation.

An enclave crash should not elect a new database leader. A shared-host reboot removes both members of
the service and consumes the topology's one-host failure allowance.

## Routing, dependencies and observability

Use client-side signer failover or a multi-AZ TCP passthrough load balancer. TLS ends inside the enclave.
Readiness includes available keys, authoritative store access and qualified time. Define bounded retries
within validator duty deadlines; never route around an unavailable store by using a local fallback.

KMS, encrypted bundle retrieval, authenticated time sources, TLS credentials and private DNS/routes are
restart dependencies. Provide independent paths in every AZ; avoid a single NAT/proxy dependency. Keep
metrics/logs outside enclave memory and alert on signature latency, store errors, pool/queue saturation,
replica lag, etcd fsync latency, disk capacity, time readiness and repeated restarts. Certificate rotation,
key-release changes and backups must be exercised before live keys.

## Decisions before deployment

| Question | Options | Starting recommendation/status |
| --- | --- | --- |
| First test layout? | Shared three hosts / split six hosts / existing managed RDS | Confirmed: shared, three hosts |
| Trust combined-host administrators for state integrity? | Accept A5 for shared hosts / disable shared mode pending stronger protection | Confirmed: trust shared-host administrators for basic testing; stronger isolation deferred |
| CPU architecture? | Existing x86 `m6i.xlarge` / validated ARM `m7g.xlarge` | Initial default: x86 m6i.xlarge; retain existing build path |
| Deployment identifiers? | Existing foundation handoff / new region-account-VPC | Supply actual region, account, three AZs, protected roles, approved AMIs and encryption keys before apply |
| Initial routing? | Client-side failover / multi-AZ TCP passthrough LB | Client-side for initial host validation; qualify client support |
| Retention and recovery objective? | Explicit backup/WAL/history retention and measured RTO | Choose before runtime bootstrap; no zero-interruption claim |

Terraform should make both EC2 layouts available without silently changing an existing managed store or
granting signer operators database administration in split mode. Infrastructure may be reviewed and
validated offline before identifiers are supplied. Provisioning is a later step; no live apply is implied.

## Acceptance run after provisioning

Run representative duty bursts, duplicate clients and catch-up bursts through the real Nitro/TLS/store
path, long enough to fill the slashing window and exercise checkpoints, backups and history retention.
Record peak enclave/parent memory, signer/store p99 latency, WAL volume and recovery time.

Inject signer restarts, primary loss, whole-host loss, AZ/2:1 partitions, replication stalls, cancellation
during synchronous commit, replica rebuild, disk pressure and loss of startup dependencies. Test both
enclave-only and whole-host restart while the local database is primary. Verify every returned slashable
signature remains protected after failover and a newly started signer refuses conflicting duties.

## Sources

- [Nitro allocator](https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-cli-install.html)
- [Linux Nitro lifecycle and CPU pools](https://github.com/torvalds/linux/blob/master/drivers/virt/nitro_enclaves/ne_misc_dev.c)
- [Nitro CLI memory lifecycle](https://github.com/aws/aws-nitro-enclaves-cli/blob/main/src/enclave_proc/resource_manager.rs)
- [PostgreSQL synchronous replication](https://www.postgresql.org/docs/current/warm-standby.html#SYNCHRONOUS-REPLICATION)
- [Patroni replication modes](https://patroni.readthedocs.io/en/latest/replication_modes.html)
- [Patroni watchdog](https://patroni.readthedocs.io/en/latest/watchdog.html)
- [EBS gp3](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)
