# Aurora PostgreSQL

Creates one provisioned Aurora PostgreSQL 17 cluster with **three equally sized instances in
three AZs**. Aurora selects a writer; the other instances are promotion candidates. Applications
connect to the writer endpoint, whose output waits for the instances to be created.

```hcl
module "database" {
  source                   = "../../modules/postgres/aurora-postgres"
  name                     = "signer-aurora"
  vpc_id                   = module.network.vpc_id
  subnet_ids               = module.network.private_subnet_ids
  client_security_group_id = aws_security_group.signers.id
}
```

The four required inputs are shown above. The only sizing input is `instance_class`, defaulting
to `db.r7g.xlarge` for each of three instances. Pricing includes all three instances, Aurora
Standard storage and I/O, backups, and Secrets Manager. EC2 prices do not price Aurora.

Fixed settings: three private instances, encrypted Aurora storage, required TLS, synchronous
commits, database `signer`, seven-day backups, and an AWS-managed administrator password in
Secrets Manager. Root is the only customer identity allowed to access or manage the secret and its
policy, including writes, deletion, and replication. Only AWS's RDS service-linked role has a limited
exception for managed rotation; it cannot retrieve the password or change the policy. Terraform
exports only the ARN and rejects non-root policy management. Runs managing this module require root;
see [administrator credentials](../../../README.md#administrator-credentials) for lifecycle implications.
The caller provisions a separate application role and distributes its credentials; validate the RDS
server certificate.

The module selects the latest available Aurora PostgreSQL 17 release in the provider's region at
plan time. Review version changes in each plan. Major upgrades require a deliberate module change.
The caller supplies three private subnets in distinct AZs and a client security group in the
same VPC. Provider default tags supply deployment tags.

Cluster deletion protection and a `<name>-final` snapshot are enabled. Individual Aurora instances
are not protected by cluster deletion protection. Deliberate teardown requires disabling cluster
deletion protection, and a replacement needs a new name if its final snapshot name already exists.

The three compute instances share Aurora's distributed storage; they are not three independently
writable databases. Regional replication, Serverless, autoscaling, and reader routing are outside
this module. See the [AWS availability boundary](../../../README.md#availability-boundary) and the
application durability work that remains before production use.

Sources: [Aurora availability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html),
[Aurora TLS](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraPostgreSQL.Security.html),
[Terraform Aurora instances](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/rds_cluster_instance).
