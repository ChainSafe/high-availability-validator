# Enclave hardware tests

This is a diagnostic image and test procedure, not a signer deployment. Use only
test material. Results live in `specs/research/nitro-kernel-hardware-results.md`.

## Build inputs

- Kernel and **unmodified** command-line file: one successful Nitro kernel CI run,
  including its `build-inputs.json`, `build-info.txt`, configuration and checksums.
- AWS static init: bootstrap commit `f718dea60a9d9bb8b8682fd852ad793912f3c5db`.
- EIF builder: image-format commit `5bf1c75115160429a9e1a7575336f77e5808c79a`.
- Stock control: the parent CLI's kernel and matching `nsm.ko`, recorded by hash.
- Probe userspace: this branch's committed source and the CI manifest's Node image.

The shared [EIF builder](../build/README.md) owns AWS init, `eif_build` and its
Cargo lockfile. This directory adds diagnostic C helpers and test orchestration;
none of those helpers is required for an application EIF.
`bootstrap-parent.sh`, `build-parent.sh` and `assemble-parent.sh` provide the
repeatable parent steps. Build reservations are restored after compilation.

Run `pnpm lint`, `pnpm check-types`, and `pnpm test:unit` before building the probe.
The diagnostic TypeScript lives in `packages/remote-signer/test/probe/`. The
`enclave-probe` Docker target builds its separate entry point at
`packages/remote-signer/test-build/test/probe/run.js`; the hardware wrapper below
starts that entry point after collecting kernel facts.
Record baseline failures separately from changed-file checks. On macOS use OpenSSL
3, not the system LibreSSL, for the existing TLS fixtures. Native runtime checks
belong on Linux. The root Dockerfile's `test` target provides Linux validation.

The shared assembly boundary can be checked without Docker or AWS:
`python3 -m unittest discover -s enclave/test -p test_assembly.py`. These tests
replace external archive/EIF tools and check metadata, command-line preservation
and bootstrap contents; they do not claim to validate a real EIF.

## Build the diagnostic images

Run Docker directly from the repository root. The image architecture must match
the parent; `amd64` below becomes `arm64` for Graviton. Build the shared EIF tools first, then the test helper image. Both provide
artifacts for x86_64 and aarch64; the test layer adds `kernel-check` and `raw-vsock`.

```sh
mkdir -p enclave/test/out
docker build -f enclave/build/Dockerfile -t nitro-eif-tools enclave/build
docker build -f enclave/test/Dockerfile.tools -t nitro-hardware-tools enclave/test
docker build --platform linux/amd64 --target enclave-probe --build-arg NODE_IMAGE=<manifest-image> -t nitro-probe-base .
docker build --platform linux/amd64 -f enclave/test/Dockerfile.probe -t nitro-probe enclave/test
docker build --platform linux/amd64 --target parent --build-arg NODE_IMAGE=<manifest-image> --output type=local,dest=enclave/test/out/parent .
docker create --name nitro-probe-export nitro-probe
docker export --output enclave/test/out/rootfs.tar nitro-probe-export
docker image inspect nitro-probe
docker rm nitro-probe-export
```

Save the complete image-inspection JSON as `out/image-config.json`. Do not store
runtime secrets in image environment variables. With kernel inputs under
`out/kernel/` and the repository mounted at `/work`:

```sh
docker run --rm --mount type=bind,src=<absolute-repository>,dst=/work nitro-eif-tools python3 enclave/build/assemble.py --arch x86_64 --rootfs-tar enclave/test/out/rootfs.tar --image-config enclave/test/out/image-config.json --kernel enclave/test/out/kernel/bzImage --cmdline enclave/test/out/kernel/cmdline --init /tools/x86_64/init --name nitro-hardware-probe --version 1 --build-time 2026-11-25T00:00:00Z --hostname nitro-probe --output enclave/test/out/custom
nitro-cli describe-eif --eif-path enclave/test/out/custom/enclave.eif
```

