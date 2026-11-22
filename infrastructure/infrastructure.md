# Remote signer infrastructure design

Status: draft design and locally checked infrastructure scaffold. No live cloud services have been used. This document records the operator decisions behind the Terraform and the remaining requirements before an HSE deployment can sign with real validator keys.

## Scope and priorities

AWS is first, Azure second, GCP third. Modules are grouped by application object, then platform, so deployments can place different objects with different providers. The new-VPC example is single-account and single-region; cross-cloud networking, identity federation and continuity guarantees are separate integration work.

```
infrastructure/
  slashing-protection/
    history-store/aws/{dynamodb,s3}/
    slashing-store/aws/{dynamodb,s3}/
    shared-store/aws/postgres/
  secret-storage/aws/{secrets-manager,ssm}/
  kms/aws/{bundle,storage}/
  iam/aws/{operators,publisher,deployment,host,store}/
  host/aws/{ec2,postgres-cluster}/
  network/aws/vpc/
  examples/aws/{bootstrap,foundation,hosts,postgres-cluster}/
```

Both stores support S3, DynamoDB and PostgreSQL. They can select different backends. If both select PostgreSQL, the example provisions one database with separate logical tables. Never allow multiple independent authoritative slashing stores for the same active validator set.

The security design targets a TEE high-security environment (HSE), initially AWS Nitro Enclaves. Compromise of either everyday operator identity should permit at most disruption, not plaintext key recovery or slashing through unsafe history/configuration. Missing duties and denial of service are lower priority than secret theft and slashable signatures. Trusted-host mode receives best-effort isolation, but an operator controlling that host can use its credentials and memory; it does not meet the HSE objective.

## PostgreSQL placement options

Keep managed RDS, split EC2 signer/database hosts and shared EC2 signer/database hosts available as
separate deployment choices. The [AWS deployment specification](../specs/remote-signer/11-aws-deployment.md)
defines the failure matrix, operational choices, enclave restart behavior and pending decisions.
The initial basic test selects shared placement on three hosts and accepts trusted host administration.
Stronger administrator isolation is deferred. Shared hosts explicitly trust parent administrators for database integrity and therefore do not satisfy
the stronger HSE operator-compromise objective above. Split hosts only improve that boundary if
database administration and access remain separate. Neither option protects against an administrator
who controls both tiers.

## Identities and CRUD authority

The two everyday identities are **secrets publisher** and **DevOps**. These are different tasks, not two approvals of the same task. The publisher authorizes a release; DevOps deploys it. Neither may edit the protected IAM/KMS policies, role trust, or grant itself additional roles.

The publisher is also the offline key custodian as a person, but its online AWS identity is not that offline custody. Validator keys/mnemonics are generated and retained in a secured offline environment. The publisher transfers ciphertext onto an online machine. Compromise of online credentials must not expose the offline originals.

| Object/operation | Secrets publisher | DevOps | Measured application / protected service |
| --- | --- | --- | --- |
| Encrypted secret values | Create versions, read ciphertext, update, delete/restore | No direct access | Read and decrypt authorized objects |
| Approved release measurement | Set/remove only the designated approval tag on named release keys | Read deployment metadata; cannot approve | Supply hardware attestation matching approval |
| Secret plaintext | No online access | No HSE access | Only inside the approved enclave |
| Host deployment and lifecycle | None | Create, replace, start, stop, maintain scoped hosts | Run approved code |
| Slashing/history records | No operational data access | No writes; optional separately scoped read-only access | Authorized reads/writes; only safe application-controlled pruning |
| Backup creation and service availability | None | Scoped DynamoDB backup operations and RDS restart/start/stop | Maintain authoritative continuity |
| Backup restore, store replacement, safety configuration | Offline authenticated authorization required by target design | Execute only a validated migration/recovery procedure | Verify freshness/continuity and fence old writers |
| Protected IAM, KMS policy, broker trust | None | None | Not an application maintenance operation |

