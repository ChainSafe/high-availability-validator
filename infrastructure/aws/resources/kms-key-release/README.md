# Attested bundle key release

Creates a regional RSA-4096 KMS encryption key for offline signer bundles. Each parent role
may call `Decrypt` only with the approved image's PCR0/PCR1/PCR2 and the PCR3 of that same
parent role. The independent administrator can manage the key and export its public half.
There is no account-root delegation or unconditional decryption grant. The parent must not
be the administrator or be able to assume the administrator's role.

Inputs are the deployment name, administrator ARN, a map of parent role ARNs, and the
`Measurements` object printed by `nitro-cli build-enclave` or `describe-eif`. All-zero debug
measurements and overlapping administrator/parent principals are rejected. Use the administrator
role to run Terraform; its identity policy must allow resource creation and management.
KMS's policy-lockout safety check remains enabled.

Terraform owns the key policy. Update measurements with a normal plan/apply; the existing
key is retained, so existing encrypted bundles remain valid for the newly approved image.
Do not edit the policy separately with `put-key-policy` or replace the key during an image upgrade.
Destroy schedules key deletion after seven days; it does not immediately erase the key.

The module uses Python 3's standard library through the external provider solely to compute
`SHA-384(48 zero bytes || UTF-8 role ARN)`. Terraform has no SHA-384 built-in. This reads no
credentials, makes no network requests, and processes public values only. Mock-provider tests
exercise this calculation and policy updates without AWS credentials.

The [bundle provisioning procedure](../../deployments/BUNDLE-PROVISIONING.md) covers deployment,
public-key export, separate store credentials, and the offline bundle handoff.

[AWS Nitro PCR measurements](https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html),
[Terraform KMS key resource](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/kms_key).
