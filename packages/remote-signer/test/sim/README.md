# Live simulation suites

These opt-in Node test-runner suites make real HTTPS calls to a deployed signer. They are outside
the unit/e2e project globs and do not require a new root Vitest configuration. Run through the
repository's existing `tsx` dependency. No test here deposits keys or broadcasts signatures to an
Ethereum network. Use only the fresh fixture produced by `prepare.ts`.

The separate opt-in `terraformState.test.ts` suite checks the live shared S3 state foundation,
including competing Terraform locks. It needs no signer fixture; see the
[state deployment workflow](../../../../infrastructure/aws/bootstrap/terraform-state/README.md#live-validation).


AWS host suites require `AWS_REGION`, `AWS_EXPECTED_ACCOUNT_ID`, an absolute `SIM_INVENTORY` JSON
path, `SIM_DEPLOYMENT_DIR` pointing to the Terraform recipe root, and a private `AWS_RESOURCE_LOG`
JSONL path. `SIM_RUNTIME` selects the fixture and output directory. Credentials use the normal AWS
chain, including an operator's optional `AWS_PROFILE`; no profile name or state backend is assumed.
Set `TF_DATA_DIR` to the installation's initialization directory when it is outside the recipe.
The account pin is checked against STS before disruptive host tests. Inventory role/resource checks
remain in place. Neither suite reads Terraform's internal backend metadata or writes a Git-tracked log.

## HA DynamoDB on trusted hosts

Use the [three-host runbook](../../../../infrastructure/aws/deployments/ha-dynamodb-signer/HOST-TRUSTED.md)
to provision `tee = "none"`, initialize fresh tables, and prepare a bundle with the optional
third `prepare.ts` argument. Set `SIM_DEPLOYMENT_DIR` to that installation's Terraform root,
`SIM_RUNTIME` to its fixture, and your own AWS credentials. Activate the Ansible virtual
environment, put `session-manager-plugin` on PATH, and set `TERRAFORM` if needed.

```sh
# Shared API assertions through the NLB; writes the baseline receipts first.
pnpm exec tsx --test packages/remote-signer/test/sim/fileSigner.test.ts
pnpm exec tsx --test packages/remote-signer/test/sim/haDynamoDb.test.ts
SIM_PERF=1 SIM_SECONDS=10 SIM_CONCURRENCY=4 SIM_RUN_LABEL=ha-dynamodb-arm64 \
  pnpm exec tsx --test packages/remote-signer/test/sim/performance.test.ts
```

The HA suite checks every replica through SSM port forwarding, with TLS CA and endpoint-name
verification. It checks shared block/attestation history, concurrent conflicting proposals,
container hardening, idempotent Ansible reruns, NLB behavior with two/one/zero working targets,
store connectivity loss on one/all hosts, process crash recovery, and an actual EC2 reboot.
Store outages reject both accepted retries and conflicting requests. Three host-trusted signers
using DynamoDB have no signer voting quorum: one remaining healthy signer can continue.

The suite restores its firewall rules and services and closes its test sessions in cleanup.
It appends session creation/termination and reboot events to `AWS_RESOURCE_LOG`; archive that private journal
after the run. Keep `ha-results.json` in the ignored runtime directory or private artifact storage.
Do not commit run output. NLB convergence timings include SSM control latency and are observations, not
an availability SLA. SSM tunnels validate replica correctness; use the public NLB path for the
performance run. Preserve the HA host metadata alongside that result. A process stop is not an
AZ outage, and the short performance workload still measures retries rather than fresh writes.

From the repository root, install dependencies and build the application:

```sh
pnpm install --frozen-lockfile
pnpm --filter './packages/*' build
export AWS_PROFILE=your-profile
export AWS_REGION=us-east-2
export AWS_EXPECTED_ACCOUNT_ID=123456789012
export SIM_DEPLOYMENT_DIR="$PWD/infrastructure/aws/deployments/single-file-signer/admin"
export SIM_INVENTORY=/absolute/private/installation/inventory.json
export SIM_RUNTIME=/absolute/private/installation/runtime
export AWS_RESOURCE_LOG=/absolute/private/installation/resource-events.jsonl
```

For AWS lifecycle tests, activate the deployment's Ansible virtual environment first. On macOS
also set `OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES` as documented in its controller setup.

Follow the deployment README to provision and bootstrap a host, using the optional resource-journaling
wrapper. Prepare the runtime after its endpoint exists and before creating `runtime/application.yml`:

```sh
pnpm exec tsx packages/remote-signer/test/sim/prepare.ts \
  "$(terraform -chdir="$SIM_DEPLOYMENT_DIR" output -raw endpoint)" "$SIM_RUNTIME"
```

Preparation refuses to overwrite a directory. It generates a random unregistered Hoodi validator
key, creates its encrypted bundle through the real CLI, writes a signing token and passphrase to
private files, and issues a seven-day self-signed certificate covering the endpoint. It removes the
temporary keystore/password files after bundle creation. Do not print, commit or upload the local
runtime except for the files explicitly installed by the deployment. Never reuse a fixture with
an empty store, and never recreate it between the baseline and persistence checks.

Publish the image and run `deploy.yml`, then run the suites **in this order**, not concurrently:

```sh
pnpm exec tsx --test packages/remote-signer/test/sim/fileSigner.test.ts
pnpm exec tsx --test packages/remote-signer/test/sim/fileSignerHost.test.ts
pnpm exec tsx --test packages/remote-signer/test/sim/fileSignerCrash.test.ts
pnpm exec tsx --test packages/remote-signer/test/sim/fileSignerRestart.test.ts
```

| Suite               | Live behavior checked                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fileSigner`        | CA/SAN verification; no plaintext API; health; missing/wrong tokens; key listing; malformed messages; unknown key; forged signing root; signing/admin separation; block/attestation/RANDAO BLS verification; retries; double-sign, double-vote and surround-vote refusal |
| `fileSignerHost`    | AWS administrator identity; deployment marker; expected EBS volume; XFS mount; container UID/read-only root/capabilities; disabled metrics; systemd service; idempotent bootstrap/deploy; graceful stop/remount; EC2 reboot and recovery                                 |
| `fileSignerCrash`   | SIGKILL of the signer container; systemd automatic replacement; healthy service and retained block/attestation history before retries |
| `fileSignerRestart` | Conflicting blocks and attestations rejected **before** retries; original signatures unchanged                                                                                                                                                                           |

The host suite intentionally changes the test host: it reruns Ansible, stops/restarts the signer,
and reboots EC2. It requires the initial API suite's receipt and the deployment's exact administrator
role. It does not provision or destroy infrastructure. Run it only against this disposable recipe.
SSM-backed Ansible runs can be slow: each playbook has a 20-minute deadline, and the host suite
has a 45-minute deadline. Suite cancellation also stops its active Ansible child process. Task
names are printed as progress without exposing module output or runtime secrets.
The separate crash suite also requires the deployment's administrator identity and original
fixture receipts. It kills only the named test signer, then waits for automatic recovery. This
tests process-crash recovery; it does not simulate an EBS failure or sudden loss of host power.
The standalone restart suite is also useful after an independently controlled restart. Checking a
conflict first prevents a retry from recreating a lost reservation and hiding data loss.

For a local container run, prepare against its HTTPS port (for example `https://127.0.0.1:19000`),
set `SIM_RUNTIME` to that fixture directory, and run the API suite. Restart the container with its
same data volume before running the restart suite. The AWS host suite requires a real AL2023 host;
a local container does not establish SSM, systemd, EBS or reboot behavior.

## Performance

Run functional and persistence checks first. Performance is separately opt-in and bounded:

```sh
SIM_PERF=1 SIM_SECONDS=10 SIM_CONCURRENCY=4 SIM_RUN_LABEL=file-arm64 \
  pnpm exec tsx --test packages/remote-signer/test/sim/performance.test.ts
```

The initial workload repeats the accepted block for one validator. It measures the protected retry
path, not fresh durable writes or full validator duty throughput. TLS sessions are warmed, response
status and signature are checked for every request, and a BLS signature is verified per worker
before measurement. The result records successes, failures, throughput and p50/p95/p99/max latency
in a bounded histogram. It includes client architecture/runtime, concurrency, duration, and the
host observation (instance type/AMI, CPU architecture/count, memory, image digest/source revision)
when the AWS host suite has produced one. Results are written under ignored `SIM_RUNTIME`.
Store reviewed reports as private/CI artifacts; `test/sim/results/` is also ignored. Missing host metadata
means the run is not sufficient for an architecture comparison.

Use the same source, key count, request mix, concurrency and load-generator placement when comparing
non-TEE, single Nitro/DynamoDB, and HA Nitro/DynamoDB deployments. Keep TLS and persistence enabled.
Record enclave CPU/RAM, database mode and region, NLB usage, and clock settings in those later
fixtures. A burstable host in standard credit mode can throttle: its timing is a sanity check,
not a fixed-performance CPU comparison. Internet round trips and client saturation also affect
these measurements. The closed-loop runner is not an open-loop deadline/SLA test.

Next workloads need separate fresh keys and persistent state: many validators with new block and
attestation reservations; identical concurrent requests; conflicting requests across replicas;
dependency outages and recovery; credential renewal; and a sustained run. Avoid benchmarking only
retries and calling it database write performance. Nitro suites also need the EIF, attested KMS
key release, DynamoDB adapters and bundle-held store credentials before they can claim meaningful
results. Boot-only KMS credentials do not require runtime refresh; test expiry/refresh if temporary
credentials are later used for the running database client.

After each run, retain reviewed results outside Git and append resource deletion events to the committed
cloud log while tearing down resources through the deployment workflow. Delete private fixture
files after successful cleanup; preserve the lifecycle log permanently.

Commit test cases, helpers and run instructions. Generated JSON, TAP, transcripts, host inventories
and benchmark reports are runtime artifacts and must not be committed. Summarize relevant validation
in the PR description. Lifecycle events go to the explicitly selected private `AWS_RESOURCE_LOG`, independent of source control.
