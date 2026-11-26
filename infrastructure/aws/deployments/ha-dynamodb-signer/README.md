# ha-dynamodb-signer

Three signers across three AZs, shared DynamoDB tables, and an L4 NLB in `us-east-2`.
The default `tee = "nitro"` uses On-Demand `m7g.xlarge` enclave parents. The explicit
`tee = "none"` test mode uses three `t4g.micro` hosts with standard CPU credits and runs
the same signer container directly on each host. Both modes use Linux Arm64 images.
Each recipe owns its own VPC, public routes, Elastic IPs, SSM transfer bucket and Terraform state.
Use only disposable test keys/data: destroy removes application storage owned by the recipe.
The shared S3 Terraform state bucket and state versions remain.

[Admin setup and cleanup](./admin/README.md) · [Secrets uploader](./secrets-uploader/README.md) ·
[DevOps](./devops/README.md).

For the current non-TEE application test, follow the [host-trusted runbook](./HOST-TRUSTED.md).
It launches real signers using password-encrypted bundles, without waiting for Nitro/KMS delivery.
Host administrators are trusted with decrypted keys, TLS material, tokens and store credentials.
Compromising a host can therefore compromise the validator keys; container hardening does not
change that trust assumption. This is a basic integration test, not enclave isolation validation.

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
Host IAM roles have no table permissions. A separate store-only IAM user's credentials are held
inside the encrypted bundle. In host-trusted mode the running application and administrators can
read them. The infrastructure administrator still controls the tables. SSE at rest alone does
not make this an enclave-only database or protect history from a malicious administrator.

The NLB uses a TCP listener and TCP target group: no certificate or TLS termination on the NLB.
HTTPS `/upcheck` probes go through to each enclave; retain TLS 1.2 support and accept health
requests without requiring a particular Host header. Cross-zone routing is enabled. An NLB can
fail open when every target is unhealthy: the signer itself must refuse signing when not ready.
This is three fixed EC2 instances, not automatic instance replacement or a measured HA guarantee.
[AWS TCP passthrough](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/load-balancer-listeners.html),
[AWS NLB health checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/target-group-health-checks.html).

## Failure behavior with DynamoDB

Each signer uses the same regional slashing table and conditional writes. There is no signer
leader or signer voting quorum. A surviving signer can continue when its store is authoritative
and reachable; this differs from the PostgreSQL majority topology discussed elsewhere.

| Event | Required behavior |
| --- | --- |
| One process, host or AZ fails | Other healthy targets continue; NLB health detection and client retries may delay recovery |
| Two signer hosts fail | The last healthy signer may continue through the same DynamoDB store |
| Signers cannot reach one another | Each may sign if it can reach the same authoritative DynamoDB tables; conflicting duties remain excluded by conditional writes |
| A signer loses DynamoDB access | Slashable signing fails closed, including previously accepted requests; healthy peers can continue |
| Every signer loses its store or stops | No successful slashable signing, even if the NLB fails open |
| A host restarts | Conflicts remain rejected before replaying earlier successful requests |
| Region outage | Outside this topology's availability guarantee |

Process stops and blocked store access exercise application behavior; they do not establish
real AZ-outage recovery, automatic EC2 replacement, or a sustained performance guarantee.
