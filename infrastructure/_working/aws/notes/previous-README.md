# AWS

Infrastructure follow-ups are tracked in the repository [TODO](../../TODO.md#aws-infrastructure).

Every live cloud resource creation and deletion must be appended to the committed
[resource lifecycle log](../_working/aws/records/RESOURCE-LOG.md), including partial failures and resources managed by
Terraform. Apply saved create/destroy plans through `log-terraform.py` from the deployment's admin
directory, then review and commit the log before continuing. Record manually published images too.
Keep creation entries after deletion and clean up disposable test installations promptly.

Deployment state lives in the persistent [Terraform state bucket](bootstrap/terraform-state/README.md)
with versioning, encryption and native S3 locking. Account details are supplied through ignored
Terraform variable/backend files; see [publication and private configuration](../_working/aws/notes/PUBLICATION.md).
Each installation has a unique state key. Migrate existing local state before planning against the new backend; do not
initialize empty state for existing infrastructure. The state bucket remains after test cleanup.

Production database modules use **one region, three instances, and three Availability Zones**.
The initial deployment region is `us-east-2`; the calling deployment configures the AWS provider.
There are no single-node or cross-region topology switches in those modules. The separate
[single-colocated-postgres-signer deployment](./deployments/single-colocated-postgres-signer/README.md) prepares one disposable colocated host.

```text
aws/
  resources/
    postgres/
      rds-postgres/
      aurora-postgres/
      ec2-postgres/
    ec2/
    host-maintenance/
    dynamodb/
    kms-key-release/
    test-network/
  ansible/
    roles/host/
    roles/postgres/
    roles/signer/
  deployments/
    single-file-signer/
    single-dynamodb-signer/
    ha-dynamodb-signer/
    single-colocated-postgres-signer/
      admin/
      secrets-uploader/
      devops/
```

| Module                                                            | What it provides                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [rds-postgres](modules/postgres/rds-postgres/README.md)       | RDS Multi-AZ PostgreSQL cluster, with three AWS-managed instances                     |
| [aurora-postgres](modules/postgres/aurora-postgres/README.md) | Aurora PostgreSQL cluster and three instances with explicit AZ placement              |
| [ec2-postgres](modules/postgres/ec2-postgres/README.md)       | Three-AZ topology checks, database network access, and root-only administrator secret |
| [ec2](modules/ec2/README.md)                                  | One private enclave-capable host and optional retained encrypted data disk            |
| [dynamodb](modules/dynamodb/README.md)                        | Two protected regional tables and a dedicated bundle-only store user                  |
| [kms-key-release](modules/kms-key-release/README.md)          | RSA-4096 bundle key with image and parent-role attestation conditions                 |
| [test-network](modules/test-network/README.md)                | One/three-AZ test networking and private SSM transfer bucket                          |
| [host-maintenance](modules/host-maintenance/README.md)        | Dedicated maintenance role limited to a fixed service-status operation                |

Deployment types live under [deployments/](./deployments/README.md). Each installed deployment owns
its provider configuration, Terraform state, provider lock file, network, and composition through
`admin/`. Admin performs initial deployment and teardown; the secrets uploader approves application
material, and DevOps performs subsequent approved software upgrades. Resource modules receive network
dependencies explicitly. Single-file and host-trusted HA DynamoDB recipes include application
deployment and live simulations. Nitro application integration remains separate. Production
deployment recipes will follow as they are implemented.

## Manual host configuration

Terraform only provisions resources. Run [Ansible](./ansible/README.md) manually afterwards. Bootstrap
may use the infrastructure admin role or root; routine operations use separate restricted roles.
Host, PostgreSQL, and signer preparation are separate Ansible roles. Colocation applies both workload
roles to the same hosts. The signer role currently prepares Nitro/allocator prerequisites only.

The maintenance role initially grants status only. It has no arbitrary session, update, secret, or
policy-edit access. Software updates require their own reviewed operation and failover checks.

## Administrator credentials

All three modules expose `admin_secret_arn` with root-only customer access to the secret and its
resource policy. An explicit deny of `secretsmanager:*` blocks IAM users, assumed roles, and other
accounts from retrieving or changing values, moving version stages, deleting or replicating the
secret, or reading/replacing/deleting its policy. An identity-level administrator grant cannot
override it. The exception matches the caller's `aws:PrincipalArn`, not an account-level Principal.
Batch retrieval also requires `GetSecretValue` for each secret, so it cannot bypass the restriction.
[AWS root principal condition](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-principalarn),
[batch authorization](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_BatchGetSecretValue.html)

RDS and Aurora retain AWS-generated passwords and managed rotation. Only the account's exact
`AWSServiceRoleForRDS` service-linked role is exempted for a fixed set of secret metadata and
rotation operations. A second deny blocks every other action by that role, including password
retrieval, policy changes, deletion, and replication. This grants no new service permissions.
EC2 has no service exception: root populates its empty secret container outside Terraform. Hosts
receive the matching SCRAM verifier and use local peer authentication for routine administration.
[RDS service permissions](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AmazonRDSServiceRolePolicy.html)

Terraform rejects a non-root caller for management of these policies. Runs that refresh, apply,
change, or destroy these combined modules therefore require the account root identity. Terraform
does not require the password value. For deliberate teardown, Terraform removes the policy before
deleting the database/secret, allowing RDS to clean up its managed secret after root removes the
protection. Secret creation and policy attachment are separate AWS operations; unrelated identities
must not receive secret permissions during that interval.

These are Secrets Manager controls. They do not restrict RDS control-plane APIs or EC2 host-root
access, so those identities' database reset and lifecycle permissions remain separate concerns.
Account-level listing and RDS APIs may still expose secret metadata such as its ARN. Live secret
authorization and managed rotation checks are required before production use.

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

Use Terraform 1.10 or newer for deployment roots and AWS provider 6.73.x. KMS provisioning also uses the external
provider 2.x and Python 3 for the public PCR3 calculation. In each resource module run:

```sh
terraform init -backend=false
terraform validate
terraform test
```

Run `terraform fmt -check -recursive infrastructure` from the repository root.
Managed-resource tests use Terraform's mock AWS provider and do not provision infrastructure.
Live plans, regional instance/version availability, deployment boot, and failover exercises remain
necessary before a production rollout. These modules do not establish a measured availability SLA.
