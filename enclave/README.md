# Running on AWS Nitro

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-24:** nothing here has run in an enclave. The images build and the parent files run on Amazon Linux 2023 in Docker; the forwarder, datagram relay and stop request pass over vsock loopback. KMS key release is built and has run against a fake KMS only. A signer cannot finish booting on Nitro yet (no networked store), so the first hardware run is the **probe**, and the second is [key release](#key-release-with-aws-kms), which ends at the store.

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

Specification, sources and the format of KMS's answer: [04](../specs/remote-signer/04-secrets.md) "`aws-kms`" and "`aws-kms-nitro`". This run answers open items O2 and O9 of 05a. It uses a key and a bundle made for the test: no real validator key.

What happens: the enclave makes an RSA key pair, gets an attestation document for the public key from the hypervisor, and calls KMS `Decrypt` with it through the forwarder, signed with the parent's instance-role credentials. KMS checks the document against the key policy and returns the bundle's data key encrypted to the enclave's key.

### 1. Measurements

```bash
docker build --target enclave -t remote-signer-enclave .
nitro-cli build-enclave --docker-uri remote-signer-enclave:latest --output-file signer.eif   # prints PCR0, PCR1, PCR2
nitro-cli describe-eif --eif-path signer.eif                                                 # the same three, later

# PCR3: SHA-384 of 48 zero bytes followed by the ARN of the parent's IAM role (AWS, "Cryptographic attestation")
ROLE_ARN="arn:aws:iam::<account>:role/<parent instance role>"
python3 -c "import hashlib,sys; h=hashlib.sha384(); h.update(b'\0'*48); h.update(sys.argv[1].encode()); print(h.hexdigest())" "$ROLE_ARN"
```

The role ARN is the role's, not the instance profile's and not the assumed-role ARN of a session.

### 2. KMS key and policy

A symmetric encryption key (the default of `aws kms create-key`), in the parent's region. Run this as the administrator named in the policy, on a machine that is not the parent.

`key-policy.json`. `<measurements>` is one of the two blocks below.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "Release to the attested enclave",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<account>:role/<parent instance role>" },
      "Action": "kms:Decrypt",
      "Resource": "*",
      "Condition": {
        "StringEqualsIgnoreCase": { "<measurements>": "..." },
        "StringEquals": { "kms:EncryptionContext:remote-signer-bundle": "1" }
      }
    },
    {
      "Sid": "Wrap data keys for new bundles",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<account>:role/<bundle creator>" },
      "Action": "kms:Encrypt",
      "Resource": "*",
      "Condition": { "StringEquals": { "kms:EncryptionContext:remote-signer-bundle": "1" } }
    },
    {
      "Sid": "Administer the key",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<account>:role/<key administrator>" },
      "Action": [
        "kms:DescribeKey",
        "kms:GetKeyPolicy",
        "kms:PutKeyPolicy",
        "kms:ScheduleKeyDeletion",
        "kms:CancelKeyDeletion"
      ],
      "Resource": "*"
    }
  ]
}
```

Production measurements (enclave started without `--debug-mode`):

```json
"kms:RecipientAttestation:ImageSha384": "<PCR0>",
"kms:RecipientAttestation:PCR1": "<PCR1>",
"kms:RecipientAttestation:PCR2": "<PCR2>",
"kms:RecipientAttestation:PCR3": "<PCR3>"
```

Debug-mode measurements, as AWS documents them. A debug enclave reports every PCR as zeros (AWS, "Cryptographic attestation"), and AWS's own tutorial pins that value for a first test (`aws-nitro-enclaves-sdk-c`, `docs/kmstool.md`). It releases the key to **any** image started in debug mode on that role: a throwaway key and a test bundle only. The forwarder cannot use it today: it has no way to launch in debug mode (step 4).

```json
"kms:RecipientAttestation:ImageSha384": "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"
```

```bash
aws kms create-key --region <region> --description "remote-signer key release test" --policy file://key-policy.json
# → KeyMetadata.Arn is the --keyRelease.keyId below
```

| Rule                                                                                                                                  | Why                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The parent's role gets `kms:Decrypt` with the conditions and nothing else: no `kms:Encrypt`, `kms:GenerateDataKey*`, `kms:ReEncrypt*` | Whoever can wrap a data key can make a bundle the signer will open. AWS's tutorial gives the instance role `kms:Encrypt`: do not copy that part. |
| No statement for the account root (`arn:aws:iam::<account>:root`)                                                                     | That statement lets IAM policies grant any action on the key, including an unconditioned `kms:Decrypt` (AWS, "Default key policy")               |
| The key administrator is the principal that creates the key                                                                           | KMS refuses a policy that would lock its caller out of `PutKeyPolicy`, unless `BypassPolicyLockoutSafetyCheck` is set                            |
| The administrator can still change the policy and so release the key                                                                  | Locking that down is decision D-m (05a "Locking the policy"). Not for a first test.                                                              |
| Values in one condition key are alternatives, keys are all required                                                                   | Two measurements per key during an upgrade                                                                                                       |

### 3. Bundle

On the operator machine, signed in to AWS as `<bundle creator>` (environment variables, a profile or SSO: the AWS SDK's usual lookup):

```bash
remote-signer bundle create --out test-bundle.json \
  --keyRelease.type aws-kms --keyRelease.keyId <key ARN> \
  --network hoodi --store.type memory --api.generateTokens \
  --api.tls.cert cert.pem --api.tls.key key.pem \
  --importKeystores ./test-keystores --importKeystoresPassword ./password.txt
