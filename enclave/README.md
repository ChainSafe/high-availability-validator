# Running on AWS Nitro

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-24:** run once on hardware (us-east-2, m6g.xlarge, Amazon Linux 2023 arm64, nitro-cli 1.5.3). The probe passes every check below, and a signer in an enclave opens a bundle with [key release from AWS KMS](#key-release-with-aws-kms). A signer cannot finish booting on Nitro yet (no networked store on this branch): it stops at the store, after `Opened the bundles`.

## Parent instance

An instance type with Nitro Enclaves, launched with enclave support on (`--enclave-options Enabled=true`), Amazon Linux 2023, arm64 or x86_64. `--nitro.cpus 2` needs an instance with at least 4 vCPUs.

```bash
sudo dnf install -y aws-nitro-enclaves-cli aws-nitro-enclaves-cli-devel docker git
# The allocator reserves 512 MiB by default: the enclave needs --nitro.memory, 4096 here
sudo sed -i 's/^memory_mib:.*/memory_mib: 4096/' /etc/nitro_enclaves/allocator.yaml
sudo systemctl enable --now nitro-enclaves-allocator docker
```

| Check                                                 | Expected              |
| ----------------------------------------------------- | --------------------- |
| `ls /dev/nitro_enclaves`                              | The device exists     |
| `nitro-cli --version`                                 | A version             |
| `systemctl is-active nitro-enclaves-allocator docker` | `active` twice        |
| `git rev-parse HEAD`, in this repository              | The commit under test |

Run the commands below as root, from the repository root. The first `docker build` downloads Zig and can take ten minutes.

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

| Target          | For                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `enclave-probe` | The hardware probe                                                                                      |
| `enclave`       | The signer. Builds; on Nitro it opens its bundles and then stops at the store (no networked store yet). |
| `parent`        | The forwarder's files                                                                                   |

These images are **not reproducible** and use the stock `nitro-cli` kernel: their measurements are for testing only.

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

Keep the output of 1, 2 and 4, and the measurements from `build-enclave`: they answer open items O1, O4, O5, O8, O13, O14 of 05a.

Check 2 against the build: the document is a COSE_Sign1 structure whose payload holds `pcrs` (05a "Attestation"). PCR0, PCR1 and PCR2 must equal the measurements `build-enclave` printed.

## Key release with AWS KMS

The bundle is encrypted to the public key of a KMS key. KMS decrypts it only for an enclave that runs the measured image, on an instance with the named role. The bundle can be made on a machine with no network: all it needs from AWS is one file. Specification and sources: [04](../specs/remote-signer/04-secrets.md) "`aws-kms`", [05a](../specs/remote-signer/05a-tee-aws.md).

### 1. Build the signer image

On the parent, or any machine of the same architecture:

```bash
docker build --target enclave -t remote-signer-enclave .
nitro-cli build-enclave --docker-uri remote-signer-enclave:latest --output-file signer.eif > measurements.json
```

### 2. Provision KMS with Terraform and export its public key

Use the [AWS Terraform deployment](https://github.com/ChainSafe/high-availability-validator/blob/feat/aws-terraform/infrastructure/aws/deployments/BUNDLE-PROVISIONING.md) on `feat/aws-terraform`. Terraform creates the
RSA-4096 encryption key and owns its policy. Each parent role may decrypt only with the approved
image's PCR0/PCR1/PCR2 and that role's PCR3. The key administrator must be independent of the parent.
Run Terraform as the configured administrator; the signer CLI does not provision AWS resources.

In the deployment's admin directory, provide the approved measurements and apply the reviewed plan
using the deployment's resource-log procedure. Then export the public key on the connected machine:

```bash
jq '{enclave_measurements: .Measurements}' measurements.json > enclave.auto.tfvars.json
# Follow the deployment's documented Terraform plan/apply procedure.
aws kms get-public-key --region <region> --key-id "$(terraform output -raw kms_key_arn)" > public-key.json
```

Carry the exact `public-key.json` output to the offline bundle machine. Terraform never receives
validator keys, bundle plaintext, or store access-key secrets. The key is retained across image
upgrades; approve new measurements by updating Terraform's inputs and applying the policy change.

### 3. Make the bundle

On the machine that holds the validator keys. It needs `remote-signer` and `public-key.json`: no network, no AWS credentials.

```bash
remote-signer bundle create --out signer-bundle.json \
  --keyRelease.publicKey public-key.json \
  --network hoodi --store.type memory --api.generateTokens \
  --api.tls.cert cert.pem --api.tls.key key.pem \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt
```

One bundle holds everything: keys, network, store, TLS certificate and key, tokens. The bearer tokens are printed once.

### 4. Start

Copy `signer-bundle.json` to the parent. It is ciphertext: the parent can do nothing with it but pass it on.

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro \
  --nitro.eif signer.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --bundle ./signer-bundle.json --port 9000
```

Run it from the directory that holds `signer.eif` and the bundle. `Opened the bundles bundles=1, keys=<n>` in the log, a few seconds after the start, means key release worked. With `--store.type memory` the signer then stops with `✖ Store type memory loses slashing protection at every restart` and `✖ The signer exited with code 1 before it was ready`: the expected end of a test run on this branch.

### What to know

|                                                                    |                                                                                                                                                                                     |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The public key file is used as it arrives                          | `bundle create` does not check where it came from. Whoever replaces it on the way gets a bundle encrypted to their own key. Carry it yourself.                                      |
| Anyone with the public key can make a bundle the enclave will open | So the signer takes exactly one bundle per start: with two it could not tell yours from one the parent added.                                                                       |
| A new image has new measurements                                   | Run step 1, update the approved measurements in Terraform and apply its policy change. Retain the existing KMS key and bundle.              |
| Changing anything in the bundle                                    | Make the whole bundle again (step 3). An older bundle stays valid until the key or its policy changes.                                                                              |
| Whoever can change the key policy can read the bundle              | The administrator can give themselves `kms:Decrypt`. Locking that down is decision D-m (05a).                                                                                       |
| Debug mode                                                         | `start` never launches the enclave in debug mode, and Terraform rejects a debug enclave's all-zero measurements. The enclave's log reaches the forwarder's terminal either way. |

### When key release fails

Every message starts with `Bundle <uri>:`.

| Message                                                                                                     | Meaning                                                                                                                                         | Do                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key release aws-kms-nitro allows one bundle per start, and N were given`                                   | More than one `--bundle`                                                                                                                        | Make one bundle with everything in it                                                                                                                                                                                                              |
| `Bundle key release aws-kms needs AWS credentials`                                                          | The instance has no IAM role, or `--nitro.credentials none` was given                                                                           | Give the instance its role                                                                                                                                                                                                                         |
| `Forwarder refused kms.<region>.amazonaws.com:443: …`                                                       | The parent could not connect to KMS                                                                                                             | Security group, route or VPC endpoint (firewall-settings)                                                                                                                                                                                          |
| `AWS KMS Decrypt failed: AccessDeniedException: …`                                                          | The policy did not match: another image than the one measured, another role than `--role`, or the instance profile's ARN in place of the role's | Compare `nitro-cli describe-eif --eif-path signer.eif` with the policy (`aws kms get-key-policy`). CloudTrail shows the measurements KMS saw only for a `Decrypt` that succeeded (`additionalEventData.recipient`, base64): a denied one has none. |
| `AWS KMS Decrypt failed: InvalidCiphertextException: UnknownError`                                          | The bundle was made with another public key                                                                                                     | Make the bundle again from this key's `public-key.json`                                                                                                                                                                                            |
| `AWS KMS Decrypt failed: NotFoundException` / `DisabledException` / `KMSInvalidStateException`              | The key in the bundle's header does not exist in that region, is disabled or pending deletion                                                   | `remote-signer bundle inspect`; the key's state                                                                                                                                                                                                    |
| `AWS KMS Decrypt failed: … certificate …`, `ExpiredTokenException`, or a message about the signature's time | The enclave's clock is off, or the credentials are old                                                                                          | Restart the forwarder; probe check 4                                                                                                                                                                                                               |
| `AWS KMS returned the data key in plaintext to an attested request`                                         | The key policy lets the role decrypt without attestation: the parent can read the bundle                                                        | Review the Terraform-managed policy; no other statement may grant unconditional `kms:Decrypt`                                                                                                                                                               |
| `KMS recipient envelope … Structure: …`                                                                     | KMS's answer is not in the format the signer parses                                                                                             | Keep the whole line and report it                                                                                                                                                                                                                  |
| `Bundle decryption failed: wrong key or modified bundle`                                                    | Key release worked; the bundle file was changed after it was made                                                                               | Make the bundle again                                                                                                                                                                                                                              |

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
