# Three host-trusted signers with DynamoDB

First follow the [common setup](../../docs/deployment.md#inputs-and-prerequisites), which defines
`INSTALL_DIR`, `AWS_REGION`, `AWS_RESOURCE_LOG` and the private variable/backend files.

This path tests Terraform, SSM/Ansible, the actual signer API, TCP load balancing, and the regional
DynamoDB adapter before Nitro is ready. It trusts the host administrators with the keys and
store credentials. Use only fresh, unregistered Hoodi keys. All hosts receive the same encrypted
bundle and use the same two DynamoDB tables. Parent instance roles have image-pull and SSM
permissions, while only the bundle's separate store user has table permissions.

## Provision

Configure ignored `backend.hcl` using the [state guide](../../bootstrap/terraform-state/README.md).
In the private variable file, set
`tee = "none"`, a unique `test-` prefixed `name`, a reviewed AL2023 Arm64 `ami_id`, and the exact
`bootstrap_admin_role_arn`. No enclave measurements or KMS key are required. Do not reuse the
name or state of a running Nitro deployment.

```sh
terraform init -backend-config="$INSTALL_DIR/backend.hcl"
terraform plan -var-file="$INSTALL_DIR/terraform.tfvars.json" -out="$INSTALL_DIR/test.tfplan"
python3 ../../tools/log-terraform.py "$INSTALL_DIR/test.tfplan"
# Reconcile implicit NLB interfaces/public addresses and its service-linked role; archive the lifecycle records.
terraform output -json ansible_inventory > "$INSTALL_DIR/inventory.json"
terraform output -json application_config > "$INSTALL_DIR/application-config.json"
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook -i "$INSTALL_DIR/inventory.json" bootstrap.yml
```

There are three `t4g.micro` hosts, one in each selected AZ, with encrypted 8 GiB root disks and no
data disk. DynamoDB holds durable signing state. CPU credits use standard mode. No NAT gateway,
enclave allocator or KMS key is created in this mode. There is no automatic cleanup timer.

## Prepare application material

Build the `remote-signer` Docker target for `linux/arm64` from the tested source. Publish it to
`terraform output -raw image_repository_url`, record the image digest in the private resource journal. Deployment requires the exact digest, not a mutable tag. Docker Hub's official-image
mirror at `public.ecr.aws/docker/library/node` can use the same reviewed base-image digest.

Initialize only the new slashing table using the CLI's `dynamodb meta-json --network hoodi
--slashingTable TABLE` output and `aws dynamodb put-item --cli-input-json file://meta.json`.
Its conditional write refuses an existing network binding. Do not reset a table to bypass this
check. Record the initialization in the resource log.

Create one access key for `terraform output -raw store_user_name` outside Terraform, write its
secret to a private file without printing it, and log the key identifier without the secret.
The key is scoped to these two tables and must be deleted after stopping every signer. The
infrastructure administrator can create/delete it; Terraform state must never hold its secret.

The simulation fixture generator accepts a third argument naming a private JSON file containing
`region`, `slashingTable`, `historyTable`, `accessKeyId`, and the absolute `secretAccessKeyFile`.
Generate the fresh bundle with `prepare.ts ENDPOINT RUNTIME_DIRECTORY STORE_CONFIG_JSON`, using
the NLB HTTPS endpoint. This configuration is for fresh AWS test tables only; custom endpoints
and certificate authorities are rejected by the deployment contract check.

Create `$SIM_RUNTIME/application.yml` with the pinned `signer_image: REPOSITORY@sha256:DIGEST`, then:

```sh
ANSIBLE_CONFIG=../../ansible/ansible.cfg ansible-playbook \
  -i "$INSTALL_DIR/inventory.json" deploy.yml -e "@$SIM_RUNTIME/application.yml"
```

Ansible checks the bundle against the exact table names, region, TLS and signing token before
launch. Containers run as UID 1000 with a read-only filesystem, dropped capabilities, host
networking and a bounded temporary filesystem. Systemd restarts a crashed process. Reruns must
not replace the bundle, passphrase, image or service definition. Keys and tokens remain private
local files and must not be included in Ansible output, test results or Git.

Wait for all three NLB targets to be healthy, then run the committed simulation suites. The
baseline API suite is shared with the file recipe and verifies signatures over the NLB. HA
checks use SSM port forwarding to verify each exact replica, preserving TLS certificate checks;
they do not open another public ingress port. Keep generated results outside Git and archive the
private resource-log changes. Summarize validation in the PR description.
Run bounded performance tests only after functional and persistence checks pass. Short tests on
burstable hosts do not establish production capacity or a sustained signing SLA.

## Cleanup

Stop all three services using `shutdown.yml`. Delete the store user's access key and log that
deletion. Apply a reviewed plan with `deletion_protection_enabled=false`, archive its lifecycle records, then
apply a reviewed destroy plan through `log-terraform.py`. Record the removal of ECR images,
temporary SSM transfer objects and implicit NLB resources. Verify resources by their exact IDs
before recording successful cleanup. Keep creation entries and the final empty remote state.

The shared state bucket is retained. Newly created AWS-managed DynamoDB/EBS KMS keys and the
ELB service-linked role may also remain; record these separately rather than claiming their
removal with the test stack. Remove local test credentials and encrypted runtime files only
after cleanup is verified. Never use these validator keys with a new empty store.
