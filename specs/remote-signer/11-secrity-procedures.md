# 11 — Security Procedures

Status: **design discussion**. Role separation is the intended model; enforcement and the first
deployment are being built incrementally. Backup and restoration implementation is deferred.
Sources checked 2026-11-23.

This document preserves the operational model discussed alongside the AWS Terraform work. It
extends [01 — Architecture](./01-architecture.md), [04 — Secrets](./04-secrets.md), and
[05a — AWS Nitro](./05a-tee-aws.md). It does not claim that the current implementation already
enforces every boundary below.

## Roles and authority

The secrets manager and DevOps are separate people with separate access. There is no additional
human "approval role": approving a security-sensitive change is part of the secrets manager's
responsibility. "Secrets uploader" means this same human role, not the AWS Secrets Manager service.

| Role | Intended responsibilities | Boundary |
| --- | --- | --- |
| Admin | Infrastructure provisioning, initial host/application deployment, teardown, and tightly controlled emergency administration | Initial deployment still requires the secrets manager's approved artifact; not used for routine software upgrades |
| Secrets manager / uploader | Prepare and upload encrypted secrets; approve trusted enclave measurements; request backups and authorize recovery changes | No host access, database login, or unilateral deployment/restore capability |
| DevOps | Perform subsequent approved software upgrades and their scoped status/health checks | No initial provisioning, validator keys, signer application password, or application plaintext; cannot independently approve new enclave code |
| Signer workload | Authenticate to the database, read/write signing state, sign approved requests, and encrypt/decrypt protected data inside the TEE | Application privileges only; no infrastructure administration or unrestricted database administration |
| Optional reader | Possible future access to selected plaintext through an authenticated enclave export endpoint | No direct general-purpose decryption role or private-key export is approved for the first deployment |

Operational database administration may expose ciphertext and metadata. Hiding application plaintext
requires authenticated encryption inside the TEE before database writes. RDS storage encryption is
transparent to database clients and is not protection against an authorized database administrator.
[AWS RDS encryption](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html)

