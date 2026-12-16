# Deploy into your own AWS account

## Inputs and prerequisites

Use Terraform 1.10 or newer (tested toolchain: 1.13.5), the committed root provider lock, AWS CLI v2,
the Session Manager plugin and the [Ansible dependencies](../ansible/README.md). Select credentials
through the standard AWS credential chain; for local SSO, set `AWS_PROFILE` to your own profile.

Choose a recipe and an absolute private installation directory. From the repository root:

```sh
REPO_DIR=$(git rev-parse --show-toplevel)
DEPLOYMENT_DIR="$REPO_DIR/infrastructure/aws/deployments/single-file-signer"
INSTALL_DIR=/absolute/private/installation
mkdir -p -m 700 "$INSTALL_DIR"
cp "$DEPLOYMENT_DIR/terraform.tfvars.json.example" "$INSTALL_DIR/terraform.tfvars.json"
cp "$REPO_DIR/infrastructure/aws/backend.hcl.example" "$INSTALL_DIR/backend.hcl"
chmod 600 "$INSTALL_DIR/terraform.tfvars.json" "$INSTALL_DIR/backend.hcl"
export AWS_PROFILE=your-profile
export AWS_REGION=us-east-2
export AWS_EXPECTED_ACCOUNT_ID=123456789012
export TF_DATA_DIR="$INSTALL_DIR/.terraform"
export AWS_RESOURCE_LOG="$INSTALL_DIR/resource-events.jsonl"
export SIM_RUNTIME="$INSTALL_DIR/runtime"
export ANSIBLE_CONFIG="$REPO_DIR/infrastructure/aws/ansible/ansible.cfg"
```

Edit the copied files before running Terraform. The variable file supplies a unique `test-` name,
a reviewed AL2023 Arm64 AMI in the chosen region, exact bootstrap IAM role ARN, AZ placement,
and an absolute `runtime_directory`. Nitro modes also require the approved PCR measurements.
The supplied instance profiles remain explicit: `t4g.micro` for non-TEE tests and `m7g.xlarge`
for the signer Nitro prerequisites. Hardware qualification has its separate reviewed matrix.

The bootstrap role pins the provider's allowed account. Independently pin the state bucket's
account in `backend.hcl`. Its bucket, region and unique installation key must identify the intended
state. An existing bucket is sufficient; [creating a state bucket](../bootstrap/terraform-state/README.md)
is optional. Never initialize empty state for existing resources.

## Provision and bootstrap

```sh
cd "$DEPLOYMENT_DIR"
terraform init -backend-config="$INSTALL_DIR/backend.hcl"
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/create.tfplan"
# Review the saved plan before applying it.
python3 "$REPO_DIR/infrastructure/aws/tools/log-terraform.py" "$INSTALL_DIR/create.tfplan"
terraform output -json ansible_inventory > "$INSTALL_DIR/inventory.json"
ansible-playbook -i "$INSTALL_DIR/inventory.json" bootstrap.yml
```

`terraform apply` can also apply a reviewed saved plan directly. The optional wrapper records
completion/failure events in `AWS_RESOURCE_LOG`, including selected EC2/VPC companions and newly
created AWS-managed EBS keys. It never edits this repository or commits records. It is not an
account-wide discovery service; reconcile manual operations and other service-created resources.
Archive private lifecycle records according to the operator's retention policy. State versions
are recovery snapshots, not a complete append-only lifecycle journal.

Use `terraform output -json application_config` where the recipe exposes it. Keep the output
private. `runtime_directory` comes from the variable file, so the inventory points at the correct
controller files without deriving paths inside the source checkout. Terraform receives no
validator keys, API tokens, database passwords or store access-key secrets.

Follow the recipe's application instructions after bootstrap. Non-TEE recipes deploy a pinned
container digest using `deploy.yml`; Nitro recipes currently prepare infrastructure and require
separate application integration. Run the [simulation suites](../../../packages/remote-signer/test/sim/README.md)
against fresh, unregistered test keys only. Generated results and runtime files stay untracked.

## Cleanup

Stop applications first using the recipe's shutdown procedure. For DynamoDB, remove store-user
access keys and deliberately disable table deletion protection in a separate reviewed apply.
Then use the same backend, variable file and installation name:

```sh
ansible-playbook -i "$INSTALL_DIR/inventory.json" shutdown.yml
terraform plan -destroy -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/destroy.tfplan"
python3 "$REPO_DIR/infrastructure/aws/tools/log-terraform.py" "$INSTALL_DIR/destroy.tfplan"
```

Verify deletion by recorded resource IDs, append any retained-resource exceptions, and keep the
final state and lifecycle records. The independent state bucket is not destroyed with a test recipe.
Delete runtime secrets only after cleanup is verified; never reuse test keys against an empty store.
No automatic cleanup timer is provided.
