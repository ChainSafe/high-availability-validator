# Manual AWS host configuration

Terraform provisions AWS resources. Run Ansible explicitly afterwards; Terraform never invokes
these playbooks. Keep deployment inventories alongside their deployment configuration and out of
version control when they contain operational locations. Inventory contains IDs and endpoints,
never passwords, private keys, or SCRAM verifiers.

Admin owns initial infrastructure and application deployment. DevOps performs later approved software
upgrades. The explicit [single-host test](../deployments/single-colocated-postgres-signer/README.md) has its own bootstrap
entry point and reuses these roles; the `playbooks/bootstrap.yml` here continues to enforce three hosts/AZs.

| Step | Identity | Authority |
| --- | --- | --- |
| Terraform host provisioning | Infrastructure administrator | EC2, storage, IAM and network resources |
| Terraform administrator-secret management/publication | Account root | Existing root-only secret and policy boundary |
| `playbooks/bootstrap.yml` | Explicit infrastructure admin role or the same account's root | Privileged SSM sessions for initial configuration |
| `playbooks/maintenance-status.yml` | Dedicated maintenance role | Only the fixed SSM status document on listed instances |
| Software updates | A separately authorized operational role | Must have a reviewed operation and rollout checks before access is granted |

Bootstrap uses a caller identity preflight, but IAM is the security boundary. The maintenance role
has neither arbitrary sessions nor arbitrary shell documents, IAM changes, secret reads, or KMS
decryption. Changing a playbook cannot turn that role into an administrator. See
[host-maintenance](../modules/host-maintenance/README.md) and the
[security procedures](../../../specs/remote-signer/11-secrity-procedures.md).
No software-update or restore permission is granted by the initial status-only maintenance module.

## Prepare the controller and transport

Use Python 3.11+, AWS CLI v2, the AWS Session Manager plugin, and credentials for the intended role.
From this directory:

```sh
python3.11 -m venv /tmp/remote-signer-ansible-venv
/tmp/remote-signer-ansible-venv/bin/pip install -r requirements.txt
/tmp/remote-signer-ansible-venv/bin/ansible-galaxy collection install -r requirements.yml -p collections
```

