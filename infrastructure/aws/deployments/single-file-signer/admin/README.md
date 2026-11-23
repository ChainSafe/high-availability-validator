# Admin: single-file-signer

Run commands from this directory. Use Terraform >=1.9, AWS provider 6.73.x, and the
[shared Ansible dependencies](../../../ansible/README.md). Use a reviewed standard Amazon-owned
AL2023 Arm64 AMI in Ohio. Keep each installation's state and runtime files separate.
Unlike the colocated PostgreSQL recipe, these recipes create no administrator password/secret:
Terraform can use the infrastructure admin role; account root is not required.

Create an ignored `terraform.tfvars` containing only:

```hcl
ami_id = "ami-REPLACE_WITH_REVIEWED_ARM64_AMI"
bootstrap_admin_role_arn = "arn:aws:iam::ACCOUNT_ID:role/InfrastructureAdmin"
# Optional unique test- prefixed name, maximum 28 characters.
```

```sh
terraform init
terraform plan -out=test.tfplan
terraform apply test.tfplan
terraform output -json ansible_inventory > inventory.json
terraform output -json application_config > application-config.json
terraform output -raw endpoint
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json bootstrap.yml
```

Run bootstrap as the configured admin role or same-account root. It waits for SSM, checks the
inventory and host operating system, and installs prerequisites. Reruns do not restart services
or erase data. Terraform does not invoke Ansible. The private SSM transfer bucket permits root
and that admin role, with one-day expiry and no versioning. Its contents may include sensitive
transfers even for tasks marked `no_log`.

Bootstrap mounts the encrypted EBS data volume and installs Docker. Next follow
[Launch the file signer](#launch-the-file-signer) below.

## Launch the file signer

Supply a Linux Arm64 image built from the repository's `remote-signer` Docker target, published to
an operator-controlled registry, and pinned as `registry/repository@sha256:...`. The host must be
able to pull it (anonymous pull, or a prior admin registry login); this recipe grants no ECR access
and never publishes an image. Keep the image's `/usr/app` layout and default signer entrypoint.

Prepare `runtime/` locally with mode 0700. Using the existing signer CLI, create a bundle with
`--store.type file --store.dir /data`, fresh disposable validator keystores, a TLS certificate/key,
and a signing token supplied with `--api.token.signing`. Use the test network matching those keys,
for example `--network hoodi`. The certificate SAN must contain the public IP printed by Terraform;
a self-signed test certificate works when the client explicitly trusts it. Example bundle command,
using the built CLI from this admin directory:

```sh
node ../../../../../packages/remote-signer/bin/remote-signer.js bundle create \
  --out runtime/bundle.json --network hoodi --store.type file --store.dir /data \
  --importKeystores /absolute/path/to/fresh-test-keystores \
  --importKeystoresPassword /absolute/path/to/test-keystore-password.txt \
  --api.tls.cert runtime/server.crt --api.tls.key runtime/server.key \
  --api.token.signing runtime/signing-token.txt
```

Set `REMOTE_SIGNER_PASSPHRASE` privately in the CLI environment before that command. Create
`runtime/runtime.env` with the same value as one unquoted line:
`REMOTE_SIGNER_PASSPHRASE=your-random-test-passphrase`. Make both `bundle.json` and `runtime.env`
0600. Do not put passphrases in shell arguments, Terraform, inventory, or Git. Admin and host root
can decrypt this non-TEE test's bundle; that is an explicit test-only trust assumption.

Put only the pinned image reference in ignored `runtime/application.yml`:

```yaml
signer_image: registry.example/repository@sha256:REPLACE_WITH_64_HEX_DIGEST
```

```sh
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook \
  -i inventory.json deploy.yml -e @runtime/application.yml
```

The playbook checks the deployment marker and exact data volume, rejects changes to previously
installed image/bundle/passphrase, and validates the decrypted bundle inside a network-disabled
container. Only the approved file store at `/data`, TLS and a nonempty signing-token configuration
are accepted. It starts the signer as UID 1000 with a read-only container filesystem, no Linux
capabilities, metrics disabled, and persistent EBS storage. Reruns do not restart an active signer.
The local readiness/auth probes require HTTPS 200 on `/upcheck` and 401 for publicKeys without a
token. External clients must verify their trusted CA and certificate SAN; bearer tokens must never
be sent over plaintext HTTP. Token-enabled clients are needed for authenticated signing tests.

Do not use `deploy.yml` to update software or rotate runtime material; those operations belong to
a separate reviewed DevOps path. The file service stops gracefully on SIGTERM through Docker,
with a 60-second deadline before Docker's forced termination. State is kept on EBS across restarts.

## Clean up

First gracefully stop the application and its supervisor. For the file recipe, shutdown below
stops its systemd service and unmounts its disk. For Nitro, use the application's stop procedure
first; this infrastructure playbook refuses active enclaves rather than terminating them forcibly.

```sh
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json shutdown.yml
terraform destroy
```

Destroy removes this recipe's test disks/tables, instances, NLB if present, transfer bucket,
public IPs and network. Keep state until cleanup succeeds. No automatic timer cleans these up;
run destroy when the test ends. If bootstrap failed before writing its marker, inspect the host
before removing a potentially mounted disk. After successful destruction remove local runtime
secrets, saved plans and inventory. Never reuse these validator keys against a fresh empty store.

## Local checks

```sh
terraform fmt -check
terraform validate
terraform test
ANSIBLE_CONFIG=../../../ansible/ansible.cfg ansible-playbook -i inventory.json bootstrap.yml --syntax-check
```

Terraform tests use a mock provider and create no AWS resources. Live apply/bootstrap/destroy,
Nitro attestation, and HA failure tests still require the application artifacts and an AWS run.