Do not describe this confidentiality boundary as protection against all database modification.
Administrators may reset logins, change permissions, corrupt records, or restore stale state unless
separately constrained. The current [A5 assumption](./README.md#security-assumptions) trusts the
store administrator and excludes rollback. Removing that assumption remains an architectural issue;
see [03d — Storage Considerations](./03d-storage-considerations.md).

The uploader is trusted while preparing imported secrets: encryption cannot erase its prior knowledge
of a password or imported validator key. "Enclave-only" describes runtime recovery of published
secrets. A claim that nobody outside a TEE ever knew a key would require different key generation
and import procedures.

## Approving and deploying code

1. Build an immutable enclave artifact and record its provenance and expected measurements.
2. The secrets manager approves those exact measurements for the intended deployment.
3. Admin performs the first deployment of that approved artifact and configuration. DevOps performs
   subsequent upgrades using a separately scoped operation.
4. The enclave presents attestation when requesting key release. Unapproved code cannot recover
   the protected secrets.

Nitro measurements are derived from the enclave image, not merely a Git SHA or container tag.
The Nitro Hypervisor signs the runtime attestation document. KMS can encrypt its response to the
public key in that document, keeping the recovered secret inside the enclave.
[Nitro attestation](https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html),
[KMS recipient encryption](https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html)

Approvals must identify the artifact, deployment, and security-critical configuration, including the
network and authoritative database. Uploading a new bundle must not silently redirect existing
validator keys to an independent signing history. Do not activate whatever happens to be the latest
uploaded value without an authorized deployment step.

The secrets manager needs a constrained way to approve measurements, not unrestricted KMS policy
or grant editing. AWS warns that key administrators with those powers can grant themselves access.
DevOps must not be able to assume the secrets manager's identity or rewrite the approval mechanism.
Emergency administration and the policies protecting this mechanism need the same explicit review.
[AWS KMS key administration](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html)

Revoking an image's future KMS access does not erase secrets already loaded into a running enclave.
Image retirement and stopping obsolete deployments therefore need explicit procedures.

## First deployment and database credentials

### Manual provisioning and host configuration

Terraform owns cloud resources. Ansible is a separate, manually invoked configuration step;
Terraform must not execute Ansible through provisioners or an automatic association.

Admin owns initial infrastructure provisioning and the first host/application deployment. Bootstrap
may use the AWS infrastructure administrator role or account root. Subsequent software upgrades use
the dedicated DevOps role; additional maintenance operations require their own explicit scope.
This does not change the
root-only policy for database administrator secrets: an administrator role cannot retrieve them.
Bootstrap receives only the separately provisioned administrator verifier on PostgreSQL hosts.

Bootstrap can use privileged Systems Manager sessions to install and configure the hosts. That
general execution capability is not a maintenance permission. Maintenance roles must be limited
to reviewed operations and explicit target hosts, with no arbitrary shell/session access, role
passing, policy editing, or replacement of executable maintenance documents. An Ansible caller
identity check is an early error check, not an authorization boundary; IAM must enforce access even
when the caller bypasses the playbook. Versioned, fixed SSM documents are the initial mechanism for
such operations. Do not grant an update operation before its artifact and failover checks exist.

Ansible never receives validator keys, the signer's plaintext application password, or the emergency
administrator password. Operational TLS keys, replication credentials, and administrator verifiers
remain sensitive: deliver them separately, suppress task logging/diffs, and restrict controller and
transport storage. Enclave measurement approval remains with the secrets manager; deploying an
artifact remains a separate DevOps action.

[Ansible SSM transport](https://docs.ansible.com/projects/ansible/latest/collections/amazon/aws/aws_ssm_connection.html),
[SSM permissions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ssm.html)

The immediate scope is the first deployment. Keep an emergency database administrator password in
Secrets Manager. Both **the secret and its resource policy are root-managed** for every PostgreSQL
installation: RDS, Aurora, and EC2. This covers access, modification, deletion, and replication, not
only password retrieval. Keep this separate from the signer's application credential.

### Administrator authentication

RDS and Aurora retain AWS-generated administrator passwords and managed rotation. Terraform obtains
only the secret ARN and attaches a resource policy denying `secretsmanager:*` to non-root customer
identities. The exception matches `aws:PrincipalArn`. The condition is essential: a root ARN in the policy's
`Principal` field by itself delegates authority to the account, rather than limiting access to root.
[AWS password management](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html),
[AWS principal ARN condition](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-principalarn)

This explicit deny also covers batch retrieval, which requires `GetSecretValue` on each secret.
IAM users, DevOps roles, uploader roles, and host roles cannot retrieve or replace the emergency
password, move its version stages, delete/replicate the secret, or edit/remove its policy even if
another policy grants administrator access.
[AWS BatchGetSecretValue](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_BatchGetSecretValue.html)

RDS and Aurora have a limited service exception to retain managed rotation: the account's exact
`AWSServiceRoleForRDS` service-linked role can perform the listed metadata and rotation operations.
A second deny blocks every other action by that role, including password retrieval, policy changes,
deletion, and replication. This exception grants no new service permissions and applies to no human
or customer workload role. EC2 has no service exception.
[RDS service-linked role](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAM.ServiceLinkedRoles.html),
[RDS service permissions](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AmazonRDSServiceRolePolicy.html)

For EC2, Terraform creates an empty secret container with the same root-only customer boundary.
Root provisioning publishes the administrator password outside Terraform and supplies its SCRAM verifier for
database initialization. Hosts receive the verifier, not the password. Patroni uses local peer
authentication for administration: the kernel identifies the operating-system user over a local
connection. This trusts the corresponding host authority. Replication credentials are separate.
[PostgreSQL peer authentication](https://www.postgresql.org/docs/17/auth-peer.html)

Terraform rejects non-root management of the secret policy. Runs refreshing or managing these
combined database modules require root, including policy creation, updates, and teardown. For
deliberate teardown, Terraform removes the policy before deleting the database/secret. AWS validates
resource policies against caller lockout; do not create a non-root exception to bypass that check.
[AWS policy validation](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_ValidateResourcePolicy.html)

The ordinary secrets uploader cannot publish or update the EC2 administrator secret; its role still
handles separate application secrets and validator keys. Root-only Secrets Manager access does not
remove the SQL administrator identity or restrict RDS control-plane APIs or EC2 host-root access.
Those privileges require separate controls. Account-level listing and RDS APIs can expose metadata
such as the secret ARN. Creating a secret and attaching its policy are separate operations; unrelated
identities must not have secret access during that interval. Initial application-role provisioning
must not quietly give DevOps the emergency password to work around this boundary.

### Terraform's boundary

Terraform provisions resources and permissions and passes secret identifiers, approved versions,
and endpoints. Secret values are published separately and fetched by the component that needs them.
Do not put passwords, private keys, or password verifiers in Terraform variables, rendered user data,
provisioner command strings, or ordinary secret-value data sources.

`sensitive = true` redacts output but does not by itself prevent storage in state. Terraform has
ephemeral and write-only mechanisms, but these do not make a DevOps-controlled process an enclave.
The preferred design keeps signer plaintext out of Terraform altogether.
[Terraform sensitive data](https://developer.hashicorp.com/terraform/language/manage-sensitive-data)

### SSM and secret publication: proposal for discussion

SSM Parameter Store calls encrypted values `SecureString`; `SecretString` is a field in the separate
AWS Secrets Manager API. SSM can separate a publisher's write/encrypt permission from a consumer's
read/decrypt permission using a customer-managed key and scoped access.
[SSM encryption](https://docs.aws.amazon.com/systems-manager/latest/userguide/secure-string-parameter-kms-encryption.html),
[Secrets Manager PutSecretValue](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_PutSecretValue.html)

Ordinary SSM `GetParameter` with `WithDecryption=true` returns plaintext to its authorized caller.
Granting this capability to an EC2 instance role does not make the value enclave-only. The parent
host can use that role too. Signer secrets require attestation-bound key release.
[SSM GetParameter](https://docs.aws.amazon.com/systems-manager/latest/APIReference/API_GetParameter.html)

One possible SSM path for a small signer credential is a **standard-tier** `SecureString`: fetch
ciphertext without decryption, then call KMS inside the enclave with recipient attestation and the
matching `PARAMETER_ARN` encryption context. This combines documented APIs; the integration has not
been implemented or tested here. Standard values are limited to 4 KiB. Advanced parameters use an
AWS Encryption SDK envelope and cannot use that same direct-ciphertext procedure.
[SSM cryptography](https://docs.aws.amazon.com/systems-manager/latest/userguide/secure-string-parameter-kms-encryption.html),
[KMS Decrypt](https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html)

Alternatively, retain the [existing encrypted bundle design](./04-secrets.md) for the signer password
and validator keys, with SSM reserved for database operational secrets and initialization material.
Large validator-key sets belong in encrypted bundles rather than individual small parameters.
Select one delivery path before implementation; do not introduce interchangeable deployment modes.

### Installing the signer's database account without disclosing its password

A proposed initialization flow is:

1. The secrets uploader generates a strong random application password on its trusted provisioning
   machine and derives a PostgreSQL SCRAM-SHA-256 verifier.
2. It publishes the actual password through the enclave-protected delivery path and publishes the
   matching verifier separately for database initialization. Bind both to the same approved release.
3. Admin runs the initialization operation during first deployment using administrator authentication. It creates
   the application role with the verifier and grants only the required table privileges.
4. The enclave obtains the actual password and connects using SCRAM over TLS, verifying the database
   certificate and hostname. The steady-state signer receives no database administrator authority.

PostgreSQL accepts an already formatted SCRAM verifier in `CREATE ROLE ... PASSWORD` and stores it
without needing the original password. Treat the verifier as sensitive authentication material,
including in SQL logs; it is not a public configuration value. This flow still needs implementation
and end-to-end validation for each backend.
[PostgreSQL CREATE ROLE](https://www.postgresql.org/docs/17/sql-createrole.html),
[PostgreSQL password authentication](https://www.postgresql.org/docs/17/auth-password.html)

A database administrator can still replace the verifier or change privileges. This proposal avoids
handing DevOps the original application password; it does not make the database administrator unable
to modify signing state. Likewise, using the parent instance's IAM credentials for the signer would
not establish an enclave-only database identity.

## Backup and restoration: preserved, implementation deferred

The intended separation also applies to recovery:

| Operation | Secrets manager | DevOps |
| --- | --- | --- |
| Create an encrypted backup | Requests the backup | Executes the backup operation |
| Restore state | Authorizes the specific backup and destination | Performs the restore |
| Resume signing after recovery | Participates in authorizing recovery | Activates the recovered deployment after safety checks |

Backup creation copies state; restoration changes the history a signer sees. Requesting a backup
does not imply permission to receive decrypted contents. Scheduled encrypted backups may eventually
be appropriate, but their workflow has not been selected. Deferring this work does not require
disabling existing managed-database backup retention.

Two-person authorization is necessary for the intended process but does not prove a restore is safe.
A valid, encrypted backup can predate signatures that have already escaped. Restoring it can erase
the information needed to reject conflicting requests. Ethereum slashing protection requires
respecting prior signing history.
[EIP-3076](https://eips.ethereum.org/EIPS/eip-3076)

Restoring bytes and resuming signing must be separate operations. Before resuming, recovery must
exclude competing signing authorities and establish protection covering all previous signing, or
enforce a conservatively safe recovery restriction. A hash or sequence number restored from the same
backup does not establish freshness. If safety cannot be established, signing remains stopped.

The recovery protocol, independent freshness evidence, restore permissions, key retirement, and
recovery exercises are deferred. First deployment must not quietly treat a missing database as
permission to start fresh with validator keys that have previously signed elsewhere.

## Reader and export boundary

Do not add a general-purpose plaintext reader for the first deployment. A future authenticated TEE
endpoint may export explicitly authorized application data or slashing history with bounded scope
and audit records. It must not export validator private keys, database passwords, or data-encryption
keys. Anyone who obtains a validator private key can sign elsewhere regardless of SQL permissions.

An export used for migration must account for completeness and concurrent signing. The optional,
asynchronous history log is not automatically sufficient evidence for safe recovery. Export and
recovery design remain deferred with the backup/restore work.