Activate that environment before invoking playbooks or the simulation host suite, so the controller
uses its Ansible and boto3/botocore dependencies: `source /tmp/remote-signer-ansible-venv/bin/activate`.
On macOS, Ansible's forked AWS worker can abort before connecting. Set
`export OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES` for the Ansible invocation as described in the
[Ansible controller FAQ](https://docs.ansible.com/projects/ansible/latest/reference_appendices/faq.html#running-on-macos-as-a-control-node).

SSM bootstrap needs SSM Agent running on each standard AL2023 host, outbound HTTPS to SSM/S3,
and a dedicated private S3 transfer bucket. The controller needs session access plus
ListBucket/GetBucketLocation/GetObject/PutObject/DeleteObject on that bucket; the host uses presigned
URLs. Block public access, enforce TLS and encryption, and restrict bucket access to bootstrap
administrators. Disable bucket versioning for this temporary transfer bucket and expire abandoned
objects: interrupted transfers can leave sensitive module arguments/files, even with `no_log`.
Do not use the validator-secret bundle bucket for transfers.
[Ansible SSM requirements and transfer behavior](https://docs.ansible.com/projects/ansible/latest/collections/amazon/aws/aws_ssm_connection.html)

These bucket/network resources belong to the deployment; the resource modules do not create an
implicit public bootstrap path. The host's SSM transport role is not operator authorization.

## Compose an inventory

Use stable node names as inventory keys. Assign exactly three distinct hosts in three distinct AZs
to each enabled workload group. Colocated hosts belong to both `postgres` and `signers`; dedicated
groups can use separate hosts. The `ec2` module exports each host's `ansible_host` object.

A deployment can export this non-secret object:

```hcl
output "ansible_inventory" {
  value = {
    all = {
      vars = merge(module.database.ansible_vars, {
        bootstrap_admin_role_arn      = var.bootstrap_admin_role_arn
        ansible_aws_ssm_bucket_name   = var.bootstrap_transfer_bucket
        ansible_aws_ssm_bucket_sse_mode = "AES256"
        runtime_directory            = var.local_runtime_directory
        maintenance_role_arn         = module.maintenance.role_arn
        maintenance_document_name    = module.maintenance.status_document_name
        maintenance_document_sha256  = module.maintenance.status_document_sha256
      })
      children = {
        managed_hosts = {
          children = {
            postgres = { hosts = { for name, host in module.host : name => host.ansible_host } }
            signers  = { hosts = { for name, host in module.host : name => {} } }
          }
        }
      }
    }
  }
}
```

Export manually with `terraform output -json ansible_inventory > inventory.json`, then pass that
file explicitly to Ansible. `tests/inventory.yml` illustrates the topology with dummy instance IDs;
it is not a deployable inventory. There is no discovery of all instances in an AWS account.

## Bootstrap

Before the first PostgreSQL bootstrap, account root must publish its emergency administrator password
to the root-only secret and generate its SCRAM verifier. That password never enters Ansible.
A trusted operator prepares these files on the controller, outside the repository:

```text
<runtime_directory>/<node-name>/
  credentials.env          # only PATRONI_REPLICATION_PASSWORD, same across the cluster
  admin-password.scram     # matching administrator verifier, not the plaintext password
  tls/ca.crt
  tls/node.crt
  tls/node.key
```

Each node certificate must cover its private IP and writer DNS name and support client/server
authentication. The CA is dedicated to cluster control traffic. No validator key or plaintext signer
application password belongs in this directory. Runtime files are copied with logging/diffs disabled;
existing runtime files are preserved, so bootstrap is not credential or certificate rotation.

```sh
AWS_PROFILE=infrastructure-admin /tmp/remote-signer-ansible-venv/bin/ansible-playbook -i inventory.json playbooks/bootstrap.yml
```

The roles execute in this order:

1. `host` identifies the optional EBS data disk by its NVMe volume serial, rejects root/partitioned/
   differently mounted disks and existing non-XFS signatures, formats only a blank disk, and mounts
   it by filesystem UUID. A lock serializes formatting attempts. Existing filesystem contents survive.
2. `postgres` installs the pinned PostgreSQL 17/Patroni 4.1.5/etcd 3.6.16 stack, renders mutual-TLS
   coordination, provisions runtime files, loads the required watchdog, and starts inactive services.
   The tested installation helpers are owned by this role, not embedded in Terraform state/user data.
   PostgreSQL patches follow the selected AMI repository; Patroni's transitive Python dependencies
   are resolved at installation and are not a fully locked image build.
3. `signer` prepares Nitro CLI and the allocator at two cores/4 GiB. It does not yet install the
   forwarder, launch an EIF, or grant KMS key release; that separate application deployment needs the
   approved artifact and attestation policy. A running allocator is not resized by bootstrap.

Do not serialize initial PostgreSQL bootstrap one host at a time: the etcd quorum must start together.
Normal reruns preserve data, credentials, installed versions, and active services. PostgreSQL config
changes are rejected rather than silently applying a live rollout. Software patches, dynamic Patroni
settings, node replacement, certificate rotation, and recovery need their own reviewed procedures.
`--check` is a partial preview on an already prepared host; it cannot predict first-install runtime
or filesystem discovery. It never formats disks.

## Maintenance

Assume the exact role created by `host-maintenance` using your usual AWS profile or STS workflow,
then invoke the playbook manually:

```sh
AWS_PROFILE=host-maintenance /tmp/remote-signer-ansible-venv/bin/ansible-playbook -i inventory.json playbooks/maintenance-status.yml
```

It sends the content-hashed, parameter-free status document to explicit instance IDs and polls the
result. It does not establish an Ansible shell session. Status contains service state only.
The maintenance role does not approve enclave measurements or acquire bootstrap authority.

## Local validation

```sh
ansible-playbook -i tests/inventory.yml playbooks/bootstrap.yml --syntax-check
ansible-playbook -i tests/inventory.yml playbooks/maintenance-status.yml --syntax-check
ansible-playbook -i tests/inventory.yml tests/configuration.yml
python3 -m unittest discover -s tests -v
```

The tests use fake AWS identity responses and simulated disks. They never call AWS.
Database helper tests are in `roles/postgres/tests`; see that role's test instructions.
Live SSM access/denial, Nitro allocator boot, EBS reattachment, and three-AZ failover still need
validation before production. No cloud resources have been deployed by this change.
