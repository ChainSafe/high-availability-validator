# Single file signer: live AWS run, 2026-11-24

The first deployment and all nine API checks passed on a real AL2023 Arm64 `t4g.micro`
in `AWS_PROFILE_REDACTED`, `us-east-2`. Terraform created the deployment, Ansible configured it over
SSM and pulled the pinned image using the instance role, and the simulation client called the
public HTTPS endpoint with certificate validation enabled. This is a non-TEE test with one
fresh, unregistered Hoodi validator key. No signatures were broadcast.

| Input | Revision or configuration |
| --- | --- |
| Main used for rebase | `7497d51b351e5f42762ca625468446dc6037af20` |
| Application image source | `70589d27ad9e396a071f50728af32c9f1cf6c0bb` |
| Image digest | `sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c` |
| API simulation source | `9cbe03d` (application source unchanged since image build) |
| Passing host lifecycle source | `dd6e803` |
| Crash, final persistence and performance source | `89bab6d` |
| Terraform / AWS provider | `1.13.5` / `6.73.0` |
| Controller | macOS Arm64, Node `24.22.1`, Python `3.11.4`, Ansible Core `2.19.7` |
| Host | 2 vCPUs, 1 GiB instance RAM, encrypted 8 GiB root and 1 GiB data disks |

The captured API output is in [api.txt](./api.txt). It covers TLS trust and hostname checks,
plaintext refusal, bearer authentication, key listing, malformed inputs, signing/admin separation,
block/attestation/RANDAO BLS verification, retries, and double-sign/double-vote/surround-vote refusal.
[host.json](./host.json) records the initial instance, mounted volume, image and source revision.
Host assertions also confirmed the non-root, read-only container, dropped capabilities,
`no-new-privileges`, active/enabled systemd service and absence of a metrics listener.

The controller required a Python 3.11 virtual environment with the Ansible dependencies and
`OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES` on macOS. The deployment documentation includes these
requirements. The image build used the official Node image mirror in public ECR after Docker Hub
was unreachable. Initial application deployment finished with zero failed/unreachable tasks.

## Live outcomes

| Check | Result | Evidence |
| --- | --- | --- |
| HTTPS API behavior | 9 passed | [API output](./api.txt) |
| Container/disk configuration, idempotent bootstrap/deploy, graceful stop/remount, EC2 reboot | All 4 stages passed; 14m 23s overall | [Host TAP](./host.tap) |
| SIGKILL and automatic systemd replacement | Passed; 19.2s test including observations | [Crash TAP](./crash.tap) |
| Final retained-history check | Passed | [Persistence TAP](./restart.tap) |
| Protected retry performance baseline | 249 successes, 0 failures | [Performance JSON](./performance.json), [TAP](./performance.tap) |

Every recovery check rejected conflicting blocks, double votes and surround votes before retrying
either accepted duty, then verified the original signatures. Bootstrap/deployment reruns preserved
the running container ID and start time. Graceful redeployment and crash recovery created a new
container. The reboot check required a changed kernel boot ID, the expected EBS disk and a healthy
service. These are process/reboot tests, not sudden power-loss or storage-failure tests.

The [first host attempt](./host-first-attempt.txt) hit the original ten-minute controller deadline
while rerunning Ansible. No application assertion failed. The retry used twenty minutes per
playbook with a 45-minute suite bound and passed; the original failure remains in this report.
Task-name progress and child-process cancellation are now part of the test helper.

The performance workload used four concurrent clients for 10.10 measured seconds, repeatedly
requesting one already accepted block over persistent TLS from the macOS controller to Ohio's
public endpoint. It returned 24.64 successful requests/s, with p50 154.40ms, p95 203.03ms and
p99 238.03ms. Host metadata was captured before the lifecycle tests; the instance, image and disk
remained the same through the run. This is an end-to-end retry baseline, not fresh database-write
throughput or a production sizing result. Future architecture comparisons need the same workload
and load-generator placement, plus new reservations, many validators and sustained runs.

## Cleanup

Ansible stopped the signer and unmounted its disk. Terraform then destroyed all 25 managed
resources. At 06:56 UTC, [direct AWS checks](./cleanup.json) confirmed the instance was terminated
and both disks, public IP, network interface, VPC and its network resources, ECR repository,
transfer bucket, IAM role and instance profile were absent. Image removal and the temporary SSM
transfer objects are recorded with their containing repository/bucket in the resource log.

AWS implicitly created its regional EBS encryption key and `alias/aws/ebs` during first use.
Those remain and are logged: [AWS-managed keys cannot be deleted by customers](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html).
No customer-managed KMS key was created. Terraform state has zero managed resources remaining.

The private local runtime, test keys, TLS private key, token, passphrase, bundle, temporary Ansible
controller files, and the earlier local Docker fixture/container/volumes were removed. Sanitized
results and resource history remain committed. Terraform state is retained locally for audit.
The permanent creation/deletion record is [RESOURCE-LOG.md](../../../../../../infrastructure/aws/RESOURCE-LOG.md).

Account/operator details and endpoint/IP values in these published artifacts have been redacted; metrics and lifecycle outcomes are unchanged. Private originals are retained outside Git.
