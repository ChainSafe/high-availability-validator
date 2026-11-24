# ha-dynamodb-signer

Three Nitro parents across three AZs, shared DynamoDB tables, and an L4 NLB.
All hosts are On-Demand `m7g.xlarge` (Arm64/Graviton3, four vCPUs), in `us-east-2`.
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

Bootstrap installs Nitro prerequisites, but does not launch a signer. The application branch
must supply the Arm64 parent/EIF, approved key release, bundle-held store credentials, and DynamoDB wiring;
see the [concise handoff and interface contract](../DYNAMODB-HANDOFF.md).
The host IAM role can read/write table bytes; application encryption and integrity checks inside
the enclave are required. SSE at rest alone does not make this an enclave-only database.

The NLB uses a TCP listener and TCP target group: no certificate or TLS termination on the NLB.
HTTPS `/upcheck` probes go through to each enclave; retain TLS 1.2 support and accept health
requests without requiring a particular Host header. Cross-zone routing is enabled. An NLB can
fail open when every target is unhealthy: the signer itself must refuse signing when not ready.
This is three fixed EC2 instances, not automatic instance replacement or a measured HA guarantee.
[AWS TCP passthrough](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/load-balancer-listeners.html),
[AWS NLB health checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/target-group-health-checks.html).
