# Terraform state

Persistent S3 state storage, separate from disposable signer installations. Account-specific
values belong in ignored local configuration, not the shared Terraform source. The deployed
bucket must remain after signer cleanup; changing these inputs must never rename or recreate it.

The bucket has versioning, SSE-S3 encryption, disabled ACLs, all public-access blocks, and an
HTTPS-only policy. Access is restricted to the exact configured infrastructure administrator role
and account root. Hosts, signer store users, and maintenance roles cannot read Terraform state.
If the administrator role is recreated, update its ARN using an authorized administrator before
removing the previous role. State can contain secrets even when outputs are marked sensitive.

`prevent_destroy` and `force_destroy = false` guard ordinary teardown; they are not an IAM
barrier against an administrator deleting objects or changing the bucket. Versions are retained
without automatic expiration. Restoring old state does not restore the corresponding cloud
infrastructure. This is regional storage, not regional disaster recovery.

## Private configuration

Use Terraform 1.10 or newer. Credentials come from an explicitly selected `AWS_PROFILE` or the
standard AWS credential chain, never from Terraform files. Terraform does not automatically load
`.env`; its standard variable files and partial backend configuration are used here instead.

In this foundation's `admin/`, copy `terraform.tfvars.json.example` to `terraform.tfvars.json` and
set the expected account ID, existing state bucket name, and exact administrator role ARN. Copy
`../../../backend.hcl.example` to `backend.hcl` and supply the same bucket and account. Both real
files are ignored by Git; the examples contain fictional values. Protect the real files with mode
0600 and share them through your team's private configuration channel. Never commit state,
`.terraform/`, saved plans, private runtime files, or AWS credentials.

Every signer installation also needs its own ignored `admin/backend.hcl`, copied from the same
example and filled with the approved bucket/account. Keep the account restriction in this file;
it prevents an accidentally selected AWS profile from operating against a different account.

## Initialize an installation

Use a unique key containing the installation's `name`; keep it unchanged through destroy.
Use the default Terraform workspace. Two operators managing one installation must use the same
bucket and key.

```sh
export AWS_PROFILE=your-stage-profile
# From the chosen deployment's admin directory, for a NEW installation:
terraform init -backend-config=backend.hcl \
  -backend-config="key=deployments/ha-dynamodb-signer/test-ha-example.tfstate"
terraform plan -out=test.tfplan
python3 ../../../log-terraform.py test.tfplan
# Review and commit RESOURCE-LOG.md before another provisioning operation.
```

The foundation fixes its key to `bootstrap/terraform-state.tfstate`. Initialize it with
`terraform init -backend-config=backend.hcl`, without a key override. For an already initialized
S3 installation moving from hardcoded backend settings to this private configuration, compare
the bucket, account, region and key with `.terraform/terraform.tfstate` first. With identical
values, `terraform init -reconfigure -backend-config=backend.hcl` (plus the existing signer key)
updates local backend metadata without migrating or replacing cloud resources. Review a
no-change plan before continuing. Do not use this procedure to migrate local state.

## Migrate existing local state

Stop concurrent operations. Confirm the local state contains the expected resources and check
whether the destination object already exists with `aws s3api head-object`. If it does, compare
lineage and resources privately: never overwrite an unrelated or newer state. Keep a protected
backup outside Git.

```sh
terraform init -migrate-state -backend-config=backend.hcl \
  -backend-config="key=deployments/RECIPE/EXISTING_INSTALLATION.tfstate"
terraform state list
terraform plan
```

Review the migration prompt. `-reconfigure` does not copy local state. Read the uploaded state
back into a private file and compare every resource and output with the backup. Record both
lineage/serial pairs: migration can assign new metadata. Verify encryption and a non-null object
version. Journal the migration through `log-terraform.py`'s `append`/`record_backend_objects`
helpers, then commit the redacted resource log. Never put state bodies into that log. Other
worktrees' existing installations require their own coordinated migration.

## Bootstrap in an empty account

For the existing account, reuse the deployed bucket; do not bootstrap a second state for it.
For a deliberately new account, configure the private files first. Copy `admin/*.tf` except
`backend.tf`, the private variable file, and the provider lock into a temporary `bootstrap/`
directory next to `admin/`. Initialize local state, review a saved plan, and apply through
`../../../log-terraform.py`. Commit the resource log. Copy `backend.tf` and `backend.hcl` into
that directory, then run `terraform init -migrate-state -backend-config=backend.hcl`. Verify and
log the migration as above before initializing `admin/` against it. Remove the temporary
bootstrap configuration only after verification.

State uses native S3 lock files; there is no DynamoDB lock table or customer-managed KMS key.
Never disable locking to work around another operator. Cleanup retains the final empty state
and all previous versions. Deleted lock files retain historical versions too.

## Live validation

After initializing the foundation, run from the repository root:

```sh
AWS_PROFILE=your-stage-profile SIM_TERRAFORM_STATE=1 \
  pnpm exec tsx --test packages/remote-signer/test/sim/terraformState.test.ts
```

Set `TERRAFORM` to an absolute binary path if needed. The suite reads the expected account and
bucket from initialized private backend metadata and checks the administrator against the private
variable file. It verifies live controls, encrypted/versioned state, lock contention/release, and
a no-change plan. Temporary lock versions are journaled even on failure. The committed journal
redacts account/operator details; private originals remain under ignored `infrastructure/aws/.local/`.
Keep simulation output in private/CI artifact storage; commit only test code, instructions and the
required resource lifecycle journal. See [publication rules](../../../_working/aws/notes/PUBLICATION.md).

For production audit logging, add S3 access logging, CloudTrail data events and CloudWatch through
the account's observability setup. This foundation does not configure those services.

References: [Terraform partial backend configuration](https://developer.hashicorp.com/terraform/language/backend#partial-configuration),
[Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3),
[S3 security practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html).
