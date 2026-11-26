# Terraform state

Persistent state storage for `lodestar-stage`, account `304817156294`, region `us-east-2`.
The bucket is `hav-terraform-state-304817156294-us-east-2`. It is separate from disposable
signer installations and must remain after their cleanup.

The bucket has versioning, SSE-S3 encryption, disabled ACLs, all public-access blocks, and an
HTTPS-only policy. Access is restricted to the exact infrastructure administrator SSO role and
account root. Hosts, signer store users, and maintenance roles cannot read Terraform state.
If the SSO role is recreated, update its ARN using an authorized administrator before removing
the previous role. State can contain secrets even when Terraform marks outputs sensitive.

`prevent_destroy` and `force_destroy = false` guard ordinary teardown; they are not an IAM
barrier against an administrator deleting objects or changing the bucket. Versions are retained
without automatic expiration. Review versions before restoring one: restoring an old state does
not restore the corresponding cloud infrastructure. This is regional storage, not regional DR.

## Initial creation

Use Terraform 1.10 or newer and `AWS_PROFILE=lodestar-stage`. Review a saved plan, apply it
through `../../../log-terraform.py`, then commit `RESOURCE-LOG.md`. The initial creation uses
local state because the S3 bucket must exist before Terraform can initialize its S3 backend.
Migration to the bucket follows creation. Keep a protected local backup until the migrated state
has been read back and its lineage and resources verified.

State uses native S3 lock files; no DynamoDB lock table or customer-managed KMS key is needed.
Never disable locking to work around another operator. Credentials come from the AWS profile,
not Terraform backend arguments, source files, or committed plans.

For a production audit trail, add S3 access logging, CloudTrail data events, and CloudWatch
monitoring through the account's observability setup. This test foundation records provisioning
and state migration in the repository resource log; it does not configure those services.

References: [Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3),
[S3 security practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html).