In shared EC2 mode, the database integrity trust exception above takes precedence over the no-data-write
objective in this table: local root can bypass SQL permissions without obtaining enclave credentials.
The initial shared-host test accepts this limitation; IAM restrictions alone do not remove it.

Secrets Manager CRUD refers to ciphertext versions inside pre-provisioned containers; container policy/KMS-key changes and arbitrary new secret namespaces are not publisher permissions. SSM allows creation/recreation at the exact pre-authorized parameter names. Deleting a secret can stop startup and is an accepted availability risk. The example provides no human store-write or database-login grants. Read-only does not mean every user must be granted a read credential.

### Bootstrap trust boundary

An existing organization-controlled identity performs initial bootstrap and foundation provisioning. The repository does not create a replacement account administrator or attach AdministratorAccess. Neither everyday role can assume that setup identity. Protect its trust, credentials, CI configuration, state and the IdP/organization control plane outside the operator roles; remove routine access after setup.

This is an explicit trust assumption, not a claim that Terraform can remove AWS account/organization ownership. An authority that can rewrite runtime IAM policies or replace federation identities can undermine the system. AWS itself, the hardware trust root and upstream release verification are also trusted. Provisioning/state protection is not achieved merely by putting files in different directories.

## Release approval with a fixed policy

IAM does not retrieve SSM parameters while evaluating KMS authorization. SSM dynamic references in CloudFormation are resolved during stack operations. Instead, this scaffold uses the KMS key tag `ApprovedImageSha384` as a single-valued IAM policy variable.

1. Every independently encrypted secret has its own RSA-4096 KMS release key. New keys have no approval tag and cannot release secrets in Nitro mode.
2. The key policy delegates only `kms:Decrypt` through IAM, and only for the exact runtime role ARN. It does not give that role a direct unconditional decrypt grant.
3. The runtime IAM policy compares `kms:RecipientAttestation:ImageSha384` with `${aws:ResourceTag/ApprovedImageSha384}` using equality, not wildcard matching. Explicit denies cover missing approval and a different image.
4. The key policy independently denies missing attestation, debug/all-zero measurements, other decrypt principals, grants and alternate release paths.
5. Only the publisher can set/remove the exact approval tag on these keys. Neither operator can modify the runtime policy. Case-variant tag names are not an alternative approval channel.
6. Nitro release-key policies deny `kms:PutKeyPolicy` for everyone after creation. Terraform deliberately sets `bypass_policy_lockout_safety_check = true` for this mode. **This is an irreversible policy-management choice if deployed.** Changing protected principals or policy rules requires a new key and offline resealing. Terraform `prevent_destroy` is additional deployment friction, not the policy seal. The external provisioner retains metadata and enable/disable/scheduled-deletion operations for decommissioning, but cannot edit a sealed policy or decrypt. Keep the referenced roles until all dependent keys have been retired.

Resource-tag conditions are supported in KMS IAM policies, not KMS key policies; the split above is essential. The protected runtime IAM policy must remain attached and uneditable by operators. A broader allow must not replace the measurement restriction. Do not set the approval tag through Terraform inputs or provider `default_tags`; Terraform ignores drift in the publisher-owned tag.

The approval is the EIF's attested SHA-384 measurement (PCR0), not an AMI ID, arbitrary artifact checksum, Git commit, or a caller-supplied SHA. KMS verifies hardware evidence; it does not verify an upstream GitHub release signature. The publisher verifies the release artifact/signature and its measured digest through an independent trusted channel before setting the tag online. This manual workflow does not cryptographically require an offline signature for tag updates. An automated signed-approval enforcement service is not implemented.

The policy allows one measurement per key. There is no automatic old/new overlap or rollback approval. Changes can take up to five minutes to affect authorization, and cached plaintext in an already-running enclave is not revoked by changing a tag. For the initial procedure, stop/fence old instances, preserve authoritative stores, publish the new approval, wait for propagation, and deploy the approved release. Any future rolling-upgrade protocol must account for already-released keys and concurrent writers. Downgrades need explicit review of safety compatibility and vulnerable older code.