remote-signer bundle inspect test-bundle.json    # keyRelease: type aws-kms, keyId, region
```

Copy `test-bundle.json` to the parent. `--store.type memory` is refused later on purpose: it is where this run ends.

### 4. Start

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro \
  --nitro.eif signer.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --bundle ./test-bundle.json --port 9000
```

`start` never launches the enclave in debug mode, so this run needs the production measurements. The enclave's log reaches this terminal through the forwarder either way: debug mode is not needed to see why key release failed.

Expected log, in this order:

| Line                                                                         | Meaning                                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Read the instance role credentials for the signer role=…, expiration=…`     | The forwarder read them from the metadata service and will send them to the enclave                                                              |
| `Opened the bundles bundles=1, keys=<n>`                                     | **Key release worked**: KMS accepted the attestation document, and the signer parsed and decrypted its answer. O2 is answered for this response. |
| `✖ Store type memory loses slashing protection at every restart. Tests only` | The expected end of this run. With a `file` store: `Store type file is not available with --tee nitro`.                                          |

Then, in CloudTrail (event `Decrypt`, source `kms.amazonaws.com`): `additionalEventData.recipient` shows `attestationDocumentEnclaveImageDigest` and `attestationDocumentEnclavePCR1`…`PCR4` as KMS read them (AWS KMS, "Monitoring requests for Nitro enclaves"). Compare them with step 1.

### 5. When key release fails

Every message starts with `Bundle <uri>:`.

| Message                                                                                                                                               | Meaning                                                                                                                                                                                                                                                            | Do                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Bundle key release aws-kms needs AWS credentials`                                                                                                    | The launch configuration carried none                                                                                                                                                                                                                              | Start without `--nitro.credentials none`; the instance needs an IAM role                                                             |
| `Forwarder refused kms.<region>.amazonaws.com:443: …`                                                                                                 | The parent could not connect to KMS                                                                                                                                                                                                                                | Security group, route or VPC endpoint (firewall-settings); probe check 3                                                             |
| `AWS KMS Decrypt failed: … certificate …` or `… does not match certificate's altnames`                                                                | TLS to KMS failed inside the enclave: wrong server behind the name, or the enclave clock is outside the certificate's validity                                                                                                                                     | Probe checks 3 and 4                                                                                                                 |
| `AWS KMS Decrypt failed: AccessDeniedException: …`                                                                                                    | The policy did not match. In the usual order of causes: a PCR differs (another build, another architecture, a debug enclave against a production policy); PCR3 was computed from the wrong ARN; the principal is not the instance role; the key ARN is another key | CloudTrail shows the PCRs KMS saw. Compare with `describe-eif` and step 1.                                                           |
| `AWS KMS Decrypt failed: InvalidCiphertextException`                                                                                                  | The wrapped data key or its encryption context is not what KMS encrypted: a damaged bundle, or one not made by `bundle create`                                                                                                                                     | Make the bundle again                                                                                                                |
| `AWS KMS Decrypt failed: IncorrectKeyException` / `NotFoundException` / `DisabledException` / `KMSInvalidStateException`                              | The header names a key that did not wrap this bundle, does not exist in that region, is disabled, or is pending deletion                                                                                                                                           | `bundle inspect`; the key's state                                                                                                    |
| `AWS KMS Decrypt failed: ValidationError …`, or any error not in this table                                                                           | KMS refused the request itself. How KMS reports an attestation document it does not accept (signature, age, public key size) is **not verified**: whatever it says is the finding for O9 and O4                                                                    | Keep the full message                                                                                                                |
| `AWS KMS Decrypt failed: ExpiredTokenException` / `UnrecognizedClientException` / `IncompleteSignature`, or a message about the signature or its time | The credentials are wrong or old, or the enclave clock is off: a request signature carries a timestamp. The exact error for a wrong clock is **not verified**.                                                                                                     | Restart the forwarder (it reads fresh credentials); probe check 4 for the clock                                                      |
| `AWS KMS returned the data key in plaintext to an attested request`                                                                                   | KMS ignored the attestation and the policy allowed the role without it. The bundle is readable by the parent.                                                                                                                                                      | Fix the policy: the `kms:Decrypt` statement must carry the `kms:RecipientAttestation` conditions and no other statement may grant it |
| `AWS KMS returned no CiphertextForRecipient`                                                                                                          | KMS answered without the encrypted data key                                                                                                                                                                                                                        | Keep the message: not expected with a valid document                                                                                 |
| `KMS recipient envelope … (at byte N). Structure: <n> bytes: 0:30/open 2:06/9=… …`                                                                    | **The finding for O2**: KMS's answer is not the structure the parser was written against. The outline lists each element as `offset:tag/length`, with object identifiers. It contains no key material.                                                             | Keep the whole line. The parser (`src/bundle/cms.ts`) is then changed to that structure, with the outline as a new test vector.      |
| `KMS recipient envelope is not encrypted to this signer's key` / `content does not decrypt`                                                           | The structure parsed but the cryptography did not: KMS encrypted with other parameters than RSA-OAEP with SHA-256 and MGF1-SHA-256, or AES-256-CBC                                                                                                                 | Keep the line; a finding for O2                                                                                                      |
| `Bundle key release aws-kms-nitro needs nitro-cose attestation`                                                                                       | The platform is not a Nitro enclave                                                                                                                                                                                                                                | —                                                                                                                                    |
| `Bundle decryption failed: wrong key or modified bundle`                                                                                              | Key release worked; the bundle's payload was changed after it was made                                                                                                                                                                                             | Make the bundle again                                                                                                                |

After the run: schedule the test key for deletion, and delete the test bundle.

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
