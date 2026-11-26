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

## Initialize an installation

Use Terraform 1.10 or newer and `AWS_PROFILE=lodestar-stage`. All deployment admin roots use
this bucket. Each signer installation requires its own key; use the installation's `name` and
keep that key unchanged for its entire lifecycle, including destroy. Use the default Terraform
workspace. Two operators managing the same installation must use the same key.

```sh
export AWS_PROFILE=lodestar-stage
# From the chosen deployment's admin directory, for a NEW installation:
terraform init -backend-config="key=deployments/ha-dynamodb-signer/test-ha-example.tfstate"
terraform plan -out=test.tfplan
python3 ../../../log-terraform.py test.tfplan
# Review and commit RESOURCE-LOG.md before another provisioning operation.
```

The bucket's own `admin/backend.tf` fixes its key to `bootstrap/terraform-state.tfstate`;
run `terraform init` there without a key override. The resource journal records state versions
and creation/removal of transient lock objects after applies. Deleting a lock leaves its old
version in S3. Cleanup retains the deployment's final empty state and its previous versions.

## Migrate existing local state

Stop concurrent operations on that installation. Confirm the local state contains the expected
resources, and check whether the destination key already exists with `aws s3api head-object`.
If it exists, compare the state lineage and resources privately before proceeding: do not
overwrite an unrelated or newer state. Keep a protected backup outside Git.

```sh
terraform init -migrate-state \
  -backend-config="key=deployments/RECIPE/EXISTING_INSTALLATION.tfstate"
terraform state list
terraform plan
```

Review Terraform's migration prompt. Do not use `-reconfigure` to migrate local resources:
it initializes the backend without copying the old state. Read the uploaded state back with
`terraform state pull` into a private file and compare every resource record and output
with the backup. Record both lineage/serial pairs: a backend migration can assign new metadata.
Verify `head-object` reports encryption and a non-null version ID. Record
the migration's object/version identifiers in `RESOURCE-LOG.md`, commit them, and retain the
backup until verification succeeds. State bodies must never enter the resource log or Git.
Other worktrees' existing installations need their own coordinated migration; adding these
backend files does not automatically migrate their state.

## Bootstrap in an empty account

The deployed bucket already exists. Do not recreate it or start a second state to manage it.
For disaster recovery or a deliberately different account, first review the hardcoded account,
bucket name, and authorized role in these files and the deployment backends. The bucket must
exist before its S3 backend can initialize. Copy `admin/*.tf` except `backend.tf`, plus the
provider lock file, into a temporary `bootstrap/` directory next to `admin/`. Run Terraform
there using local state; review the saved plan and apply through `../../../log-terraform.py`.
Commit the resource log. Copy `backend.tf` into that same bootstrap directory and run
`terraform init -migrate-state` to move the local state to S3. Verify and log the migration
as above, then initialize `admin/` against that remote state. Remove the temporary bootstrap
configuration only after verification. Never run a second bootstrap against an existing bucket.

State uses native S3 lock files; no DynamoDB lock table or customer-managed KMS key is needed.
Never disable locking to work around another operator. Credentials come from the AWS profile,
not Terraform backend arguments, source files, or committed plans.

## Live validation

From the repository root, run the committed state simulation after initializing this foundation:

```sh
AWS_PROFILE=lodestar-stage SIM_TERRAFORM_STATE=1 \
  pnpm exec tsx --test packages/remote-signer/test/sim/terraformState.test.ts
```

Set `TERRAFORM` to an absolute binary path if needed. The suite checks live bucket controls,
encrypted/versioned state, lock contention, release, and a no-change plan. It creates temporary
lock objects, journals their versions even on failure, and does not apply infrastructure changes.
Commit the resource log after the run. Ordinary plans also create/remove the same `.tflock` object;
its version history remains in S3, while the initial object lifecycle is recorded in the log.

For a production audit trail, add S3 access logging, CloudTrail data events, and CloudWatch
monitoring through the account's observability setup. This test foundation records provisioning
and state migration in the repository resource log; it does not configure those services.

References: [Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3),
[S3 security practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html).
