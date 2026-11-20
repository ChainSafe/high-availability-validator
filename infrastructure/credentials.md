# Operator and runtime credentials

The authoritative security design is [infrastructure.md](infrastructure.md). This file describes the credential handoffs; the examples are infrastructure scaffolding, not a working Nitro signer.

## Operator sessions and Terraform state

Use separate federation identities for the secrets publisher and DevOps, with phishing-resistant MFA and restricted membership enforced by the identity provider. Bootstrap creates short-lived roles, not IAM users or access keys. No administrator policy is attached. Initial identity/foundation setup uses an existing protected provisioner outside those everyday roles. Protect that identity and its CI configuration from both operators.

Use AWS SSO on an operator machine or OIDC federation in CI. Supply profiles through `AWS_PROFILE`; example providers assume their explicit role and restrict `allowed_account_ids`. Do not put credentials in provider blocks, tfvars, command arguments or source control. Never share a publisher session with a deployment runner.

Keep bootstrap, foundation and host states in separate protected backends. Bootstrap/foundation state access is a control-plane privilege. Transfer only the foundation's non-secret `deployment_tfvars` and selected resource identifiers to DevOps. Backend authentication is separate from the AWS provider role: the DevOps policy deliberately denies S3 and role chaining, so use a separately scoped backend identity. State encryption does not substitute for access control.

## Secret publication and release approval

The publisher owns encrypted values and the designated approval tag, not IAM policies, KMS policies, runtime credentials or deployed images. The foundation's `secrets` output maps each category to an exact release-key ARN and source URI. Each category uses a different release key. KMS aliases are descriptive; offline wrapping and runtime release use immutable key ARNs.

For an eventual deployment:

1. Export each RSA public key and verify its key ARN and SPKI SHA-256 fingerprint through an independent trusted channel. Move only this public material into the offline custody environment.
2. Create one encrypted envelope per category (or key group) offline. For example, on the offline machine, using a public key already converted to PEM:

   ```bash
   remote-signer bundle create --out validator-keys.json \
     --keyRelease.type aws-kms \
     --keyRelease.keyArn arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111 \
     --keyRelease.publicKey wrapping-public.pem \
     --keyRelease.publicKeySha256 VERIFIED_SPKI_SHA256 \
     --importKeystores ./keystores --importKeystoresPassword ./password.txt
   ```

   This creation path does not contact AWS. The example fingerprint is a deliberately invalid placeholder. The original keys and passwords remain offline. Offline code/tool distribution is itself part of the custody process.
3. Transfer ciphertext to the publisher's online environment. Publish versions at the pre-provisioned Secrets Manager identifiers or exact SSM paths. SSM SecureString uses the separate **outer storage key**, not the RSA release key. Readback exposes only the inner envelope. Use protected input files rather than putting values into shell arguments.
4. Independently verify the release signature/artifact and its EIF SHA-384 measurement, then set `ApprovedImageSha384` on each applicable release key. No IAM document is edited. The approval value is public but authorization-sensitive. Removing it stops future key releases after propagation; it does not erase previously released keys.
5. DevOps deploys the matching artifact using its own role. The initial upgrade procedure stops/fences old hosts and preserves the same authoritative stores; it provides no automatic rollback or rolling overlap.

The publisher's console permissions are intentionally minimal; full service console browsing is not guaranteed. Exact-resource API operations may be more convenient. There are no wildcard secret-reading permissions to make a console page work.

## Secret values and SSM

Keep validator keys, keystore passwords, TLS private keys and store credentials inside inner encrypted envelopes. The current loader supports files, `awssm://REGION/SECRET_ID` and `ssm://REGION/absolute/path`, optionally pinned with `?version=VERSION`. TLS and authorization hashes can come from different envelopes. Changing a value takes effect on a subsequent startup, not by hot reload.

Secret plaintext is never a Terraform input. The SSM module writes only `UNPUBLISHED` through a write-only argument during setup; publication belongs to the publisher. `sensitive` is display redaction, not state exclusion. Even a write-only plaintext value would still pass through the Terraform process. HSE console/Terraform convenience must not bypass offline encryption.

Encrypting with a public key does not authenticate its author. Custodian-signed manifests, anti-replay and store-identity binding remain prerequisites for HSE runtime support. The implementation refuses Nitro key release rather than substituting ordinary IAM decryption.

## Runtime and store credentials

The parent role can fetch inner ciphertext and request key release, but in Nitro mode its credentials alone cannot decrypt. It has no cloud-store data permissions. No operator credentials belong on the host. Do not put secrets in EC2 user data or host disks.

The enclave store role is separate and cannot be assumed by anyone by default. A future protected attestation-aware broker can be configured as issuer; no human, parent or provisioning-role fallback is allowed in the example. Broker verification, recipient encryption and refresh are not implemented here. A sealed temporary STS session expires and is not a continuous-operation solution. Static IAM keys are not created.

RDS manages its master password, and Terraform handles only its secret ARN. Neither everyday operator nor the parent may read it. Schema initialization and creation/rotation of a restricted application login need a protected process; master-secret rotation does not rotate the application login. Broad RDS modification permissions can reset privileged credentials and therefore are withheld from DevOps. See [RDS modification](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_ModifyDBInstance.html).

Trusted-host mode places selected store permissions and ordinary KMS release on the host identity. A person controlling that host can use them; the HSE threat model does not apply. Cross-cloud stores need their own scoped identity/refresh mechanism and authenticated private connectivity. An EC2 role is not automatically an Azure/GCP workload identity.
