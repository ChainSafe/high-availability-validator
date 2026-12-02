# Admin: ha-dynamodb-signer

These steps describe the default Nitro mode. Use the [host-trusted runbook](../HOST-TRUSTED.md)
for the three-host non-TEE DynamoDB test (`tee = "none"`). Never switch a running installation's
TEE mode to reuse its keys; use a new installation and fresh, unregistered test keys.

Run commands from this directory. Use Terraform >=1.10, AWS provider 6.73.x, and the
[shared Ansible dependencies](../../../ansible/README.md). Use a reviewed standard Amazon-owned
AL2023 Arm64 AMI in Ohio. Keep each installation's state and runtime files separate.
Unlike the colocated PostgreSQL recipe, these recipes create no administrator password/secret:
Run Terraform as the configured infrastructure admin role, which also administers the KMS key.

Create an ignored `terraform.tfvars` containing only:

```hcl
ami_id = "ami-REPLACE_WITH_REVIEWED_ARM64_AMI"
bootstrap_admin_role_arn = "arn:aws:iam::ACCOUNT_ID:role/InfrastructureAdmin"
# Optional unique test- prefixed name, maximum 28 characters.
```

```sh
jq '{enclave_measurements: .Measurements}' measurements.json > enclave.auto.tfvars.json
terraform init -backend-config=backend.hcl -backend-config="key=deployments/ha-dynamodb-signer/REPLACE_WITH_INSTALLATION_NAME.tfstate"
terraform plan -out=test.tfplan
python3 ../../../log-terraform.py test.tfplan
terraform output -json ansible_inventory > inventory.json
terraform output -json application_config > application-config.json
terraform output -raw endpoint
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json bootstrap.yml
```

Run bootstrap as the configured admin role or same-account root. It waits for SSM, checks the
inventory and host operating system, and installs prerequisites. Reruns do not restart services
or erase data. Terraform also creates a store-only IAM user; parent roles receive no table access.
Create its access keys outside Terraform and include them only in the encrypted bundle. Terraform
does not invoke Ansible. The private SSM transfer bucket permits root and that admin role, with one-day expiry and no versioning. Its contents may include sensitive
transfers even for tasks marked `no_log`.

Bootstrap installs Nitro CLI and reserves two vCPUs/4096 MiB for the enclave. The infrastructure
is ready for the [application handoff](../../../DYNAMODB-HANDOFF.md); no EIF, parent forwarder,
or bundle publication is deployed by this step. Terraform does provision the KMS key and its
attestation policy. Follow [bundle provisioning](../../../BUNDLE-PROVISIONING.md) for public-key export,
store initialization and credentials. Do not interpret
an applied Terraform plan as a running signer. In HA, targets remain unhealthy until the enclave
application serves HTTPS `/upcheck` successfully on port 9000.

## Clean up

First gracefully stop the application and its supervisor. For the file recipe, shutdown below
stops its systemd service and unmounts its disk. For Nitro, use the application's stop procedure
first; this infrastructure playbook refuses active enclaves rather than terminating them forcibly.

```sh
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json shutdown.yml
terraform plan -var=deletion_protection_enabled=false -out=unprotect.tfplan
python3 ../../../log-terraform.py unprotect.tfplan
# Delete the store user's access keys after stopping every signer.
terraform plan -destroy -var=deletion_protection_enabled=false -out=destroy.tfplan
python3 ../../../log-terraform.py destroy.tfplan
```

Destroy removes this recipe's test disks/tables, instances, NLB if present, transfer bucket,
public IPs and network, and schedules KMS key deletion after seven days. Keep state until cleanup succeeds. No automatic timer cleans these up;
run destroy when the test ends. If bootstrap failed before writing its marker, inspect the host
before removing a potentially mounted disk. After successful destruction remove local runtime
secrets, saved plans and inventory. Never reuse these validator keys against a fresh empty store.

Use the same state key for every operation on this installation. For existing local state,
follow the [S3 migration procedure](../../terraform-state/README.md) before running a plan.
Do not initialize an empty state for resources that already exist.

## Local checks

```sh
terraform fmt -check
terraform validate
terraform test
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json bootstrap.yml --syntax-check
```

Terraform tests use a mock provider and create no AWS resources. Live apply/bootstrap/destroy,
Nitro attestation, and HA failure tests still require the application artifacts and an AWS run.

Supply an ignored `backend.hcl` from `../../../backend.hcl.example` with the approved bucket and account; see the [state configuration guide](../../terraform-state/README.md).
