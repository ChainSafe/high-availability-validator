# Running on AWS Nitro

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-23:** nothing here has run in an enclave. The images build and the parent files run on Amazon Linux 2023 in Docker; the forwarder, datagram relay and stop request pass over vsock loopback. A signer cannot start on Nitro yet (no networked store, clock or KMS key release), so the first hardware run is the **probe**.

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
docker build --target enclave-probe -t remote-signer-probe .
nitro-cli build-enclave --docker-uri remote-signer-probe:latest --output-file probe.eif

# The forwarder: the same executable with its own Node.js, as files
sudo docker build --target parent --output type=local,dest=/opt/remote-signer .
/opt/remote-signer/bin/remote-signer --help
```

| Target          | For                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------- |
| `enclave-probe` | The hardware probe                                                                          |
| `enclave`       | The signer. Builds, but refuses to start on Nitro until store, clock and key release exist. |
| `parent`        | The forwarder's files                                                                       |

These images are **not reproducible** and use the stock `nitro-cli` kernel: their measurements are for testing only.

## Run the probe

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro --probe \
  --nitro.eif probe.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --port 9000
```

The forwarder connects the enclave to whatever it asks for. `--forward.allow` restricts it to a list (`host:port` for TCP, `host:port/udp` for UDP); check 5 uses it. Replace `<region>` below.

Expected log, in this order: `This is the probe image`, `Probe ready port=9000, tee=nitro`, `Forwarder ready host=127.0.0.1, port=9000, tee=nitro`. The first two come from inside the enclave, over vsock.

| #   | In a second shell                                                                                                                | Expected                                                                                     | Shows                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | `curl -s localhost:9000/`                                                                                                        | `"tee": "nitro"`, `"nsmDevice": true`, a kernel version, a clock source                      | Inbound path; Node runs on this kernel; what clock and entropy source the enclave has                       |
| 2   | `curl -s 'localhost:9000/attest?nonce=0a0b0c'`                                                                                   | `"ok": true`, `"format": "nitro-cose"`, a base64 `document` of a few kB                      | The addon reaches `/dev/nsm`                                                                                |
| 3   | `curl -s 'localhost:9000/tcp?host=kms.<region>.amazonaws.com&port=443'`                                                          | `"verified": true`, `"protocol": "TLSv1.3"`                                                  | Outbound TCP; TLS ends in the enclave; the enclave clock is inside the certificate's validity               |
| 4   | `curl -s 'localhost:9000/udp?host=169.254.169.123&port=123'`                                                                     | `"ok": true`, `"isServerReply": true`, `"originMatches": true`, small `serverMinusEnclaveMs` | Datagram relay; enclave clock against Amazon Time Sync (`169.254.169.123`, EC2 user guide; unauthenticated) |
| 4b  | `curl -s 'localhost:9000/tcp?host=time.cloudflare.com&port=4460'`, then `/udp?host=time.cloudflare.com&port=123`                 | `"verified": true`; a server reply                                                           | NTS key exchange and NTP are reachable from this network (08)                                               |
| 5   | Start again with `--forward.allow kms.<region>.amazonaws.com:443`, then `curl -s 'localhost:9000/tcp?host=example.com&port=443'` | `"ok": false`, `destination is not allowed`; the forwarder logs the refusal                  | The optional restriction                                                                                    |
| 6   | `nitro-cli describe-enclaves`                                                                                                    | One enclave, `"State": "RUNNING"`, `"Flags": "NONE"`                                         | Not in debug mode                                                                                           |
| 7   | Ctrl-C in the first shell, then `nitro-cli describe-enclaves`                                                                    | Forwarder exits 0 within seconds; `[]`                                                       | Stop request: the enclave ended by itself                                                                   |
| 8   | Start again, `kill -9` the forwarder, wait 10 s, `nitro-cli describe-enclaves`                                                   | `[]`                                                                                         | A signer does not outlive its forwarder                                                                     |

Keep the output of 1, 2 and 4, and the measurements from `build-enclave`: they answer open items O1, O4, O5, O8, O13, O14 of 05a.

Check 2 against the build: the document is a COSE_Sign1 structure whose payload holds `pcrs` (05a "Attestation"). PCR0, PCR1 and PCR2 must equal the measurements `build-enclave` printed.

## When it does not start

| Symptom                                                  | Look at                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nitro-cli run-enclave failed`                           | The lines that follow are `nitro-cli`'s own error output. Usual causes: allocator memory below `--nitro.memory`, CID in use.                                                                                                                              |
| `The signer did not accept connections within 120000 ms` | The enclave booted but the probe did not come up. Run it by hand with a console: `nitro-cli run-enclave --eif-path probe.eif --cpu-count 2 --memory 4096 --enclave-cid 16 --debug-mode --attach-console`. Debug mode zeroes the PCRs: for diagnosis only. |
| Console shows the kernel, then nothing from Node         | Node on the stock kernel (O14). The kernel line is the finding.                                                                                                                                                                                           |
| `No forwarder is listening on port 5002` on the console  | The enclave started without the forwarder, or with another CID than `--nitro.cid`                                                                                                                                                                         |

## Without hardware

`--tee mock` runs the same forwarder and the same enclave entry points as child processes over unix sockets:

```bash
remote-signer start --tee mock --probe --port 9000
```
