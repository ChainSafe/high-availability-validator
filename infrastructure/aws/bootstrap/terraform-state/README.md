# Optional S3 state bootstrap

Use this root only when creating an operator-owned state bucket. Signer deployments can use an
existing suitable S3 backend without applying this root. Bucket name, expected AWS account,
region and bootstrap administrator role are inputs; no project account is built into the code.

The bucket has versioning, SSE-S3 encryption, public-access blocking, bucket-owner enforcement,
and a policy requiring TLS and restricting access to the configured administrator role and account
root. `prevent_destroy` and `force_destroy = false` protect the independent state foundation.
State versioning is recovery history, not an inventory of all resources in an AWS account.

## Configure an installation

Copy `terraform.tfvars.json.example` and `../../backend.hcl.example` to an absolute private
installation directory. Supply actual account/bucket/role values in those copies and set the
backend key to `bootstrap/terraform-state.tfstate`. Use the normal AWS credential chain.
Credentials, full state and saved plans never belong in version control or lifecycle logs.

For an existing foundation, use its exact bucket, key, region and account. Set `TF_DATA_DIR` to
that installation's initialization directory and run:

```sh
terraform init -backend-config="$INSTALL_DIR/backend.hcl"
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/state.tfplan"
```

Review the plan. Reorganizing source directories alone must not recreate the bucket or change its
state key. Keep this foundation's state separate from every signer deployment's state.

## Create a new foundation

A new bucket cannot hold its own state before it exists. Copy this root's `.tf` files **except
`backend.tf`**, plus its provider lock, to a private temporary bootstrap directory. The resource
addresses and variable file stay the same. Initialize with the local backend, review a saved plan,
and apply it. If using the optional [lifecycle wrapper](../../tools/README.md), set an absolute
`AWS_RESOURCE_LOG` before applying. Keep that initial local state private.

Once the bucket exists, add this root's `backend.tf` to the same bootstrap directory and run
`terraform init -migrate-state -backend-config=/absolute/path/backend.hcl`. Verify the copied
state against the local backup before using this source root against that backend. The temporary
bootstrap directory is a one-time setup mechanism, not a second independently managed bucket.

## Existing local or remote state

For local state, back it up privately and use `terraform init -migrate-state` to move it to S3.
For an already initialized S3 backend whose configuration has merely moved into an external file,
compare bucket, key, region and allowed account before using `terraform init -reconfigure`.
Reconfiguration does not migrate state. Never initialize a new empty state for existing resources.
See the [directory migration notes](../../docs/reorganization.md).

## Live verification

The opt-in simulation checks bucket protection, native S3 lock contention, lock release and an
unchanged post-test Terraform plan. It reads documented Terraform outputs and explicit operator
inputs, not Terraform's private initialization metadata. From the repository root:

```sh
export SIM_STATE_DIR="$PWD/infrastructure/aws/bootstrap/terraform-state"
export SIM_STATE_VARS="$INSTALL_DIR/terraform.tfvars.json"
export SIM_STATE_KEY=bootstrap/terraform-state.tfstate
export TF_DATA_DIR="$INSTALL_DIR/.terraform"
export AWS_REGION=us-east-2
export AWS_EXPECTED_ACCOUNT_ID=123456789012
export AWS_RESOURCE_LOG="$INSTALL_DIR/resource-events.jsonl"
SIM_TERRAFORM_STATE=1 pnpm exec tsx --test packages/remote-signer/test/sim/terraformState.test.ts
```

The root must already be initialized against the intended existing state. No bucket is created
by this test. Keep test output private and archive resource records separately from state objects.

[Terraform partial backend configuration](https://developer.hashicorp.com/terraform/language/backend#partial-configuration),
[Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3).
