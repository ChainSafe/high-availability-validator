# File signer smoke test

Run from this directory, with Node 24, OpenSSL and the repository's dependencies and TypeScript
packages built (`pnpm install --frozen-lockfile`, then `pnpm --filter './packages/*' build` at the
repository root). Use the same source revision for the container image and these scripts.

After Terraform assigns the endpoint, create the test runtime **before** creating
`runtime/application.yml` or deploying the application:

```sh
node smoke.mjs prepare "$(terraform output -raw endpoint)"
```

This creates a private `runtime/` directory and refuses to overwrite an existing one. It generates
one random validator key, an encrypted bundle through the application's bundle CLI, a random
passphrase and signing token, and a seven-day self-signed TLS certificate covering the endpoint.
The key is not deposited or registered on Hoodi. These tests send requests only to this signer;
they do not publish blocks, attestations or signatures to the network. Never substitute a funded
validator key or reuse the test key with an empty store.

Follow the [deployment instructions](README.md) to publish the image and start the application.
Then run:

```sh
node smoke.mjs check "$(terraform output -raw endpoint)"
```

The client verifies the certificate and its endpoint SAN. It checks readiness, public health,
missing/wrong token rejection, the expected public key, a valid BLS block signature, an identical
retry, and HTTP 412 for a conflicting block at the same slot. It records the successful signature
in `runtime/receipt.json`. No passphrase or bearer token is printed or passed in command arguments.

Check that bootstrap/deploy reruns preserve the running application, then stop and restart through
the existing playbooks. Shutdown unmounts the disk; deploy checks and remounts the same EBS volume:

```sh
export ANSIBLE_CONFIG=../../../ansible/ansible.cfg
ansible-playbook -i inventory.json bootstrap.yml
ansible-playbook -i inventory.json deploy.yml -e @runtime/application.yml
node smoke.mjs check-restart "$(terraform output -raw endpoint)"
ansible-playbook -i inventory.json shutdown.yml
ansible-playbook -i inventory.json deploy.yml -e @runtime/application.yml
node smoke.mjs check-restart "$(terraform output -raw endpoint)"
```

`check-restart` requires the earlier receipt and attempts the **conflicting** block before replaying
the accepted block. Replaying first could recreate a lost slashing record and conceal data loss.
The conflicting request must still return 412; the original request must return the same valid
signature. Run this check again after an EC2 reboot to test systemd and EBS mounting at boot.
Recreate the fixture only for a new installation, not between the initial and restart checks.

This validates the single signer's deployment and persistent file store. It does not establish
TEE isolation, HA, host replacement recovery, or production readiness. The file recipe trusts
the host administrator with its keys, TLS key, passphrase and slashing history. It is intentionally
the first step before the single-Nitro/DynamoDB and three-Nitro/DynamoDB tests.

Finish with `shutdown.yml` and `terraform destroy` as described in the deployment README. Delete
the local runtime only after cleanup succeeds. Keep the Terraform state until AWS cleanup completes.
