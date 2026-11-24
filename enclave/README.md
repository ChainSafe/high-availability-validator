# Running on AWS Nitro

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-23:** nothing here has run in an enclave. The images build and the parent files run on Amazon Linux 2023 in Docker; the forwarder passes its tests over vsock loopback. A signer cannot start on Nitro yet: it has no KMS key release to open a bundle, and no networked store.

## Parent instance

| Need                                                                    | Check                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Nitro instance with enclave support, Amazon Linux 2023, arm64 or x86_64 | `ls /dev/nitro_enclaves`                                           |
| `nitro-cli` and the allocator, memory and CPUs reserved for the enclave | `nitro-cli --version`, `systemctl status nitro-enclaves-allocator` |
| Docker with BuildKit                                                    | `docker buildx version`                                            |
| This repository at the commit under test                                | `git rev-parse HEAD`                                               |

## Build

From the repository root, on the parent (the image architecture must be the instance's):

```bash
# Enclave image → EIF. Record the three measurements it prints.
docker build --target enclave -t remote-signer-enclave .
nitro-cli build-enclave --docker-uri remote-signer-enclave:latest --output-file signer.eif

# The forwarder: the same executable with its own Node.js, as files
sudo docker build --target parent --output type=local,dest=/opt/remote-signer .
/opt/remote-signer/bin/remote-signer --help
```

| Target    | For                   |
| --------- | --------------------- |
| `enclave` | The signer            |
| `parent`  | The forwarder's files |

These images are **not reproducible** and use the stock `nitro-cli` kernel: their measurements are for testing only.

## Run

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro \
  --nitro.eif signer.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --bundle <uri> --host 0.0.0.0 --port 9000
```

Expected log: the signer's own lines, from inside the enclave, then `Forwarder ready host=0.0.0.0, port=9000, tee=nitro`.

| Check                                                                          | Expected                                                                 |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `nitro-cli describe-enclaves`                                                  | One enclave, `"State": "RUNNING"`, `"Flags": "NONE"` (not in debug mode) |
| Ctrl-C, then `nitro-cli describe-enclaves`                                     | Forwarder exits 0 within seconds; `[]`: the signer stopped by itself     |
| Start again, `kill -9` the forwarder, wait 10 s, `nitro-cli describe-enclaves` | `[]`: a signer does not outlive its forwarder                            |

## When it does not start

| Symptom                                                  | Look at                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nitro-cli run-enclave failed`                           | The lines that follow are `nitro-cli`'s own error output. Usual causes: allocator memory below `--nitro.memory`, CID in use.                                                                                                                                |
| `The signer did not accept connections within 120000 ms` | The enclave booted but the signer did not come up. Run it by hand with a console: `nitro-cli run-enclave --eif-path signer.eif --cpu-count 2 --memory 4096 --enclave-cid 16 --debug-mode --attach-console`. Debug mode zeroes the PCRs: for diagnosis only. |
| Console shows the kernel, then nothing from Node         | Node on the stock kernel (05a O14). The kernel line is the finding.                                                                                                                                                                                         |
| `No forwarder is listening on port 5002` on the console  | The enclave started without the forwarder, or with another CID than `--nitro.cid`                                                                                                                                                                           |

## Without hardware

The executable has no stand-in for the enclave. The tests have one: `--tee mock` on the test executable runs the same forwarder with the signer as a child process over unix sockets.

```bash
pnpm vitest run --project e2e-mainnet packages/remote-signer/test/e2e-mainnet/mockPlatform.test.ts

# or by hand
REMOTE_SIGNER_PASSPHRASE=<passphrase> node --import tsx packages/remote-signer/test/utils/mock/cli.ts \
  start --tee mock --bundle ./bundle.json --port 9000
```