A publisher that approves malicious code still has dangerous authority, even without deployment permissions. The intended protection depends on DevOps independently deploying a verified artifact and the publisher being unable to replace the deployed artifact, its manifest, startup configuration or runtime identity. Publishing a hash alone is not proof the program is safe.

## Independent secrets and configuration

The example defaults to five independently addressed objects and five release keys:

| Category | Default source | Update authority and constraints |
| --- | --- | --- |
| Validator keys / key groups | Secrets Manager | Offline custodian encrypts; publisher uploads ciphertext. Split large sets into additional objects. |
| Safety configuration | Secrets Manager | Network identity, authoritative store identity/epoch, validator/store binding. Integrity is critical even when the values are public. |
| Store credentials | Secrets Manager | Separate issuance/rotation from validator keys; only the enclave receives usable credentials. |
| API TLS material | SSM SecureString | Independent certificate/private-key lifecycle; retain inner encryption. |
| API authorization | SSM SecureString | Independent token-hash sets; privileged API access is safety-relevant, not unrestricted DevOps configuration. |

`secret_locations` can place each object in either supported source. Secrets Manager accepts larger objects (64 KiB); advanced SSM parameters are limited to 8 KiB including the serialized inner envelope. TLS chains or large key sets that exceed SSM's limit belong in Secrets Manager or a future larger-object source.

SSM SecureString and Secrets Manager provide an **outer service encryption** layer using a separate symmetric storage key. Their normal API returns the inner envelope after service decryption. Only attested KMS release can unwrap its AES data key in the HSE design. Ordinary SecureString alone is not an enclave confidentiality boundary. Console editing is appropriate for ciphertext, public configuration and approved metadata; entering plaintext HSE secrets into the console/Terraform contradicts the offline custody requirement.

Terraform creates empty Secrets Manager containers. SSM has no empty-container API, so it starts with the non-secret invalid value `UNPUBLISHED` through `value_wo`; the signer refuses that marker. The publisher supplies later values outside Terraform. No validator keys, passwords, TLS private keys, temporary AWS credentials or secret values are Terraform inputs. `sensitive = true` only hides display; it does not remove state. Write-only arguments reduce state exposure but do not make a Terraform runner an offline custody environment.

Endpoints may be changed operationally only when they locate the same independently authenticated store identity. Redirecting existing validator keys to an empty store can enable slashing, so store selection, genesis identity and recovery epoch are protected configuration. This scaffold does not expose a DevOps-writable SSM namespace that bypasses those bindings.

### Offline encryption procedure

Use KMS RSA-4096 public keys with RSAES_OAEP_SHA_256 to wrap a fresh 32-byte AES-256-GCM data key per envelope. The KMS private key remains with KMS. Export only the public key and its exact key ARN; authenticate the SPKI DER SHA-256 fingerprint independently before taking it offline. Encrypt the payload in the offline environment, transfer only the envelope, and publish it at its assigned source. The CLI's offline wrapping path makes no AWS calls and refuses a mismatched public-key fingerprint. A fingerprint delivered through the same compromised channel as the public key is not independent verification.

Public-key encryption provides confidentiality, not proof of who authored the payload: anyone holding the public key can create new ciphertext. Before HSE signing is enabled, the enclave must verify custodian-authenticated manifests binding secret categories, key groups, store/network identity, versions and a recovery epoch to an offline trust anchor. It must reject cross-category substitution, omission, mixing incompatible generations and replay. AES-GCM integrity or the online publisher's AWS identity alone does not solve this. That signature/continuity protocol remains unimplemented; the current code does not claim it does.

