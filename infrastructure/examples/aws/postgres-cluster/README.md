# EC2 PostgreSQL host layouts

The initial test uses `shared.tfvars.example`: **three m6i.xlarge hosts**, one per AZ, each carrying a
Nitro signer, PostgreSQL, Patroni and etcd. Host administrators are trusted for database integrity for
this test. Separating ordinary OS accounts does not protect PostgreSQL against root or unrestricted
host management. Stronger administration isolation is deferred, not claimed by this layout.

`split.tfvars.example` retains the alternative of three signer parents plus three database hosts. The
existing foundation `postgres_hosting = "rds"` option is unchanged. RDS adapter qualification is still
required; see [the managed-store module](../../../slashing-protection/shared-store/aws/postgres/README.md).

## Foundation handoff

For a **new** EC2 deployment, configure the existing foundation with:

```hcl
mode                    = "nitro"
slashing_backend        = "postgres"
history_backend         = "postgres"
postgres_hosting        = "ec2"
postgres_engine_version = "17.6" # Example only: pin the reviewed version installed in the AMI.
# Split layout only: database_ami_id = "ami-REPLACE_WITH_APPROVED_DATABASE_IMAGE"
# Supply exactly three subnet entries in three distinct AZs and the usual protected identities.
```

This creates no RDS instance. Export `postgres_cluster_tfvars` to this root instead of exporting
`deployment_tfvars` to the ordinary `hosts/` root. Do not deploy both host roots for this cluster.
Run this root with the protected database provisioner. Its state includes database resources and must
not be given to ordinary signer-only operators. No wider IAM permissions are granted to DevOps here.

After the foundation exists, a reviewable host plan is:

```sh
terraform -chdir=infrastructure/examples/aws/foundation output -json postgres_cluster_tfvars > postgres-deployment.json
terraform -chdir=infrastructure/examples/aws/postgres-cluster init
terraform -chdir=infrastructure/examples/aws/postgres-cluster plan -var-file=../../../../postgres-deployment.json -var-file=shared.tfvars.example
```

The handoff contains identifiers only. Protect it as deployment configuration; never put passwords,
validator keys or TLS keys into it. No plan/apply against AWS was performed during implementation.

## What is provisioned

- Three Nitro parents; split mode adds three database hosts with a separate instance profile and root
  disk encryption key. The separate database profile has no signer bundle-release grants.
- Three encrypted 100 GiB gp3 database volumes and three separate 10 GiB gp3 etcd volumes. They exist
  independently of instances and have `prevent_destroy`. Attachment changes do not force detachment
  and stop the old host first. Perform a controlled database switchover before replacement.
- Security groups allow signer-to-database TCP 5432. PostgreSQL replication, etcd 2379/2380 and
  Patroni 8008 are restricted to database members. No public access, SSH or SSM administration is added.
- Plan-time checks verify actual subnet AZ/VPC placement, Nitro support, remaining parent capacity
  and AMI/instance architecture. An approved EIF must also match the architecture; Terraform cannot
  inspect the image installed in an AMI.
- `runtime_contract` exports allocator, replication, endpoint and volume-mount requirements. These
  are **configuration requirements, not installed services**. No credentials are generated.

The approved shared-host AMI must include PostgreSQL, Patroni, etcd, the Nitro allocator and supervisor.
The ordinary signer-only AMI is insufficient unless it has those prerequisites. Mount data by EBS
volume identity, never by assuming stable NVMe enumeration; refuse to format a nonempty disk. Keep
the allocator reservation stable before/after enclave-only restarts and set PostgreSQL `huge_pages=off`
unless a separate hugepage budget is deliberately configured.

Database-only hosts receive cluster networking by default. Add protected
`database_service_security_group_ids` for actual backup, time and bootstrap dependencies; provision
the matching routes/endpoints. Security groups alone do not provide those routes. Shared hosts also
inherit the signer's existing service connectivity. Monitoring, private client access, authenticated TLS,
primary discovery, database credentials, watchdog qualification and backup/recovery remain runtime
integration work. PostgreSQL and Nitro still need application integration before the sustained run.

## Changes and outstanding inputs

The `terraform_data.placement` guard blocks changing an existing layout in place. Data volumes also
block destruction while their resource definitions remain present. These controls are review friction,
not protection against someone deleting the configuration or using AWS APIs directly. Reusing active
keys on an empty replacement cluster is never a topology migration procedure.

Confirmed: shared placement and trusted host administrators for basic testing. Initial architecture:
x86 m6i.xlarge, retaining the existing build path. Before a live plan, supply account/region, three AZs,
the protected foundation identity and a pinned shared-host AMI containing the runtime (plus a database
AMI only for split mode). Before service startup,
choose client routing and explicit history/backup/WAL retention, provide TLS and authentication, and
qualify the watchdog. The [deployment spec](../../../../specs/remote-signer/11-aws-deployment.md)
contains the exact failure matrix and acceptance run.
