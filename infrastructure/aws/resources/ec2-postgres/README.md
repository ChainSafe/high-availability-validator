# PostgreSQL on caller-owned EC2 hosts

Configures **three PostgreSQL 17 nodes in three AZs**, coordinated by Patroni and a three-member
etcd cluster. The module creates their security group, an administrator secret container with a
root-only access/management policy, and one cloud-init object per node. It does not own EC2 instances,
network interfaces, AMIs, volumes, secret values, or the signer.

Host ownership stays in the deployment or a later host module. A dedicated database deployment and
a deployment with colocated signers can therefore use the same database configuration. The module
requires a prepared host image and runtime inputs; it is not a complete deployable installation.

```hcl
module "database" {
  source                   = "../resources/ec2-postgres"
  name                     = "signer-postgres"
  vpc_id                   = module.network.vpc_id
  client_security_group_id = aws_security_group.signers.id
  nodes = {
    a = { private_ip = "10.0.1.10", subnet_id = module.network.private_subnet_ids[0] }
    b = { private_ip = "10.0.2.10", subnet_id = module.network.private_subnet_ids[1] }
    c = { private_ip = "10.0.3.10", subnet_id = module.network.private_subnet_ids[2] }
  }
}
```

Reserve addresses through caller-owned ENIs or explicit private addresses before composing host
user data. Do not feed instance-computed addresses back into those instances' own user data.
Each host uses its matching `cloud_init` entry and attaches `security_group_id`. The module checks
three distinct AZs, VPC membership, and address/subnet membership; the caller must place the actual
hosts on those supplied addresses and subnets. All nodes belong to one region.

## Host contract

Use a prepared Amazon Linux 2023 image with the same software on all three nodes:

| Requirement | Fixed path or setting |
| --- | --- |
| PostgreSQL 17 server/client and `postgres` account | `/usr/bin/postgres`, `/usr/bin/psql`, `/usr/bin/createdb`; packaged `postgresql.service` |
| Patroni 4.1.5 with etcd3 and PostgreSQL driver dependencies | `/opt/patroni/bin/patroni` |
| etcd 3.6 | `/usr/local/bin/etcd` |
| Persistent encrypted EBS filesystem, mounted through reboot | `/var/lib/signer-postgres` |
| Working Linux watchdog, created through reboot | `/dev/watchdog`; resets the host when heartbeats stop |
| Node certificate, private key, and dedicated cluster CA certificate | `/etc/signer-postgres/tls/node.crt`, `node.key`, `ca.crt` |
| Runtime credentials, identical across members | Root-owned mode-0600 `/etc/signer-postgres/credentials.env` |
| Administrator SCRAM-SHA-256 verifier, identical across members | `/etc/signer-postgres/admin-password.scram`; set to postgres-owned mode 0400 at startup |

The image build, patching, watchdog setup, and volume lifecycle are deployment responsibilities.
The module sets watchdog device permissions, but does not supply a missing watchdog or kernel
driver. Each certificate must include the node's private IP and the eventual writer DNS name in
its SANs and support both client and server authentication. Restrict this CA's client certificates
to cluster administrators/nodes;
signer clients need the public CA certificate to verify the database, not a cluster client key.

The credentials file supplies only `PATRONI_REPLICATION_PASSWORD`, using systemd EnvironmentFile
syntax. Patroni uses local peer authentication for administration; startup rejects a nonempty
`PATRONI_SUPERUSER_PASSWORD`. Deliver runtime material outside Terraform: no password values,
verifiers, or private keys in Terraform inputs or rendered cloud-init.

Root provisioning generates the emergency `postgres` password, publishes it as a Secrets Manager
JSON value (`username`, `password`) at `admin_secret_arn`, and derives its SCRAM-SHA-256 verifier.
The deployment delivers only the verifier to all three nodes. Initial bootstrap installs that
verifier in PostgreSQL. The secret resource is initially empty; Terraform never creates a secret
version or reads a value. The ordinary secrets uploader cannot publish or update this administrator
secret. Hosts need no access to it. Replication credentials remain separate.