For arm64 use `--arch aarch64`, `Image`, and `/tools/aarch64/init`. The metadata
above reproduces the qualification's diagnostic name, timestamp and hostname.
For a new run, record the metadata chosen for that run. The shared builder's
[layout and normalization rules](../build/README.md#image-contents) also apply to
these test images. Compare PCR0/1/2 with `describe-eif` and assemble twice to check
repeatability; raw outputs stay in the ignored run directory.

For the control, run the same script with the stock kernel and `--nsm-module`
pointing to its matching stock module. Reuse the custom command line, static init,
image configuration and rootfs tar. **The module is a necessary control difference**:
stock 4.14 cannot attest without it; our modules-disabled kernel aborts if it is
present. Custom bootstrap ramdisk 0 contains no `nsm.ko`.

## Run and collect

Use the normal forwarder command in `enclave/README.md`, with the newly assembled
EIF and exported parent executable. Require at least four times the EIF size in
enclave memory. Start with the control, then the custom kernel. Use debug mode
only to diagnose failures, and never authorize zero PCRs in KMS.

The image runs `kernel-check` after AWS init and before Node. It records actual
blocking/nonblocking `getrandom()` results, wall/monotonic time, a kernel-log
userspace marker, and the securityfs mount result. `/kernel` exposes the saved
startup facts, memory, cgroups, root-visible placement, and interface existence.
`/kmsg` reads the kernel ring buffer nonblockingly with explicit loss/truncation.

```sh
python3 enclave/test/parent-checks.py baseline --output evidence/custom-boot1
python3 enclave/test/parent-checks.py payloads --repetitions 10 --output evidence/custom-boot1
python3 enclave/test/parent-checks.py saturation --seconds 30 --output evidence/custom-boot1
python3 enclave/test/parent-checks.py flood --seconds 30 --output evidence/custom-boot1
```

Repeat baseline/payload checks for the control and baseline for a second custom
boot. Inspect forwarder logs, normal-mode flags, shutdown/SIGKILL outcomes and
debug consoles during the run; retain their conclusions in the result summary. Per-request failures do not skip independent tests.

`/bytes?n=N&seed=HEX` returns SHA-256(seed || uint32be(block-index)) blocks,
truncated to N bytes, with `x-sha256`. `POST /bytes` returns received length/hash.
Requests are capped at 8 MiB and four active payload responses. **The native
bridge writes only 16 KiB at a time**, so these HTTP checks alone do not qualify
large kernel writes. `raw-vsock` on port 9001 bypasses that bridge, sends the full
buffer in one initial `send()`, verifies upload bytes, and records successful
write lengths in `/tmp/raw-vsock.jsonl`. Its protocol is documented in the two
source files; the parent independently checks SHA-256 and byte counts.

Pressure tests use 64 concurrent parent sockets, stopped readers, resets and
reconnects, then verify recovery. The closed-port flood uses ordinary sockets:
it **cannot force the parent kernel to stop consuming virtqueue replies**. A
stable memory trace is evidence for this bounded workload, not a proof against
an adversarial parent kernel. No unpatched-kernel comparison or 24-hour drift run
belongs to this qualification.

## Attested KMS test

`GET /kms/recipient?nonce=HEX` creates a fresh RSA-2048 key in the probe and attests
its public key. The parent uses its instance role to call KMS Decrypt with this
document as Recipient, against test ciphertext made with the module's public
RSA-4096 key. `POST /kms/decrypt` accepts the returned CMS bytes once and reports
only the plaintext's SHA-256 and length. Private recipient keys and plaintext
never leave the probe. OpenSSL is included only in this diagnostic image.

Verify the attestation certificate chain against AWS's Nitro root, COSE signature,
nonce and PCR0/1/2 independently. Compare the plaintext digest with the known test
material. Repeat against a changed image and debug mode using the **same** KMS
policy; both must be denied. Test keys are scheduled for deletion after seven
days; record the exact retained-until date from AWS.

`nitro-root.pem` is the public certificate from AWS's
[Nitro root download](https://aws-nitro-enclaves.amazonaws.com/AWS_NitroEnclaves_Root-G1.zip).
The verifier pins its SHA-256 certificate fingerprint to the value in AWS's
[verification procedure](https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html).
Use `verify-attestation.py --attestation <json> --root enclave/test/nitro-root.pem
--measurements <measurements.json> --nonce <hex>`. The default requires issuance
within ten minutes. `--archived` explicitly verifies certificate validity at the
signed issuance time and makes no freshness claim. Run `test_attestation.py` with
the parent venv to check rejection cases against synthetic certificates.

`kms-parent.py --help` lists the test ciphertext, expected digest, role and EIF
measurement inputs. It verifies the document before requesting release, uses only
the parent's instance role, and saves no credentials or plaintext. For negatives,
pass the actual changed/debug measurements to the verifier while retaining the
original KMS policy; `--expect-denied` accepts only `AccessDeniedException`.

`launch.py start` runs the exported forwarder and saves its command, readiness,
normal/debug flags and exit status across SSM sessions. `stop` sends SIGINT;
`kill` sends SIGKILL and checks enclave state ten seconds later. The diagnostic
`--debug` option uses a recorded CLI wrapper instead of changing the application.
Inspect and terminate any remaining enclave after a failed boot or stop.

After `qualify-boot.sh custom /opt/nitro-hw/evidence/custom-1`, create the
measurement-bound test key through the saved Terraform plan. As its administrator,
export its public key and encrypt a public diagnostic string offline with
RSA-OAEP/SHA-256 (including MGF1 SHA-256). Record the plaintext length/SHA-256,
public-key hash and ciphertext hash. Transfer only the ciphertext and this JSON
to the parent using `remote.py`:

```json
{
  "keyArn": "arn:aws:kms:us-east-2:123456789012:key/<test-key-id>",
  "parentRole": "<qualification-parent-role-name>",
  "ciphertext": "/opt/nitro-hw/kms-inputs/ciphertext.bin",
  "expectedSha256": "<sha256-of-public-test-string>"
}
```

From the parent repository, run `bash enclave/test/assemble-changed.sh`, then
`python3 enclave/test/compare-parent.py --inputs /opt/nitro-hw/kms-inputs/inputs.json
--evidence /opt/nitro-hw/evidence`. The comparison script records each check's
output and exit status independently, preserving failures while continuing. It
tests release, graceful shutdown, a second normal boot, forwarder SIGKILL,
changed-image/debug denial, ARM zero-offset boot, and control saturation. Read
the individual JSON/log files: a successful orchestration command does not imply
every contained check passed. A 15-second debug-console timeout is intentional.

## Infrastructure and cleanup

`infrastructure/aws/tests/enclave/{x86,g3,g4}` each has its own local
state and shares the reviewed template. Supply explicit `name`, `ami_id`,
`instance_type`, `aws_account_id`, `region`, `availability_zone`, `admin_arn`, and later
`measurements` in private tfvars. Set `AWS_EXPECTED_ACCOUNT_ID`, `AWS_REGION`, and an absolute private `AWS_RESOURCE_LOG` path.
Credentials use the SDK credential chain (for example, your own `AWS_PROFILE`). Review a
saved plan, apply/destroy through `infrastructure/aws/tools/log-terraform.py`, and archive
the appended resource log after each operation. Never alter a plan's dependency
lock after saving it. No ingress, SSH keys, NAT gateway, database or validator keys.

`remote.py` uses the controller's configured credentials and SSM to reach only tagged
qualification hosts. It logs command IDs and temporary S3 objects, verifies
transfer SHA-256, and removes objects after transfers. Presigned URLs remain in
memory and are redacted from saved command output. Run it using the Ansible venv's
Python. Do not commit state, tfvars, credentials, presigned URLs or private keys.

Destroy promptly, inspect partial state on failures, verify resource absence
directly through AWS APIs, and append deletion records. Commit the methodology,
test cases, result summary, failures/limitations and build identities. Raw console
logs, command responses and per-request captures are temporary run output: do not
commit them or create a backup archive. Keep the append-only AWS resource ledger.

The guest-side `kms-parent.py` requires `--account-id` and `--region` explicitly; those identifiers
are safe to pass to the test host. Do not forward the controller profile or credential values.
