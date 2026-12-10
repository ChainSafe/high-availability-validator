# RDS PostgreSQL

Creates a PostgreSQL 17 **Multi-AZ DB cluster**: one writer and two readers in three AZs.
AWS manages replication and failover. This is not an `aws_db_instance` with `multi_az = true`.

```hcl
module "database" {
  source                   = "../../modules/postgres/rds-postgres"
  name                     = "signer-rds"
  vpc_id                   = module.network.vpc_id
  subnet_ids               = module.network.private_subnet_ids
  client_security_group_id = aws_security_group.signers.id
}
```

The four required inputs are shown above. The only sizing inputs are `instance_class`
(default `db.m6gd.xlarge`, for each of three instances) and `allocated_storage` (default 100 GiB).
This is a three-instance bill, plus storage/IOPS, backups, and Secrets Manager charges.
The earlier EC2 On-Demand price table does not price RDS.

Fixed settings: private endpoints, TLS required, encrypted io2 storage with 3,000 IOPS,
seven-day backups, database `signer`, synchronous commits, deletion protection, and a final
snapshot named `<name>-final`. The module selects the latest available PostgreSQL 17 release
in the provider's region at plan time; review version changes in each plan. Maintenance changes
are deferred to the maintenance window. Major upgrades require a deliberate module change.

AWS generates and rotates the administrator password in Secrets Manager. Root is the only customer
identity allowed to access or manage the secret and its policy, including writes, deletion, and
replication. Only AWS's RDS service-linked role has a limited exception for managed rotation;
it cannot retrieve the password or change the policy. Terraform receives only the ARN and rejects
non-root policy management. Runs managing this module require root; see
[administrator credentials](../../../README.md#administrator-credentials) for lifecycle implications.
The deployment must create a separate application role and distribute its credentials. Use the
writer endpoint and validate the AWS RDS TLS certificate.
No reader endpoint is exported for signing traffic.

The caller supplies three private subnets and a client security group in the same VPC. The module
checks distinct AZs and VPC membership. Provider default tags supply deployment tags.
Deliberate teardown requires disabling deletion protection; retain the final snapshot and choose
a new cluster name for a replacement if `<name>-final` already exists. There is no storage
autoscaling in this topology, so capacity monitoring belongs in the deployment.

See the [AWS availability boundary](../../../README.md#availability-boundary), including the
application durability work still required before production use.

Sources: [RDS Multi-AZ clusters](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html),
[cluster limitations](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.Limitations.html),
[Terraform cluster resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/rds_cluster).
