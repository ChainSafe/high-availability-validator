# PostgreSQL infrastructure for caller-owned EC2 hosts

Creates the security group and root-managed administrator-secret container for exactly three
PostgreSQL hosts in three AZs. Host creation belongs to the separate [ec2 module](../../ec2/README.md).
Installation and runtime configuration belong to the manual [Ansible roles](../../../ansible/README.md).
Terraform does not run Ansible or render software scripts into user data.

```hcl
module "database" {
  source                   = "../../modules/postgres/ec2-postgres"
  name                     = "signer-postgres"
  vpc_id                   = module.network.vpc_id
  client_security_group_id = aws_security_group.signers.id
  nodes = {
    postgres-a = { private_ip = "10.0.1.10", subnet_id = module.network.private_subnet_ids[0] }
    postgres-b = { private_ip = "10.0.2.10", subnet_id = module.network.private_subnet_ids[1] }
    postgres-c = { private_ip = "10.0.3.10", subnet_id = module.network.private_subnet_ids[2] }
  }
}
```

Node-map keys are stable host names. Pass the same reserved IP/subnet values into the EC2 modules
and use the same names in inventory. This avoids a dependency cycle between instances and their
own database security group. The module validates three AZs, common VPC membership, and IP/subnet
membership. It opens application TCP 5432 only from the client security group; peer ports 2379,
2380, 5432, and 8008 are limited to cluster members. Additional bootstrap HTTPS egress is owned by
the deployment.

The `ansible_vars` output contains the PostgreSQL cluster name. The former `cloud_init` output is
removed: export a deployment inventory from EC2 host outputs and explicitly invoke `bootstrap.yml`.
The Ansible PostgreSQL role owns the installer, service definitions, and etcd/Patroni templates.
It retains PostgreSQL 17, Patroni 4.1.5, etcd 3.6.16, mutual TLS, peer-authenticated local administration,
strict synchronous quorum replication, and a required watchdog.

Account root provisions the emergency password separately at `admin_secret_arn`. Both the secret
and its policy remain root-only; hosts and Ansible receive only its SCRAM verifier. The secret is
initially empty; Terraform never reads/writes its value. Terraform runs managing this module require
root because of the secret policy precondition. See [administrator credentials](../../../README.md#administrator-credentials).
The ordinary secrets uploader cannot publish this administrator secret.

The deployment supplies encrypted persistent disks, operational TLS/replication material, and a
writer routing endpoint. Ansible prepares the disk safely, then installs and configures the cluster.
The signer application role and enclave-protected credential delivery are separate application work.
There is no static writer IP: a deployment must route to the current primary using Patroni's
mutually authenticated HTTPS health endpoint.

Bootstrap is for initial creation and safe retries. It does not perform rolling upgrades, dynamic
Patroni configuration updates, credential rotation, stale-node recovery, or backups/restoration.
Automatic `pg_rewind` remains disabled. WAL retention is capped at 2 GiB per replication slot, so
lagged replicas can need reseeding. Do not reset quorum or promote stale state to bypass an outage.
Three nodes do not establish signer safety; the [durability and regional boundary](../../../README.md#availability-boundary)
still applies.

Run `terraform init -backend=false`, `terraform validate`, and `terraform test` here. Terraform tests
cover topology, network scope, and root-only administrator-secret management. Ansible renders and
tests the software configuration; its PostgreSQL helper tests preserve the earlier installation and
retry checks. Live boot, SSM authorization, reattachment, and failover validation remain necessary.
