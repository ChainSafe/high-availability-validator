# Single colocated PostgreSQL signer

One disposable `m7g.xlarge` in `us-east-2a`, intended to colocate PostgreSQL and the signer. This
phase provisions infrastructure and bootstraps PostgreSQL plus Nitro prerequisites. It does not yet
run the signer application, launch an EIF/forwarder, or exercise enclave key release. Application
work is described in the [separate-branch prompt](./APPLICATION-HANDOFF.md).

| Entry point | Current scope |
| --- | --- |
| [admin](./admin/README.md) | Create resources, prepare database runtime material, manually bootstrap, check readiness, and clean up |
| [secrets-uploader](./secrets-uploader/README.md) | Application publication/approval contract for the integration branch |
| [devops](./devops/README.md) | Subsequent approved software upgrade contract; no initial deployment |

The deployment creates its own VPC, subnet, internet gateway, route, security group, public Elastic
IP, EC2 instance/profile, encrypted 100 GiB gp3 database disk, temporary Ansible transfer bucket,
and root-only empty database administrator secret. An Elastic IP enables outbound HTTPS without a
NAT gateway or second host. The security group has **no inbound rules**; administration uses SSM.
PostgreSQL is reachable locally on the host's private IP or Unix socket. No public database or
signer API is exposed. Public IPv4, EC2, EBS, and Secrets Manager charges apply while retained.
[AWS Elastic IP behavior](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/elastic-ip-addresses-eip.html)

Bootstrap reuses the shared EC2 module and Ansible host/PostgreSQL/signer roles. PostgreSQL runs
under Patroni with a one-member etcd service and the same TLS/watchdog setup as the HA role. Only
this explicit test entry point disables synchronous replica coordination: there is no standby to
acknowledge a commit. Local `fsync`, full-page writes, and synchronous commits remain enabled.
The production PostgreSQL Terraform module and production bootstrap still require three AZs/hosts.
[Patroni replication modes](https://patroni.readthedocs.io/en/latest/replication_modes.html)

This is not an HA test or a production validator installation. Use fresh disposable data only.
The deployment owns a disposable data disk instead of requesting the EC2 module's protected disk;
destroy removes the database volume and transfer bucket, releases the Elastic IP, and permanently
deletes the test administrator secret with no recovery window. The normal production retention
defaults remain in place. Root-only secret access still applies during creation and teardown.

Setup and cleanup are separate explicit commands; Terraform never invokes Ansible. The first
application deployment belongs to admin after the secrets uploader approves the artifact. DevOps
performs later upgrades. No application secret publication or upgrade permissions are granted by
this infrastructure-only phase.

Renamed from `test-signer`. Existing resource addresses, default resource name, inventory node
name, and certificate paths remain stable. If you already applied the old folder, move its ignored
Terraform state, inventory, and runtime directory here; do not create another state for those resources.
Regenerate the inventory with `terraform output -json ansible_inventory` after applying the rename.
