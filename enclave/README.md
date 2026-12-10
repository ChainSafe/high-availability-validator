# Running on AWS Nitro

[Hardware qualification results](../specs/research/nitro-kernel-hardware-results.md)
record the stock/custom probe runs on c6i, Graviton3 and Graviton4. For a custom
modules-disabled kernel, use [explicit EIF assembly](build/README.md); the
stock CLI builder always includes `nsm.ko`.

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-25:** the Node 26.13.1 probe boots with Linux 6.12.119 on c6i, Graviton3 and Graviton4; attestation and diagnostic KMS release/rejection pass. The 2026-12-01 clock policy accepts the observed x86 TSC selection; see the results above for the original finding and test limits. Node 24.22.3 remains QEMU-tested. The signer still needs networked store and attested KMS integration; diagnostic release is not that integration.

## File layout

| Location                      | Purpose                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| [`kernel/`](kernel/README.md) | Kernel build, configuration and validation                                         |
| [`build/`](build/README.md)   | Shared application EIF assembler, pinned AWS init and EIF toolchain                |
| [`test/`](test/README.md)     | Diagnostic images, C helpers, qualification tests and temporary-host orchestration |

The parent launcher lives in
[`packages/remote-signer/bin/nitro-parent.sh`](../packages/remote-signer/bin/nitro-parent.sh).
Docker exports it as `bin/remote-signer` beside the bundled Node binary.

The root Dockerfile builds application userspace and the parent runtime. Test
helpers are added only by diagnostic targets; the EIF assembler runs outside the
enclave and packs the selected kernel, AWS init and application filesystem.

## Parent instance

| Need                                                                    | Check                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Nitro instance with enclave support, Amazon Linux 2023, arm64 or x86_64 | `ls /dev/nitro_enclaves`                                           |
| `nitro-cli` and the allocator, memory and CPUs reserved for the enclave | `nitro-cli --version`, `systemctl status nitro-enclaves-allocator` |
| Docker with BuildKit                                                    | `docker buildx version`                                            |
| Host runtime libraries for the exported Node binary                     | `sudo dnf install -y libatomic libstdc++`                          |
| This repository at the commit under test                                | `git rev-parse HEAD`                                               |

The `parent` target exports Node, not its shared libraries. Amazon Linux supplies
glibc, `libstdc++`, and Node 26's `libatomic`; keep these host packages patched.
The enclave images include their own Debian runtime libraries.

## Build the diagnostic images

Two ways to turn the `enclave-probe` image into an EIF:

| EIF | Kernel | Built with | Use |
| --- | --- | --- | --- |
| Custom | Our 6.12, no `nsm.ko` | [`build/assemble.py`](build/README.md); steps in [`test/README.md`](test/README.md) | The supported combination. What the hardware qualification ran |
| Stock control | Nitro CLI's 4.14, below Node 24/26's documented support floor | `nitro-cli build-enclave`, below | Comparison only: tells a kernel problem from an image problem |

