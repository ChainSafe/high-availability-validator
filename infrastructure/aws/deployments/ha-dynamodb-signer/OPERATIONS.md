# Admin: ha-dynamodb-signer

First follow the [common setup](../../docs/deployment.md#inputs-and-prerequisites), which defines
`INSTALL_DIR`, `AWS_REGION`, `AWS_RESOURCE_LOG` and the private variable/backend files.

These steps describe the default Nitro mode. Use the [host-trusted runbook](HOST-TRUSTED.md)
for the three-host non-TEE DynamoDB test (`tee = "none"`). Never switch a running installation's
TEE mode to reuse its keys; use a new installation and fresh, unregistered test keys.

Run commands from this directory. Use Terraform >=1.10, AWS provider 6.73.x, and the
[shared Ansible dependencies](../../ansible/README.md). Use a reviewed standard Amazon-owned
AL2023 Arm64 AMI in the selected region. Keep each installation's state and runtime files separate.
Unlike the colocated PostgreSQL recipe, these recipes create no administrator password/secret:
Run Terraform as the configured infrastructure admin role, which also administers the KMS key.

Populate the private variable file from this recipe's example using the common setup.
For Nitro mode, include the approved `enclave_measurements` object in that file.

```sh
terraform init -backend-config="$INSTALL_DIR/backend.hcl"
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/test.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/test.tfplan"
terraform output -json ansible_inventory > "$INSTALL_DIR/inventory.json"
terraform output -json application_config > "$INSTALL_DIR/application-config.json"
terraform output -raw endpoint
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" bootstrap.yml
```

Run bootstrap as the configured admin role or same-account root. It waits for SSM, checks the
inventory and host operating system, and installs prerequisites. Reruns do not restart services
or erase data. Terraform also creates a store-only IAM user; parent roles receive no table access.
Create its access keys outside Terraform and include them only in the encrypted bundle. Terraform
does not invoke Ansible. The private SSM transfer bucket permits root and that admin role, with one-day expiry and no versioning. Its contents may include sensitive
transfers even for tasks marked `no_log`.

Bootstrap installs Nitro CLI and reserves two vCPUs/4096 MiB for the enclave. The infrastructure
is ready for the [application handoff](../../docs/application-contract.md); no EIF, parent forwarder,
or bundle publication is deployed by this step. Terraform does provision the KMS key and its
attestation policy. Follow [bundle provisioning](../../docs/bundle-provisioning.md) for public-key export,
store initialization and credentials. Do not interpret
an applied Terraform plan as a running signer. In HA, targets remain unhealthy until the enclave
application serves HTTPS `/upcheck` successfully on port 9000.

## Clean up

First gracefully stop the application and its supervisor. For the file recipe, shutdown below
stops its systemd service and unmounts its disk. For Nitro, use the application's stop procedure
first; this infrastructure playbook refuses active enclaves rather than terminating them forcibly.

```sh
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" shutdown.yml
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -var=deletion_protection_enabled=false -out="$INSTALL_DIR/unprotect.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/unprotect.tfplan"
# Delete the store user's access keys after stopping every signer.
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -destroy -var=deletion_protection_enabled=false -out="$INSTALL_DIR/destroy.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/destroy.tfplan"
```

Destroy removes this recipe's test disks/tables, instances, NLB if present, transfer bucket,
public IPs and network, and schedules KMS key deletion after seven days. Keep state until cleanup succeeds. No automatic timer cleans these up;
run destroy when the test ends. If bootstrap failed before writing its marker, inspect the host
before removing a potentially mounted disk. After successful destruction remove local runtime
secrets, saved plans and inventory. Never reuse these validator keys against a fresh empty store.

Use the same state key for every operation on this installation. For existing local state,
follow the [S3 migration procedure](../../bootstrap/terraform-state/README.md) before running a plan.
Do not initialize an empty state for resources that already exist.

## Local checks

```sh
terraform fmt -check
terraform validate
terraform test
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" bootstrap.yml --syntax-check
```

Terraform tests use a mock provider and create no AWS resources. Live apply/bootstrap/destroy,
Nitro attestation, and HA failure tests still require the application artifacts and an AWS run.

Use the [common workflow](../../docs/deployment.md) for explicit backend, variable, inventory and journal paths.
