# single-file-signer

One non-TEE file signer, with an encrypted persistent EBS disk.
This non-TEE test uses On-Demand `t4g.micro` (Arm64/Graviton2, two vCPUs, 1 GiB RAM), in `us-east-2`.
Each recipe owns its own VPC, public routes, Elastic IPs, SSM transfer bucket and Terraform state.
Use only disposable test keys/data: destroy removes all storage owned by the recipe.

[Admin setup and cleanup](./admin/README.md) · [Secrets uploader](./secrets-uploader/README.md) ·
[DevOps](./devops/README.md).

Terraform provisions infrastructure only. Ansible bootstrap is invoked manually, is restricted to
admin/root, and preserves existing files and services on reruns. There is no public SSH or metrics
port. The file recipe serves application TLS on port 9000; the single Nitro recipe forwards that
port unchanged to the enclave. HA exposes TCP 443 and accepts host port 9000 only from the NLB.
TLS/bearer authentication must be enforced by the signer, not by the public security group.
Signing, public-key listing and attestation routes are protected when auth is configured;
`/upcheck` and `/healthcheck` are public health endpoints.

The application launch path includes a private ECR image repository and a digest-pinned image
with an encrypted file-backend bundle. Committed simulation suites exercise the API and host
lifecycle. No Nitro capability or allocator is enabled on this host.