`nitro-cli build-enclave` cannot build the custom EIF: it always packs `nsm.ko`,
and AWS init aborts when our modules-disabled kernel refuses it. Running the
assembler in the normal build pipeline is [TODO 27](../TODO.md#image-build-and-release).

The stock control and the parent files, from the repository root, on the parent
(the image architecture must be the instance's):

```bash
# Enclave image → EIF with the stock kernel. Record the three measurements it prints.
docker build --target enclave-probe -t remote-signer-probe .
nitro-cli build-enclave --docker-uri remote-signer-probe:latest --output-file probe.eif

# The forwarder: the same executable with its own Node.js, as files
sudo docker build --target parent --output type=local,dest=/opt/remote-signer .
/opt/remote-signer/bin/remote-signer --help
```

| Target          | For                                                                                   |
| --------------- | ------------------------------------------------------------------------------------- |
| `enclave-probe` | The hardware probe                                                                    |
| `enclave`       | The signer. Builds; networked store and attested key release remain to be integrated. |
| `parent`        | The forwarder's files                                                                 |

Images built by `nitro-cli build-enclave` are **not reproducible** and use the stock kernel: their measurements are for testing only.

The diagnostic server and its kernel/KMS helpers live in
[`packages/remote-signer/test/probe/`](../packages/remote-signer/test/probe/).
The `enclave-probe` image compiles its separate test entry point with
`pnpm --filter @chainsafe/remote-signer build:probe`; the normal package build and
production CLI do not include the diagnostic command. The parent still uses
`start --probe` to launch that test image.

## Run the probe

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro --probe \
  --nitro.eif probe.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --port 9000
```

The forwarder connects the enclave to whatever it asks for. Replace `<region>` below.

Expected log, in this order: `This is the probe image`, `Probe ready port=9000, tee=nitro`, `Forwarder ready host=127.0.0.1, port=9000, tee=nitro`. The first two come from inside the enclave, over vsock.

| #   | In a second shell                                                                                                | Expected                                                                                     | Shows                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | `curl -s localhost:9000/`                                                                                        | `"tee": "nitro"`, `"nsmDevice": true`, a kernel version, a clock source                      | Inbound path; Node runs on this kernel; what clock and entropy source the enclave has                       |
| 2   | `curl -s 'localhost:9000/attest?nonce=0a0b0c'`                                                                   | `"ok": true`, `"format": "nitro-cose"`, a base64 `document` of a few kB                      | The addon reaches `/dev/nsm`                                                                                |
| 3   | `curl -s 'localhost:9000/tcp?host=kms.<region>.amazonaws.com&port=443'`                                          | `"verified": true`, `"protocol": "TLSv1.3"`                                                  | Outbound TCP; TLS ends in the enclave; the enclave clock is inside the certificate's validity               |
| 4   | `curl -s 'localhost:9000/udp?host=169.254.169.123&port=123'`                                                     | `"ok": true`, `"isServerReply": true`, `"originMatches": true`, small `serverMinusEnclaveMs` | Datagram relay; enclave clock against Amazon Time Sync (`169.254.169.123`, EC2 user guide; unauthenticated) |
| 4b  | `curl -s 'localhost:9000/tcp?host=time.cloudflare.com&port=4460'`, then `/udp?host=time.cloudflare.com&port=123` | `"verified": true`; a server reply                                                           | NTS key exchange and NTP are reachable from this network (08)                                               |
| 5   | `nitro-cli describe-enclaves`                                                                                    | One enclave, `"State": "RUNNING"`, `"Flags": "NONE"`                                         | Not in debug mode                                                                                           |
| 6   | Ctrl-C in the first shell, then `nitro-cli describe-enclaves`                                                    | Forwarder exits 0 within seconds; `[]`                                                       | Stop request: the enclave ended by itself                                                                   |
| 7   | Start again, `kill -9` the forwarder, wait 10 s, `nitro-cli describe-enclaves`                                   | `[]`                                                                                         | A signer does not outlive its forwarder                                                                     |

Keep the output of 1, 2 and 4, and the measurements printed by the assembler or by `build-enclave`: they answer open items O1, O4, O5, O8, O13, O14 of 05a.

Check 2 against the build: the document is a COSE_Sign1 structure whose payload holds `pcrs` (05a "Attestation"). PCR0, PCR1 and PCR2 must equal the measurements printed when the EIF was built.

## When it does not start

| Symptom                                                  | Look at                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nitro-cli run-enclave failed`                           | The lines that follow are `nitro-cli`'s own error output. Usual causes: allocator memory below `--nitro.memory`, CID in use.                                                                                                                              |
| `The signer did not accept connections within 120000 ms` | The enclave booted but the probe did not come up. Run it by hand with a console: `nitro-cli run-enclave --eif-path probe.eif --cpu-count 2 --memory 4096 --enclave-cid 16 --debug-mode --attach-console`. Debug mode zeroes the PCRs: for diagnosis only. |
| Console shows the kernel, then nothing from Node         | Node on the stock kernel (O14). The kernel line is the finding.                                                                                                                                                                                           |
| `No forwarder is listening on port 5002` on the console  | The enclave started without the forwarder, or with another CID than `--nitro.cid`                                                                                                                                                                         |

## Without hardware

The executable has no stand-in for the enclave. The tests have one: `--tee mock` on the test executable runs the same forwarder with the probe, or the signer, as a child process over unix sockets.

```bash
node --import tsx packages/remote-signer/test/utils/mock/cli.ts start --tee mock --probe --port 9000
```
