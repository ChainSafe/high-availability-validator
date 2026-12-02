# Admin: single-file-signer

Run infrastructure commands from this directory with Terraform >=1.10, AWS provider 6.73.x and
[Ansible dependencies](../../../ansible/README.md). This disposable non-TEE test uses one
`t4g.micro` Arm64 instance in Ohio, an 8 GiB root disk and a 1 GiB encrypted data disk. CPU credits
use standard mode, which throttles instead of billing surplus credits. Basic EC2 monitoring is
sufficient for this sanity check. The host administrator is trusted with keys and slashing history.

Use `export AWS_PROFILE=your-stage-profile` for this run. Refresh the existing session with
`aws sso login --profile your-stage-profile`. Supply a reviewed standard Amazon-owned AL2023 Arm64 AMI
and the full IAM role ARN (including the SSO role path, not the STS assumed-role ARN) in ignored
`terraform.tfvars`:

```hcl
ami_id = "ami-REPLACE_WITH_REVIEWED_ARM64_AMI"
bootstrap_admin_role_arn = "arn:aws:iam::ACCOUNT_ID:role/InfrastructureAdmin"
# Optional unique test- prefixed name, maximum 28 characters.
```

## Provision and configure

All cloud creations and deletions must be recorded in the committed
[resource log](../../../RESOURCE-LOG.md). The wrapper appends completions as they occur, including
partial failures, and records implicit EC2/VPC resources. Review and commit its log after each
apply or cleanup, before continuing. Never remove old entries. Record manual image publication too.
First use of encrypted EBS can also create the regional AWS-managed `alias/aws/ebs` KMS key;
the wrapper records that key and alias when newly created. They remain after teardown because
[AWS-managed keys cannot be deleted](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html).

```sh
terraform init -backend-config=backend.hcl -backend-config="key=deployments/single-file-signer/REPLACE_WITH_INSTALLATION_NAME.tfstate"
terraform plan -out=test.tfplan
python3 ../../../log-terraform.py test.tfplan
# Review and commit infrastructure/aws/RESOURCE-LOG.md before continuing.
terraform output -json ansible_inventory > inventory.json
terraform output -json application_config > application-config.json
terraform output -raw endpoint
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json bootstrap.yml
```

Set `TERRAFORM=/absolute/path/to/terraform` if it is not on PATH. Bootstrap uses the configured
administrator role over SSM, checks the host identity, mounts the exact EBS disk and installs
Docker. Standard AL2023 ships with [AWS CLI v2](https://docs.aws.amazon.com/linux/al2023/ug/awscli2.html).
No inbound SSH or metrics port is open. Reruns preserve data and active services. Terraform does
not invoke Ansible. The private SSM transfer bucket is restricted to the bootstrap administrator
and account root; temporary transfers expire after one day and can contain sensitive task data.

## Prepare and publish the application

Build the TypeScript packages at the repository root (`pnpm install --frozen-lockfile`, then
`pnpm --filter './packages/*' build`). Prepare the fresh test runtime using the committed
[simulation workflow](../../../../../packages/remote-signer/test/sim/README.md), before creating
`runtime/application.yml`. It generates an unregistered Hoodi key, encrypted bundle, TLS certificate
covering the endpoint, and signing token. Never use a funded validator key or put runtime files
in Terraform or Git. Docker excludes the infrastructure directory from the image context.

Terraform owns a private ECR Docker/OCI image repository. Publish the Linux Arm64 image from the
same source revision as the simulation tests. Keep its `/usr/app` layout and signer entrypoint:

```sh
SIGNER_REPOSITORY=$(terraform output -raw image_repository_url)
SIGNER_SOURCE=$(git rev-parse HEAD)
aws ecr get-login-password --region us-east-2 | \
  docker login --username AWS --password-stdin "${SIGNER_REPOSITORY%%/*}"
docker build --platform linux/arm64 --target remote-signer \
  --label "org.opencontainers.image.revision=$SIGNER_SOURCE" \
  --tag "$SIGNER_REPOSITORY:$SIGNER_SOURCE" ../../../../../
docker push "$SIGNER_REPOSITORY:$SIGNER_SOURCE"
SIGNER_DIGEST=$(aws ecr describe-images --region us-east-2 \
  --repository-name "${SIGNER_REPOSITORY#*/}" --image-ids "imageTag=$SIGNER_SOURCE" \
  --query 'imageDetails[0].imageDigest' --output text)
printf 'signer_image: "%s@%s"\n' "$SIGNER_REPOSITORY" "$SIGNER_DIGEST" > runtime/application.yml
# Append the published image digest to RESOURCE-LOG.md and commit the entry.
```

If Docker Hub is unreachable, add
`--build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:24-slim` to use its official-image mirror.
The explicit `remote-signer` target needs no native Nitro addon or EIF. Terraform does not build
or publish images. Tags are immutable; application deployment uses the image digest.

```sh
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook \
  -i inventory.json deploy.yml -e @runtime/application.yml
```

Ansible pulls using the instance role, which has pull-only access to this repository. It obtains
an [ECR token](https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-pull-ecr-image.html), uses
a temporary Docker configuration and removes it afterwards. It verifies the encrypted bundle
inside a container without networking, requires file storage at `/data`, TLS and signing tokens,
and runs as UID 1000 with a read-only root filesystem and dropped capabilities. Metrics stay off.
Readiness probes check HTTPS 200 and unauthorized public-key listing. External clients must verify
the CA and certificate hostname; do not disable TLS verification or send tokens over plaintext.

Run the simulation API, host lifecycle and opt-in performance suites in the linked workflow.
Deployment reruns reject changes to the approved image, bundle or passphrase; software upgrades
and credential rotation need a separate procedure. Graceful stop has a 60-second deadline before
Docker forces termination. Slashing history persists on the separate EBS disk.

## Clean up promptly

After tests, stop the application and unmount its disk before removing cloud resources:

```sh
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json shutdown.yml
terraform plan -destroy -out=destroy.tfplan
python3 ../../../log-terraform.py destroy.tfplan
# Record image removal with its repository, verify cleanup, and commit the log.
```

Destroy removes the instance, both disks, ECR repository and images, transfer bucket, public IP and
network. There is no automatic cleanup timer. Retain Terraform state until cleanup succeeds.
For a failed bootstrap, inspect whether the disk is mounted before teardown. Append deletion
entries; never delete creation history. Delete local runtime secrets after successful cleanup and
never reuse the validator key with an empty store.

Use the same state key for every operation on this installation. For existing local state,
follow the [S3 migration procedure](../../terraform-state/README.md) before running a plan.
Do not initialize an empty state for resources that already exist.

## Local checks

```sh
terraform fmt -check
terraform validate
terraform test
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json deploy.yml --syntax-check
```

Terraform tests use a mock provider and create no cloud resources. An application-container test
alone does not validate real SSM, AL2023, EBS mounting or systemd; the host simulation suite does.

Supply an ignored `backend.hcl` from `../../../backend.hcl.example` with the approved bucket and account; see the [state configuration guide](../../terraform-state/README.md).
