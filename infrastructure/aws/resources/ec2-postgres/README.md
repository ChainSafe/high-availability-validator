# PostgreSQL on caller-owned EC2 hosts

Installs and configures **three PostgreSQL 17 nodes in three AZs**, coordinated by Patroni and a
three-member etcd cluster. The module creates their security group, an administrator secret container with a
root-only access/management policy, and one cloud-init object per node. It does not own EC2 instances,
network interfaces, AMIs, volumes, secret values, or the signer.

Host ownership stays in the deployment or a later host module. A dedicated database deployment and
a deployment with colocated signers can therefore use the same database configuration. The module
installs the database software on standard Amazon Linux 2023 hosts. The deployment supplies the
hosts, mounted disks, and runtime credentials/certificates.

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

Use the same standard Amazon Linux 2023 AMI and repository release on all three nodes, with either
`x86_64` or `aarch64` CPUs. The module installs:

| Software/setup | Fixed version or behavior |
| --- | --- |
| PostgreSQL server/client and `postgres` account | `postgresql17-server` / `postgresql17` from the AMI's versioned AWS repository |
| Python runtime and Patroni | Python 3.11 virtual environment at `/opt/patroni`; Patroni 4.1.5 with `etcd3` and `psycopg3` dependencies |
| etcd and etcdctl | Official 3.6.16 release binaries, verified against pinned SHA-256 digests for each architecture |
| Watchdog | Load `softdog`, persist module options and device permissions across reboot; require `/dev/watchdog` |
| Service setup | Persistent data directories, restrictive file permissions, and enabled etcd/Patroni systemd services; mask standalone PostgreSQL |

The AMI's repository must include PostgreSQL 17 (AL2023.7 or newer). The installer keeps that
repository version and installs only missing RPMs. It does not perform a general system update.
Patroni's version is pinned; its Python dependencies are resolved on first installation and checked
on reruns. Those transitive dependencies are not a fully locked image build. Software patching
requires a separate, planned rolling operation.
[AWS repository versioning](https://docs.aws.amazon.com/linux/al2023/ug/deterministic-upgrades.html),
[Patroni installation](https://patroni.readthedocs.io/en/latest/installation.html),
[etcd release](https://github.com/etcd-io/etcd/releases/tag/v3.6.16)

The deployment supplies these inputs before startup:

| Requirement | Fixed path or setting |
| --- | --- |
| Persistent encrypted EBS filesystem, mounted through reboot | `/var/lib/signer-postgres` |
| Node certificate, private key, and dedicated cluster CA certificate | `/etc/signer-postgres/tls/node.crt`, `node.key`, `ca.crt` |
| Runtime credentials, identical across members | Root-owned mode-0600 `/etc/signer-postgres/credentials.env` |
| Administrator SCRAM-SHA-256 verifier, identical across members | `/etc/signer-postgres/admin-password.scram`; set to postgres-owned mode 0400 at startup |

The module loads the standard AL2023 kernel's software watchdog and refuses startup if the device
is unavailable. Do not share that watchdog with another service or load it in a testing mode that
suppresses reboot. A software watchdog cannot cover every kernel/hypervisor failure; fencing must
still be tested on the selected hosts.
[Patroni watchdog](https://patroni.readthedocs.io/en/latest/watchdog.html),
[Linux watchdog limitations](https://github.com/torvalds/linux/blob/master/drivers/watchdog/Kconfig)

Each certificate must include the node's private IP and the eventual writer DNS name in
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
`user_data_base64 = base64gzip("#cloud-config\n${yamlencode(local.host_cloud_init)}")` on the EC2
resource. Compression keeps the bundled scripts within EC2's 16 KiB user-data limit; check that
limit again after composing any additional signer setup.
[EC2 user-data limits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html),
[cloud-init formats](https://docs.cloud-init.io/en/latest/explanation/format/index.html)

Bootstrap installs dependencies, checks the mount and prerequisites, creates data directories without
formatting the disk, and starts etcd and Patroni. Existing PostgreSQL data must be version 17. After
reboot the services also require the mount; the PostgreSQL service checks TLS, credentials, and
watchdog access. No secret contents are rendered into Terraform state.

## Safe reruns

Run `sudo /usr/local/libexec/start-signer-postgres` to retry bootstrap on a configured host.
Installation and host setup take locks so concurrent retries are serialized. A successful rerun
does not download packages, rebuild a healthy Python environment, reset either data directory,
rewrite the node configurations, or restart active services. It rechecks prerequisites and file
permissions and starts services only when inactive. An interrupted dependency install can be
retried; Python dependency repair is refused while Patroni is active. A different installed
PostgreSQL major version, Patroni version, or etcd version requires an explicit migration/upgrade.
An already-running standalone PostgreSQL service is never stopped or adopted automatically.

Patroni owns initialization and replica cloning. The initial database hook also tolerates reruns:
it creates `signer` only if absent and installs the administrator verifier only if the administrator
has no password yet. It preserves existing rows and credentials, including after partial completion.
Rerunning bootstrap is not a password rotation, restore, node replacement, or configuration rollout.
Cloud-init normally runs the bootstrap once per instance; reapplying Terraform does not execute it
on a running host. Configuration and software changes need a deliberate rolling deployment.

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
Additional host egress belongs to the caller. Initial installation needs HTTPS access to the Amazon
Linux repository, PyPI (`pypi.org` and `files.pythonhosted.org`), and GitHub release downloads
(including their redirect hosts), plus any runtime secret/certificate delivery endpoints.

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

## Bootstrap tests

From this module's directory, test real dependency installation on Amazon Linux 2023:

```sh
docker run --rm --entrypoint bash \
  --mount "type=bind,source=$PWD,target=/module,readonly" \
  public.ecr.aws/amazonlinux/amazonlinux:2023 /module/tests/install.sh
```

This needs package-download network access. It verifies partial-install recovery, concurrent
reruns without new downloads, incompatible-version rejection, preservation of existing state,
and no restart of active services. Systemd, mounts, udev, and the watchdog are simulated at the host
boundary; this test never loads a watchdog into Docker.

Run the isolated PostgreSQL integration test:

```sh
docker run --rm --network none --entrypoint bash \
  --mount "type=bind,source=$PWD,target=/module,readonly" \
  public.ecr.aws/docker/library/postgres:17.6 /module/tests/bootstrap.sh
```

It verifies installation of the administrator verifier, a SCRAM-authenticated login, creation and
safe reruns of the application database hook, and rejection of malformed verifier input. It uses
disposable test credentials and does not access AWS. A complete Patroni/etcd deployment still needs boot and
failover validation.
