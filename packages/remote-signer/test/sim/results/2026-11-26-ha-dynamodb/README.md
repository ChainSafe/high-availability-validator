# Live host-trusted HA DynamoDB validation — 2026-11-26

Deployment `test-ha-20261126` used `AWS_PROFILE_REDACTED`, account `ACCOUNT_ID_REDACTED`, Ohio:
three AL2023 Arm64 `t4g.micro` instances across three AZs, a TCP NLB, and separate regional
DynamoDB slashing/history tables. No enclaves were enabled. The exact image digest and
instance metadata are recorded in the JSON evidence. The server ran Node 26.13.1; the local
macOS Arm64 simulation client ran Node 24.22.1, below the repository's current minimum patch.
Only a fresh unregistered Hoodi key was used; no signatures were broadcast.

## Results

- `api.json`: all nine shared API cases passed through the NLB, including verified TLS,
  authentication, BLS signatures, retries, malformed requests, and slashing conflicts.
- `ha-initial.json`: six HA cases passed: per-replica history and container hardening;
  bootstrap/deploy idempotence; a concurrent cross-replica conflict race; operation with two,
  one, and zero healthy targets; SIGKILL recovery; separate DynamoDB records/history tables.
  Initial failures and their causes are preserved. The outage assertion expected 503 instead
  of the specified 500. A local cleanup race prevented the reboot case from starting.
- `ha-recovery.json`: all three selected cases passed after correcting the harness: exact
  replica history, loss/restoration of DynamoDB connectivity on one and all hosts, and real
  EC2 reboot with a changed boot ID. Remote sessions and host recovery cleanup completed.
  Together, the two runs cover all eight HA cases; this is not a claim that the first run passed.
- `performance.json`: 352 successful identical protected-block retries, zero errors, four
  persistent TLS connections, 10.06 seconds: 35.00 requests/second, p50 113.18 ms,
  p95 135.00 ms, p99 158.60 ms. Host observations were captured at the start of the recovery
  suite, before its reboot; image and instance identities were unchanged.

The race returned 200/412/200 for two identical proposals competing with a conflicting one.
Every replica subsequently rejected the losing root. Each stop transition took about 27 seconds
including the stop command and NLB detection. An unavailable store returned HTTP 500 with
`STORE_UNAVAILABLE`, including for previously accepted requests. Conflicts were checked before
accepted retries after recovery, so retries could not recreate missing history and hide data loss.

## Limits

These are functional infrastructure simulations and a short client-observed performance sample.
The performance workload retries one existing duty; it does not measure fresh durable writes,
many validators, sustained CPU credits, or maximum throughput. Persistent connections do not
prove even NLB traffic distribution. Per-replica correctness was checked separately over SSM.

Process stops and one EC2 reboot do not simulate an entire AZ or region failure. This fixed fleet
has no automatic host replacement. DynamoDB supplies the authoritative conditional writes;
there is no signer majority quorum, so one reachable healthy signer may continue safely while
it can access that same store. Host administrators remain trusted in this non-TEE profile.

Creation and cleanup records are retained in [the resource log](../../../../../../infrastructure/aws/RESOURCE-LOG.md).
The shared S3 state foundation is retained independently of this disposable deployment.

## Cleanup and Terraform follow-up

All 54 Terraform-managed test resources were destroyed. `cleanup.json` records 25 independent
checks, including terminated EC2 instances, absent root volumes/EIPs/interfaces/VPC, deleted NLB,
tables, ECR repository, transfer bucket and IAM identities, plus empty encrypted remote state.
The store access key was deleted before teardown; local private runtime material was removed
after verification. Creation entries remain in the resource log alongside deletion entries.

The shared state bucket and its six managed foundation resources remain. The AWS-managed
DynamoDB key/alias and ELB service-linked role remain as documented account-level resources.
Three EBS grants had retired; four DynamoDB service grants were still present pending AWS
retirement, with their exact identifiers recorded. The pre-existing AWS-managed EBS key remains.

The first cleanup plan exposed a provider drift issue: an attached EIP changed the refreshed
`associate_public_ip_address` attribute and proposed replacing all three instances. That plan
was never applied. The EC2 module now ignores subsequent changes to this launch-only setting;
the explicit EIP resource still manages the association. The corrected live plan changed only
the two requested deletion-protection flags, with zero replacements. Terraform validation and
all four HA mock cases passed. The mock fixture now pins its Nitro mode, avoiding interference
from the local host-mode tfvars (which had triggered a Terraform 1.13.5 assertion-evaluation crash).

Account/operator details and endpoint/IP values in these published artifacts have been redacted; metrics and lifecycle outcomes are unchanged. Private originals are retained outside Git.