The bundle loader already accepts multiple sources. It now loads `awssm://REGION/SECRET_ID` and `ssm://REGION/PATH`, with optional immutable `?version=...` selectors, as well as files. All source results still pass through envelope decryption and payload validation. API TLS, signing-token hashes and admin-token hashes merge independently; conflicting duplicate fields fail rather than silently overriding one another. Loading occurs at startup; updates do not hot-reload into a running signer.

## Stores, maintenance and recovery

Stores are encrypted at rest. Authoritative slashing records have no automatic expiration. History retention is application-controlled. S3 versioning, DynamoDB PITR and PostgreSQL backups protect durability but do not establish that a restored history includes all signatures ever emitted.

Neither everyday role can write/delete records, reset a database password, replace store identity or restore an older database behind active keys. The DevOps policy deliberately does not grant broad `rds:ModifyDBInstance`: it can reset privileged credentials. It permits narrowly scoped availability operations instead. Network, schema, encryption-key and protected-resource creation are currently foundation operations; giving DevOps arbitrary infrastructure CRUD is incompatible with the threat model without additional constrained automation. The example does not pretend that this automation exists.

PostgreSQL's managed master secret is an external bootstrap/recovery capability, never a publisher/DevOps/runtime grant. Schema initialization and restricted application credentials need a protected process. S3/DynamoDB use a separate enclave store role. Its trust is deny-all by default. An optional attestation-aware credential broker may assume it; no human or parent-host fallback is configured. Static IAM access keys are not generated. Enclave credential refresh and database credential issuance/rotation are still required runtime integrations.

A valid backup is not necessarily current. The target recovery protocol needs an authenticated application checkpoint, independently retained evidence of the latest safety state, explicit offline authorization bound to the target store and epoch, DevOps execution, and measured verification before signing resumes. Old instances must be fenced, and stale/incomplete evidence must stop signing. Encrypting a backup with one role and loading it with another does not establish freshness. Restore/migration permission is withheld until that protocol is implemented.

## Implementation status and verification

Implemented here: reusable AWS modules for all three storage choices, Nitro/trusted-host host provisioning, a private new-VPC example, separate operator roles, tag-based image approval, sealed Nitro release-key policies, independent secret objects, SSM/Secrets Manager source adapters, offline RSA wrapping, and ordinary KMS decryption for **trusted-host only**. Local tests use provider mocks or injected SDK clients and generated local cryptographic keys.

Not yet implemented: Nitro supervisor/attestation/recipient decryption, enclave network transport and continuous credential broker, custodian-signed configuration manifests and replay protection, CLI wiring for cloud slashing/history stores, protected database setup/rotation, and safe recovery/migration. Nitro key release in the application remains unsupported and fails closed. **These modules are not an operational HSE signer and must not be represented as protection against slashing with live keys yet.** Trusted-host AWS decryption is never selected for Nitro or mock TEE mode.

Mocked plans check Terraform schemas and policy structure. They do not prove AWS authorization behavior, policy-variable evaluation, lockout behavior or service integration. No live plan/apply, IAM simulator request, secret upload or AWS API test is part of this change. See [validation instructions](README.md#offline-verification).

## References

- [IAM policy variables](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_variables.html) and [CloudFormation SSM resolution](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/dynamic-references-ssm.html)
- [KMS tag authorization and propagation](https://docs.aws.amazon.com/kms/latest/developerguide/tag-authorization.html), [tag permissions](https://docs.aws.amazon.com/kms/latest/developerguide/tag-permissions.html), and [Nitro attestation conditions](https://docs.aws.amazon.com/kms/latest/developerguide/conditions-nitro-enclave.html)
- [KMS policy lockout checks](https://docs.aws.amazon.com/kms/latest/APIReference/API_PutKeyPolicy.html) and [public-key export](https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html)
- [SSM SecureString encryption](https://docs.aws.amazon.com/systems-manager/latest/userguide/secure-string-parameter-kms-encryption.html) and [Terraform SSM parameter state/write-only behavior](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/ssm_parameter)
- [RDS modification privileges](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_ModifyDBInstance.html)
