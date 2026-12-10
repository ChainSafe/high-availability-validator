# Admin: initial deployment and cleanup

First follow the [common setup](../../docs/deployment.md#inputs-and-prerequisites), which defines
`INSTALL_DIR`, `AWS_REGION`, `AWS_RESOURCE_LOG` and the private variable/backend files.

Run these commands from this directory. Use Terraform 1.10+, Python 3.11+, OpenSSL 3, AWS CLI v2,
and the AWS Session Manager plugin. Install the controller dependencies and collections using the
[shared Ansible instructions](../../ansible/README.md#prepare-the-controller-and-transport).
Ensure their executables are on PATH. On macOS, use OpenSSL 3 rather than the bundled LibreSSL
when running the certificate validation tests.

Terraform defaults to `us-east-2` and one AZ, `us-east-2a`; region and AZ are explicit inputs. Supply an explicit reviewed standard AL2023
Arm64 AMI from that region and the existing infrastructure administrator role ARN. There are no
instance-count or database-backend switches in this test recipe.

## Provision

The database administrator secret and its policy remain root-only. As with the existing database
modules, this combined Terraform root requires the **AWS account root identity** for plan/apply/
refresh/destroy. An IAM role named Administrator is not equivalent. The bootstrap role input is
for subsequent manual host setup; it cannot read the emergency secret. Use your configured AWS
credentials for each step; do not put credentials into Terraform variables.

```sh
terraform init -backend-config="$INSTALL_DIR/backend.hcl"
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/create.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/create.tfplan"
terraform output -json ansible_inventory > "$INSTALL_DIR/inventory.json"
```

The default deployment name is `test-signer`. For another isolated run, pass a unique `-var='name=test-...'`
on both plan and destroy. Keep this installation's local Terraform state protected and available
through cleanup. Do not copy or reuse its state as another installation's state.

## Prepare database runtime material

With the same account's root identity:

```sh
python3 prepare-runtime.py --inventory "$INSTALL_DIR/inventory.json" --runtime-dir "$SIM_RUNTIME"
```

This publishes a random administrator password only if the Terraform-created secret is empty,
then derives its SCRAM verifier. It generates a disposable TLS CA/node certificate and a separate
replication password. The administrator password is not put in Terraform, inventory, or Ansible;
the AWS CLI publication uses a private temporary file that is removed. The password is read only
by this root-operated provisioning step and remains stored in the root-only secret.

Runtime files have private controller permissions and are ignored by Git. The CA private key stays
on the controller. Certificates last 30 days and cover the host's private IP; this helper is not a
certificate rotation procedure. Reruns verify existing material and preserve it. Mismatched or
incomplete material fails rather than replacing it. Use one provisioning controller per test.

## Bootstrap manually

Use the specified infrastructure admin role or the same account root. The role needs privileged
SSM session access and transfer-bucket access as described in the shared Ansible instructions.

```sh
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" bootstrap.yml
```

The playbook waits for SSM, prepares the exact EBS volume, installs PostgreSQL 17, Patroni 4.1.5,
and etcd 3.6.16, configures a single-member database, and prepares Nitro CLI with two vCPUs/4 GiB
reserved for the future enclave. A local SQL probe performs a temporary write and checks durability
settings. Bootstrap reruns preserve installed software, data, credentials, and running services;
changes to existing database configuration are rejected. The signer application is not launched.

The bucket is private, TLS-only, encrypted, and restricted to root and the configured bootstrap
role. It is unversioned, with one-day expiry for abandoned transfers. Runtime material can pass
through this bucket during Ansible operations even when task logging is disabled.
[Ansible SSM transfer behavior](https://docs.ansible.com/projects/ansible/latest/collections/amazon/aws/aws_ssm_connection.html)

## Clean up

With admin or root, stop the database and unmount its disk first:

```sh
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" shutdown.yml
```

Shutdown checks the test deployment marker and refuses to proceed if any enclave is still running.
The separate application integration must supply its graceful shutdown procedure before this step.
If bootstrap never reached the marker, inspect the host before detaching a possibly mounted disk.

Then use account root to destroy this installation, passing the same inputs used for provisioning:

```sh
terraform plan -destroy -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/destroy.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/destroy.tfplan"
```

This permanently removes test data and the administrator secret. It empties the deployment's
temporary bucket and releases its Elastic IP. Secret deletion is asynchronous, so immediate
recreation under the same name can require waiting; a distinct test name avoids that collision.
After successful cleanup, remove the local ignored runtime directory, inventory and saved plan.
Keep the final state until Terraform confirms cleanup completed. Never apply these teardown
instructions to a production installation.

Use the same state key for every operation on this installation. For existing local state,
follow the [S3 migration procedure](../../bootstrap/terraform-state/README.md) before running a plan.
Do not initialize an empty state for resources that already exist.

## Local checks

```sh
terraform fmt -check
terraform validate
terraform test
python3 -m unittest discover -s tests -v
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook \
  -i ../../ansible/tests/single-host-inventory.yml bootstrap.yml --syntax-check
```

Tests use a mock AWS provider/API; certificate generation uses real OpenSSL. They do not provision
AWS resources. Live SSM, Nitro allocator boot, watchdog behavior, and complete apply/bootstrap/
shutdown/destroy still need an AWS run before treating the recipe as validated on hardware.

Use the [common workflow](../../docs/deployment.md) for explicit backend, variable, inventory and journal paths.
