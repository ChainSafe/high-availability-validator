# AWS

This implementation uses **one region, three instances, and three Availability Zones**.
The initial deployment region is `us-east-2`; the calling deployment configures the AWS provider.
There are no single-node or cross-region topology switches.

```text
aws/
  resources/
    rds-postgres/
    aurora-postgres/
    ec2-postgres/
```

| Module | What it provides |
| --- | --- |
| [rds-postgres](./resources/rds-postgres/README.md) | RDS Multi-AZ PostgreSQL cluster, with three AWS-managed instances |
| [aurora-postgres](./resources/aurora-postgres/README.md) | Aurora PostgreSQL cluster and three instances with explicit AZ placement |
| [ec2-postgres](./resources/ec2-postgres/README.md) | Security group and PostgreSQL/Patroni/etcd configuration for three caller-owned hosts |

Future deployment roots, such as `colocated-postgres-signer/`, `rds-signer/`, `aurora-signer/`,
and `dynamodb-signer/`, belong beside `resources/`. Each root owns its provider configuration,
Terraform state, provider lock file, network, and composition. Resource modules receive network
dependencies explicitly. Application code and signer deployment are separate work.

## Availability boundary

Three AZs are intended to tolerate one AZ failure. They do not cover regional outages or guarantee
uninterrupted signing. Surviving application capacity, routing, retries, and database failover must
also work. [AWS AZ isolation](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/availability-zones.html)

The RDS module uses a Multi-AZ **DB cluster**, whose writer and two readers occupy three AZs.
This differs from an RDS Multi-AZ DB instance with one standby. Aurora uses three compute instances
across three AZs, backed by Aurora's replicated storage.
[RDS cluster architecture](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html),
[Aurora availability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html)

All signing authorizations must use the current writer. Reader endpoints are not slashing-store
authorities. Three independent writable databases are not an HA signing service. Failover must
preserve acknowledged authorizations and exclude stale writers. The existing
[identical-request durability issue](../../specs/remote-signer/03d-storage-considerations.md#postgresql-identical-request-retry)
still requires application work and failure testing before production use.

Regional disaster recovery is separate. Aurora Global Database replicates asynchronously across
regions, so promoting a regional copy may lose recent authorizations. A signer must stop if it
cannot establish that its authoritative history is complete.
[Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html)

## Validation

Use Terraform 1.9 or newer and AWS provider 6.73.x. In each resource module run:

```sh
terraform init -backend=false
terraform validate
terraform test
```

Run `terraform fmt -check -recursive infrastructure` from the repository root.
Managed-resource tests use Terraform's mock AWS provider and do not provision infrastructure.
Live plans, regional instance/version availability, deployment boot, and failover exercises remain
necessary before a production rollout. These modules do not establish a measured availability SLA.