As with RDS and Aurora, the secret and its policy are root-managed. Non-root identities cannot read,
write, delete, replicate, or change access to this secret, even with an IAM administrator policy.
EC2 has no service exception. Terraform rejects non-root policy management, so runs managing this
module require root; see [administrator credentials](../../README.md#administrator-credentials).
This does not restrict host-root privileges or SQL administration. Local `postgres` administration
remains available; no remote administrator HBA rule is added. EC2 credential rotation must update
the database and secret together under root authorization; unlike RDS, it is not provided by the
AWS-managed database integration.

Mount the volume and deliver TLS/credentials **before** the module's `runcmd`. Merge the returned
`write_files` and `runcmd` arrays explicitly when composing cloud-init with signer setup; a plain
Terraform `merge` would replace arrays. After composing the object, render user data with
`"#cloud-config\n${yamlencode(local.host_cloud_init)}"`.

Bootstrap checks the mount and prerequisites, creates data directories without formatting the
disk, disables the standalone PostgreSQL service, and starts etcd and Patroni. Existing PostgreSQL
data must be version 17. After reboot the services also require the mount; the PostgreSQL service
checks TLS, credentials, and watchdog access. No secret contents are rendered into Terraform state.

## Cluster behavior

Patroni bootstraps the database `signer` once, elects a primary through etcd, and clones replicas.
Strict synchronous quorum mode requires acknowledgment from at least one standby and stops writes
when that requirement cannot be met. A required watchdog helps fence a host that loses leadership.
This is intended to survive one node/AZ loss after failover, subject to deployment and failure tests.
[Patroni replication](https://patroni.readthedocs.io/en/latest/replication_modes.html),
[watchdog behavior](https://patroni.readthedocs.io/en/latest/watchdog.html)

The deployment must create the non-superuser `signer` application role in database `signer` and
distribute its credentials. Only TLS/SCRAM application connections and replication connections
are admitted over TCP. Local administration uses the `postgres` OS account. Peer ports 2379, 2380,
5432, and 8008 are restricted to the cluster security group; application clients receive only 5432.
Additional host egress for secret retrieval or other bootstrap work belongs to the caller.

There is deliberately no static writer IP output. The later deployment must route SQL to the
current primary, using Patroni's authenticated HTTPS `/primary` health endpoint. Connecting to
an arbitrary node is not writer discovery. Signer/validator routing and surviving capacity also
need three-AZ coverage.

Terraform does not reconcile a running Patroni cluster's dynamic settings: `bootstrap.dcs` applies
only to initial creation. Subsequent changes require a reviewed Patroni configuration operation.
Automatic `pg_rewind` is disabled; stale-node rejoin and lost etcd-member replacement require an
explicit recovery procedure. Replication slots are capped at 2 GiB of retained WAL, so a sufficiently
lagged replica can need reseeding. Backups, certificate rotation, member replacement, capacity
monitoring, and failover exercises belong in the deployment before production use.
[Patroni configuration](https://patroni.readthedocs.io/en/latest/yaml_configuration.html),
[etcd member replacement](https://etcd.io/docs/v3.6/op-guide/runtime-configuration/)

Three healthy processes do not establish signer safety. The
[application durability issue and regional boundary](../../README.md#availability-boundary) still
apply. In particular, do not reset the quorum or promote a stale copy to bypass an outage.

## Bootstrap test

From this module's directory, run the isolated PostgreSQL integration test:

```sh
docker run --rm --network none --entrypoint bash \
  --mount "type=bind,source=$PWD,target=/module,readonly" \
  public.ecr.aws/docker/library/postgres:17.6 /module/tests/bootstrap.sh
```

It verifies installation of the administrator verifier, a SCRAM-authenticated login, creation of
the application database, and rejection of malformed verifier input. It uses disposable test
credentials and does not access AWS. A complete Patroni/etcd deployment still needs boot and
failover validation.
